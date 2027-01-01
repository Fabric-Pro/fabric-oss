/**
 * Deciding that an OAuth request was refused, and for what.
 *
 * No Better Auth hook sees every refusal: an error thrown by `hooks.before`, a
 * plugin's own before hook or a plugin's `onRequest` ends the request before
 * `hooks.after` runs. A refusal is taken from one of three places, none of
 * which the client writes to:
 *
 *   - the mark `refusalForClient` leaves when Fabric refuses an authorization
 *     whose answer goes to the client's redirect URI;
 *   - a 4xx answer's JSON body; and
 *   - the redirect to the server's own error page, which the provider uses when
 *     it has no valid client and redirect URI to answer.
 *
 * A redirect to the client is never read. Its URL mixes the client's own
 * parameters with the provider's, so an authorization the provider itself
 * refuses there, such as one for an unknown scope, is not recorded.
 *
 * Nothing here reads a request body. An upload the provider answered without
 * reading could stay open, and the provider's own parse of it is not visible.
 */

import { getBaseUrl } from "@repo/utils";

/** Long enough for any id the provider issues. */
const MAX_CLIENT_ID_LENGTH = 255;

/** How much of an answer is read, and for how long. Its JSON is far smaller. */
const MAX_BODY_BYTES = 64 * 1024;
const BODY_TIMEOUT_MS = 1_000;

/**
 * The error codes the provider and Fabric put in the answers read here. Any
 * other value is recorded as `UNSPECIFIED_REASON`.
 */
const REASONS = [
	"access_denied",
	"client_disabled",
	"invalid_client",
	"invalid_client_metadata",
	"invalid_redirect",
	"invalid_redirect_uri",
	"invalid_request",
	"invalid_request_uri",
	"invalid_scope",
	"invalid_signature",
	"invalid_target",
	"invalid_token",
	"request_not_supported",
	"request_uri_not_supported",
	"unauthorized_client",
	"unsupported_prompt_select_account",
	"unsupported_response_type",
] as const;

export type OAuthRefusalReason = (typeof REASONS)[number];

const KNOWN_REASONS: ReadonlySet<string> = new Set(REASONS);

/** A refusal whose answer names no code from the list, such as an origin check's. */
const UNSPECIFIED_REASON = "unspecified";

/** Codes that name the parameter at fault by themselves. */
const PARAMETER_BY_REASON: Readonly<Record<string, string>> = {
	unsupported_response_type: "response_type",
	invalid_client: "client_id",
	client_disabled: "client_id",
	unauthorized_client: "client_id",
	invalid_redirect: "redirect_uri",
	invalid_scope: "scope",
	invalid_target: "resource",
	request_not_supported: "request",
	request_uri_not_supported: "request_uri",
	invalid_request_uri: "request_uri",
	unsupported_prompt_select_account: "prompt",
};

/**
 * The parameter a description opens with, which is where the provider puts the
 * name of the field it refused. Text further on can quote what the client sent.
 */
const PARAMETER_OF_DESCRIPTION =
	/^(response_type|client_id|redirect_uri|scope|prompt|code_challenge_method|code_challenge|claims|resource|request_uri|max_age|dpop_jkt|dpop)\b/i;

export interface AuthorizeRefusal {
	/**
	 * The `client_id` of a GET, which need not be a registered client's. Null
	 * for a form POST, and for a query that repeats it: the provider reads a
	 * repeated parameter as a list and uses none of its values.
	 */
	clientId: string | null;
	/** The refused parameter's name, when the answer identifies one. */
	parameter: string | null;
	reason: string;
}

/** Authorization requests Fabric refused with an answer for the client. */
const refusedRequests = new WeakMap<Request, OAuthRefusalReason>();

/**
 * Note that Fabric refuses this authorization request. Called where the refusal
 * is decided, since the redirect that carries it cannot be told from the
 * client's own parameters.
 */
export function markAuthorizationRefused(
	request: Request | undefined,
	reason: OAuthRefusalReason,
): void {
	if (request) {
		refusedRequests.set(request, reason);
	}
}

/**
 * Client-supplied text made safe to store: without control characters, which
 * include the NUL Postgres refuses, and cut without splitting a character.
 */
export function auditText(value: string, maxLength: number): string {
	const cleaned = value.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, "");
	return Array.from(cleaned).slice(0, maxLength).join("");
}

/** The listed code an answer's `error` holds, or `unspecified`. */
function reasonOf(error: unknown): string {
	return typeof error === "string" && KNOWN_REASONS.has(error)
		? error
		: UNSPECIFIED_REASON;
}

function refusedParameter(reason: string, description: unknown): string | null {
	const known = PARAMETER_BY_REASON[reason];
	if (known) {
		return known;
	}
	return typeof description === "string"
		? (PARAMETER_OF_DESCRIPTION.exec(description)?.[1]?.toLowerCase() ??
				null)
		: null;
}

interface RefusalDetails {
	reason: string;
	description: unknown;
}

/**
 * The refusal a redirect to the server's error page carries, or null for any
 * other target.
 *
 * A client may register the error page as its redirect URI. An answer sent to a
 * client adds a `code`, or an `error` and `error_description`, to whatever the
 * URI holds, so a query of exactly one `error` and one `error_description`
 * with no fragment has nothing from the client in it.
 */
