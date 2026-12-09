/**
 * A typed client for a Fabric Loop server's API (`/api/fabric/v1/loop`).
 *
 * A LOOP coding run is one Loop item: Fabric submits it, reads it, answers
 * its plan checkpoint and cancels it. Everything else (planning, building,
 * checking, review, the pull request) happens on the Loop server.
 *
 * The API token is a `Credential` (ADR-026), resolved at every call and never
 * kept here or put in workflow history. Every request goes through
 * `fetchAgentEndpoint`, which refuses private networks and redirects.
 */

import { getLoopServerBinding, type LoopServerTarget } from "@repo/database";
import { resolveCredential } from "@repo/integrations/credential-manager";
import { fetchAgentEndpoint } from "@repo/utils/agent-endpoint";
import { z } from "zod";
import {
	AuthError,
	NetworkError,
	ProviderError,
	RateLimitError,
	SessionValidationError,
} from "./errors";

export type { LoopServerTarget };

const REQUEST_TIMEOUT_MS = 20_000;
const API_PREFIX = "/api/fabric/v1/loop";

const itemStateSchema = z.enum([
	"new",
	"planned",
	"checking",
	"reviewing",
	"done",
	"needs_human",
	"cancelled",
]);
export type LoopItemState = z.infer<typeof itemStateSchema>;

/** The parts of a Loop item Fabric reads. Unknown fields are ignored. */
export const loopItemSchema = z.object({
	id: z.string().min(1),
	title: z.string(),
	repo: z.string(),
	state: itemStateSchema,
	waitingFor: z.string().nullable().optional(),
	pullRequest: z
		.object({
			number: z.number().int().positive(),
			url: z.string(),
			branch: z.string().optional(),
			head: z.string().nullable().optional(),
		})
		.nullable()
		.optional(),
	criteria: z
		.array(z.object({ id: z.string(), text: z.string() }))
		.nullable()
		.optional(),
	risk: z.enum(["low", "medium", "high"]).nullable().optional(),
	fileScope: z.array(z.string()).optional(),
	revision: z.number().int().nonnegative(),
	stage: z.enum(["plan", "build", "verify"]).nullable().optional(),
	gates: z.array(z.string()).optional(),
	checkpoint: z
		.object({ id: z.string().min(1), stage: z.string(), since: z.string() })
		.nullable()
		.optional(),
	unmet: z.array(z.string()).optional(),
	parts: z
		.array(z.object({ title: z.string(), criteria: z.array(z.string()) }))
		.optional(),
	part: z.number().int().nonnegative().optional(),
	updatedAt: z.string().optional(),
	closedAt: z.string().nullable().optional(),
});
export type LoopItem = z.infer<typeof loopItemSchema>;

const statusSchema = z.object({
	capabilities: z.object({
		api: z.number(),
		gates: z.array(z.string()),
		cancel: z.boolean(),
		notifications: z.boolean().optional(),
		github: z.enum(["app", "token"]).nullable(),
	}),
});
export type LoopStatus = z.infer<typeof statusSchema>;

const problemSchema = z
	.object({ code: z.string().optional(), detail: z.string().optional() })
	.passthrough();

/**
 * The Loop answered 404, which it does without saying why: the Loop may be
 * off in that workspace, the token may now be for another workspace or
 * repository, or the item may not exist. Items are never deleted, so this is
 * never proof that an item is gone.
 */
export class LoopItemUnavailable extends ProviderError {
	constructor(message = "The Loop server does not answer for this item") {
		super(message, "LOOP", "INVALID_SESSION");
		this.name = "LoopItemUnavailable";
	}
}

/** A cancel the Loop refused because the item is done, merged or merging. */
export class LoopItemFinished extends ProviderError {
	constructor(public readonly item: LoopItem | null) {
		super("The Loop item has already finished", "LOOP", "UNKNOWN");
		this.name = "LoopItemFinished";
	}
}

/** The connection or its credential can no longer be used. */
export class LoopCredentialUnavailable extends AuthError {
	constructor(message: string) {
		super("LOOP", message);
		this.name = "LoopCredentialUnavailable";
	}
}

export type LoopDecision = "approve" | "revise" | "reject";

export type LoopDecideResult =
	| { outcome: "sent"; item: LoopItem }
	| { outcome: "stale" }
	| { outcome: "refused"; reason: string };

export type LoopCancelResult =
	| { outcome: "cancelled"; stopped: boolean; item: LoopItem | null }
	| { outcome: "refused" };

