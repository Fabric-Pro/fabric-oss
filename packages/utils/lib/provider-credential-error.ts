/**
 * An external service (AI provider, PM tool, repository host, data source)
 * refused the credential Fabric called it with. That is a configuration
 * problem the organization fixes in Settings, not a defect in Fabric, so the
 * API answers it as a precondition failure with an actionable message instead
 * of "Internal server error".
 *
 * `findProviderCredentialRejection` recognizes the shapes the SDKs throw:
 * `statusCode` (AI SDK `APICallError`), `status` (Octokit, fetch wrappers),
 * `response.status` (axios), wrapped in `cause`, `lastError` (AI SDK retries)
 * or `errors` (aggregate errors). Callers must check their own intentional
 * errors (oRPC `ORPCError`, Hono `HTTPException`) before calling it: those
 * carry a status too, and they already say what they mean.
 */

export interface ProviderCredentialRejection {
	/** The status the external service answered with (401 or 403). */
	status: 401 | 403;
	/** The external service's host name, when the error names its URL. */
	host?: string;
}

/** Thrown by code that already knows a provider refused its credential. */
export class ProviderCredentialRejectedError extends Error {
	override name = "ProviderCredentialRejectedError";
	readonly rejection: ProviderCredentialRejection;
	constructor(rejection: ProviderCredentialRejection, cause?: unknown) {
		super(providerCredentialMessage(rejection), { cause });
		this.rejection = rejection;
	}
}

/** Messages providers send for a refused key when no status survives. */
const KEY_REJECTED_MESSAGE =
	/invalid[ _-]?(x-)?api[ _-]?key|incorrect api key|api key not valid|invalid authentication credentials|bad credentials/i;

/** A 403 that is a quota answer, not a refused credential. */
const RATE_LIMIT_MESSAGE = /rate limit|quota|too many requests/i;

const MAX_DEPTH = 5;

type ErrorLike = {
	name?: unknown;
	message?: unknown;
	statusCode?: unknown;
	status?: unknown;
	url?: unknown;
	response?: { status?: unknown; url?: unknown } | null;
	request?: { url?: unknown } | null;
	config?: { url?: unknown } | null;
	cause?: unknown;
	lastError?: unknown;
	errors?: unknown;
	rejection?: unknown;
};

function statusOf(e: ErrorLike): number | undefined {
	for (const value of [e.statusCode, e.status, e.response?.status]) {
		if (typeof value === "number") {
			return value;
		}
	}
	return undefined;
}

function hostOf(e: ErrorLike): string | undefined {
	for (const value of [
		e.url,
		e.response?.url,
		e.request?.url,
		e.config?.url,
	]) {
		if (typeof value !== "string") {
			continue;
		}
		try {
			// Only the host name: a URL's path or query can carry a key.
			return new URL(value).hostname || undefined;
		} catch {
			// Relative or malformed URL: no host to report.
		}
	}
	return undefined;
}

function visit(
	err: unknown,
	depth: number,
): ProviderCredentialRejection | null {
	if (!err || typeof err !== "object" || depth > MAX_DEPTH) {
		return null;
	}
	const e = err as ErrorLike;
	if (e.name === "ProviderCredentialRejectedError" && e.rejection) {
		return e.rejection as ProviderCredentialRejection;
	}
	// Fabric's own auth library (better-auth / better-call `APIError`) names
	// its status in words: its 401 is about the caller's session, not about a
	// provider's credential.
	if (e.name === "APIError" && typeof e.status === "string") {
		return null;
	}
	const message = typeof e.message === "string" ? e.message : "";
	const status = statusOf(e);
	if (
		status === 401 ||
		(status === 403 && !RATE_LIMIT_MESSAGE.test(message))
	) {
		return { status, host: hostOf(e) };
	}
	if (status === undefined && KEY_REJECTED_MESSAGE.test(message)) {
		return { status: 401, host: hostOf(e) };
	}
	const nested = [
		e.cause,
		e.lastError,
		...(Array.isArray(e.errors) ? e.errors : []),
	];
	for (const inner of nested) {
		const found = visit(inner, depth + 1);
		if (found) {
			return { ...found, host: found.host ?? hostOf(e) };
		}
	}
	return null;
}

/** The refused credential behind `err`, or `null` when it is something else. */
export function findProviderCredentialRejection(
	err: unknown,
): ProviderCredentialRejection | null {
	return visit(err, 0);
}

/** What the person sees: who refused, and where to fix it. */
export function providerCredentialMessage(
	rejection: ProviderCredentialRejection,
): string {
	const who = rejection.host ?? "An external service";
	const what =
		rejection.status === 401
			? "rejected the credential Fabric used"
			: "refused access with the credential Fabric used";
	return `${who} ${what} (HTTP ${rejection.status}). This is a configuration problem, not an error in Fabric: update the key or connection in Settings (AI Providers, Integrations or Connections).`;
}