function errorPageRefusal(target: unknown): RefusalDetails | null {
	const page = `${new URL("/api/auth/error", getBaseUrl()).href}?`;
	if (
		typeof target !== "string" ||
		!target.startsWith(page) ||
		target.includes("#")
	) {
		return null;
	}
	const [first, second, ...rest] = new URLSearchParams(
		target.slice(page.length),
	);
	return first?.[0] === "error" &&
		second?.[0] === "error_description" &&
		rest.length === 0
		? { reason: reasonOf(first[1]), description: second[1] }
		: null;
}

/** Not awaited: it settles only once the client's copy is done as well. */
function discard(copy: { cancel(): Promise<void> }): void {
	void copy.cancel().catch(() => undefined);
}

/**
 * The fields of a JSON answer: undefined for another type of answer, and null
 * for one that does not parse or is not read to its end within the limits.
 *
 * Only a byte stream is read, into one buffer a byte longer than the limit. A
 * read takes no more than the buffer has room for, and a byte stream delivers no
 * empty chunk, so what is taken and the number of reads are both bounded. Any
 * other stream can hand over a chunk of any size, so it is not read. The limit
 * cannot be applied to `content-length` first: the provider's answers declare
 * none.
 *
 * The copy it reads is taken before this first waits, so a caller that has not
 * waited either may pass the response about to be sent. The copy is always
 * cancelled, which stops the stream from keeping what the client has yet to
 * receive.
 */
async function jsonBody(
	response: Response,
): Promise<Record<string, unknown> | null | undefined> {
	if (!response.headers.get("content-type")?.includes("json")) {
		return undefined;
	}
	const copy = response.clone().body;
	if (!copy) {
		return null;
	}
	let reader: ReadableStreamBYOBReader;
	try {
		reader = copy.getReader({ mode: "byob" });
	} catch {
		discard(copy);
		return null;
	}
	const deadline = performance.now() + BODY_TIMEOUT_MS;
	const timer = setTimeout(() => discard(reader), BODY_TIMEOUT_MS);
	try {
		let buffer = new ArrayBuffer(MAX_BODY_BYTES + 1);
		let size = 0;
		while (size <= MAX_BODY_BYTES) {
			const { done, value } = await reader.read(
				new Uint8Array(buffer, size),
			);
			// A cancelled read returns no view. The clock is read as well,
			// since a stream that answers in microtasks holds the timer back.
			if (!value || performance.now() >= deadline) {
				return null;
			}
			// Each read moves the buffer into the view it returns.
			buffer = value.buffer as ArrayBuffer;
			if (done) {
				const body: unknown = JSON.parse(
					Buffer.from(buffer, 0, size).toString(),
				);
				return typeof body === "object" && body !== null
					? (body as Record<string, unknown>)
					: {};
			}
			size += value.byteLength;
		}
		return null;
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
		discard(reader);
	}
}

/**
 * The refusal a 4xx JSON answer carries, or null for any other answer. A rate
 * limit, a missing route and the router's answer to a body it could not read
 * say nothing about the request. Both endpoints are read by this one rule.
 */
async function jsonRefusal(response: Response): Promise<RefusalDetails | null> {
	const { status } = response;
	if (status < 400 || status >= 500 || [404, 415, 429].includes(status)) {
		return null;
	}
	const body = await jsonBody(response);
	if (
		body === undefined ||
		// A body that is not JSON.
		(body?.code === "BAD_REQUEST" && typeof body.error !== "string")
	) {
		return null;
	}
	// A refusal that could not be read is still one.
	return {
		reason: reasonOf(body?.error),
		description: body?.error_description,
	};
}

async function refusalInAnswer(
	response: Response,
): Promise<RefusalDetails | null> {
	if (response.status >= 400) {
		return jsonRefusal(response);
	}
	const location = response.headers.get("location");
	// The same URL as `{ redirect: true, url }` for a caller asking for JSON.
	return errorPageRefusal(location ?? (await jsonBody(response))?.url);
}

/**
 * What an authorization request was refused for, or null when it was not
 * refused or the refusal cannot be told from the client's own parameters. Call
 * it before `response` is sent; only a JSON answer is read, from a copy.
 */
export async function readAuthorizeRefusal(
	request: Request,
	response: Response,
): Promise<AuthorizeRefusal | null> {
	const marked = refusedRequests.get(request);
	const refused: RefusalDetails | null = marked
		? { reason: marked, description: null }
		: await refusalInAnswer(response);
	if (!refused) {
		return null;
	}
	const { reason, description } = refused;

	const clientIds =
		request.method === "GET"
			? new URL(request.url).searchParams.getAll("client_id")
			: [];
	return {
		clientId:
			clientIds.length === 1 && clientIds[0]
				? auditText(clientIds[0], MAX_CLIENT_ID_LENGTH)
				: null,
		parameter: refusedParameter(reason, description),
		reason,
	};
}

/**
 * The reason code of a refused registration, or null when it was not refused
 * or its body was not JSON. Call it before `response` is sent; a refusal is
 * read from a copy.
 */
export async function readRegistrationRefusal(
	response: Response,
): Promise<string | null> {
	return (await jsonRefusal(response))?.reason ?? null;
}