export interface LoopSubmitBody {
	title: string;
	description: string;
	repo: string;
	criteria: string[];
	gates: string[];
	external: {
		system: "fabric";
		runId: string;
		storyId: string;
		projectId: string;
		url?: string;
	};
}

/**
 * Does this Loop server do what a LOOP run needs? A reason when it doesn't.
 * Token-mode GitHub is refused unless the deployment allows it outside
 * production (the env schema refuses it in production).
 */
export function loopStatusRefusal(
	status: LoopStatus,
	allowTokenMode = process.env.FABRIC_LOOP_ALLOW_TOKEN_MODE === "true" &&
		process.env.NODE_ENV !== "production",
): string | null {
	const caps = status.capabilities;
	if (caps.api !== 1) {
		return "This Loop server speaks a different API version.";
	}
	if (!caps.gates.includes("plan")) {
		return "This Loop server cannot wait for a plan approval.";
	}
	if (!caps.cancel) {
		return "This Loop server cannot cancel an item.";
	}
	if (caps.github === "app") {
		return null;
	}
	if (caps.github === "token" && allowTokenMode) {
		return null;
	}
	return caps.github === "token"
		? "This Loop server publishes with a personal token; connect its GitHub App first."
		: "This Loop server has no GitHub connection.";
}

/** The run's pinned Loop server, the token resolved now. Never stored. */
export async function resolveLoopToken(
	target: LoopServerTarget,
	options: { requireActive?: boolean } = {},
): Promise<string> {
	let binding: Awaited<ReturnType<typeof getLoopServerBinding>>;
	try {
		binding = await getLoopServerBinding(target, options.requireActive);
	} catch (error) {
		throw new LoopCredentialUnavailable(
			error instanceof Error ? error.message : "Loop server unavailable",
		);
	}
	const resolved = await resolveCredential({
		credentialId: binding.credentialId,
		actor:
			binding.scope === "TEAM"
				? { type: "system", organizationId: target.organizationId }
				: {
						type: "user",
						organizationId: target.organizationId,
						userId: target.userId,
						canManageOrganizationIntegrations: false,
					},
		requirement: {
			provider: "CUSTOM",
			kinds: ["API_KEY"],
			origin: new URL(target.url).origin,
		},
	});
	if (!resolved.ok) {
		throw new LoopCredentialUnavailable(
			`The Loop server's token can't be used (${resolved.failure.code}); reconnect the server.`,
		);
	}
	return resolved.value.token;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export class LoopClient {
	constructor(
		private readonly origin: string,
		private readonly token: string,
		private readonly fetchImpl: FetchLike = fetchAgentEndpoint,
	) {}

	/** A client for the run's pinned server, its token resolved now. */
	static async forTarget(
		target: LoopServerTarget,
		options: { requireActive?: boolean } = {},
	): Promise<LoopClient> {
		const token = await resolveLoopToken(target, options);
		return new LoopClient(new URL(target.url).origin, token);
	}

	async status(): Promise<LoopStatus> {
		const response = await this.request("GET", "/status");
		await this.throwFor(response);
		return this.parse(statusSchema, response);
	}

	async submit(
		body: LoopSubmitBody,
		idempotencyKey: string,
	): Promise<LoopItem> {
		const response = await this.request("POST", "/items", body, {
			"Idempotency-Key": idempotencyKey,
		});
		await this.throwFor(response);
		return this.parse(loopItemSchema, response);
	}

	async read(itemId: string): Promise<LoopItem> {
		const response = await this.request(
			"GET",
			`/items/${encodeURIComponent(itemId)}`,
		);
		await this.throwFor(response);
		return this.parse(loopItemSchema, response);
	}

	async decide(
		itemId: string,
		checkpoint: string,
		decision: LoopDecision,
		note?: string,
	): Promise<LoopDecideResult> {
		const response = await this.request(
			"POST",
			`/items/${encodeURIComponent(itemId)}/approvals`,
			{ checkpoint, decision, ...(note ? { note } : {}) },
		);
		if (response.status === 409 || response.status === 403) {
			const problem = await this.problem(response);
			if (
				response.status === 409 &&
				problem.code === "CHECKPOINT_STALE"
			) {
				return { outcome: "stale" };
			}
			if (
				response.status === 403 &&
				["SCOPE_DENIED", "NOT_OWNER", "REPO_DENIED"].includes(
					problem.code ?? "",
				)
			) {
				return {
					outcome: "refused",
					reason: refusalReason(problem.code ?? ""),
				};
			}
			this.raise(response.status, problem);
		}
		await this.throwFor(response);
		return {
			outcome: "sent",
			item: await this.parse(loopItemSchema, response),
		};
	}

	async cancel(itemId: string): Promise<LoopCancelResult> {
		const response = await this.request(
			"POST",
			`/items/${encodeURIComponent(itemId)}/cancel`,
		);
		if (response.status === 409) {
			const problem = await this.problem(response);
			if (problem.code === "CONFLICT") {
				return { outcome: "refused" };
			}
			this.raise(409, problem);
		}
		await this.throwFor(response);
		const body = await this.parse(
			z.object({
				item: loopItemSchema.nullable().optional(),
				stopped: z.boolean().optional(),
			}),
			response,
		);
		// An item already cancelled answers 200 with the cancelled item and no
		// `stopped`: nothing of it runs any more.
		return {
			outcome: "cancelled",
			stopped: body.stopped ?? body.item?.state === "cancelled",
			item: body.item ?? null,
		};
	}

	private async request(
		method: "GET" | "POST",
		path: string,
		body?: unknown,
		headers: Record<string, string> = {},
	): Promise<Response> {
		const url = `${this.origin}${API_PREFIX}${path}`;
		try {
			return await this.fetchImpl(url, {
				method,
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${this.token}`,
					...(body === undefined
						? {}
						: { "Content-Type": "application/json" }),
					...headers,
				},
				body: body === undefined ? undefined : JSON.stringify(body),
				redirect: "error",
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			});
		} catch (error) {
			throw new NetworkError("LOOP", redactUrl(url), undefined, error);
		}
	}

	private async throwFor(response: Response): Promise<void> {
		if (response.ok) {
			return;
		}
		this.raise(response.status, await this.problem(response));
	}

	private raise(
		status: number,
		problem: { code?: string; detail?: string },
	): never {
		const code = problem.code ?? `HTTP_${status}`;
		if (status === 400 || status === 413) {
			throw new SessionValidationError(
				"LOOP",
				`The Loop server refused the request (${code})`,
			);
		}
		if (status === 401 || status === 403) {
			throw new AuthError(
				"LOOP",
				`The Loop server refused the token (${code})`,
			);
		}
		if (status === 404) {
			throw new LoopItemUnavailable();
		}
		if (status === 409) {
			throw new ProviderError(
				`The Loop server refused the request (${code})`,
				"LOOP",
				"VALIDATION_ERROR",
			);
		}
		if (status === 429) {
			throw new RateLimitError("LOOP", "The Loop server is busy");
		}
		throw new NetworkError("LOOP", this.origin, status);
	}

	private async problem(
		response: Response,
	): Promise<{ code?: string; detail?: string }> {
		try {
			const parsed = problemSchema.safeParse(await response.json());
			return parsed.success ? parsed.data : {};
		} catch {
			return {};
		}
	}

	private async parse<T>(
		schema: z.ZodType<T>,
		response: Response,
	): Promise<T> {
		let json: unknown;
		try {
			json = await response.json();
		} catch (error) {
			throw new NetworkError("LOOP", this.origin, response.status, error);
		}
		const parsed = schema.safeParse(json);
		if (!parsed.success) {
			throw new ProviderError(
				"The Loop server answered in a form Fabric doesn't understand",
				"LOOP",
				"VALIDATION_ERROR",
				parsed.error.issues.slice(0, 3),
			);
		}
		return parsed.data;
	}
}

function refusalReason(code: string): string {
	switch (code) {
		case "SCOPE_DENIED":
			return "The Loop server's token can't approve plans (it needs loop:approve).";
		case "NOT_OWNER":
			return "The Loop server's token can only answer items it submitted.";
		case "REPO_DENIED":
			return "The Loop server's token isn't allowed this repository.";
		default:
			return "The Loop server refused the answer.";
	}
}

function redactUrl(url: string): string {
	try {
		const parsed = new URL(url);
		return `${parsed.origin}${parsed.pathname}`;
	} catch {
		return "loop-server";
	}
}

/** Is this error one the caller should retry (429, 5xx, network)? */
export function isRetryableLoopError(error: unknown): boolean {
	return error instanceof RateLimitError || error instanceof NetworkError;
}

/**
 * The Loop refuses to answer for the item: 401/403, a 404, or the
 * connection's credential gone. The item may still be building.
 */
export function isLoopRefusal(error: unknown): boolean {
	return error instanceof AuthError || error instanceof LoopItemUnavailable;
}
