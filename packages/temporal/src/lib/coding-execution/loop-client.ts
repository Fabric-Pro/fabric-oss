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

import {
	getLoopServerBinding,
	isLoopRelayOrigin,
	type LoopServerTarget,
} from "@repo/database";
import { resolveCredential } from "@repo/integrations/credential-manager";
import { fetchAgentEndpoint } from "@repo/utils/agent-endpoint";
import { z } from "zod";
import { isFabricLoopProviderEnabled } from "./bridge-rollout";
import {
	AuthError,
	NetworkError,
	ProviderError,
	RateLimitError,
	SessionValidationError,
} from "./errors";
import { loopRelayFetch } from "./loop-relay";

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

/**
 * The parts of a Loop item Fabric reads. Unknown fields are ignored. Only
 * what decides the run (id, state, revision, checkpoint) can fail a read:
 * a field Fabric only shows, or checks again before using (the pull
 * request), reads as absent when it is malformed, so one odd field never
 * leaves a run unable to learn its item finished. A pull request number of
 * 0 is the Loop's local record for a folder remote (a branch, no pull
 * request); `loopPullRequestFor` refuses it as not on the run's repository.
 */
/**
 * A Loop item's evidence: what its change was shown to do (criteria verified,
 * the checks that ran, review findings, who built and checked it). The server
 * bounds and redacts it; this reads it fail-open, field by field, and bounds
 * it again, so a malformed or newer record never stops a run's read.
 */
const evidenceText = (max: number) =>
	z
		.string()
		.transform((value) => value.slice(0, max))
		.optional()
		.catch(undefined);
/** Entries it can read, at most `max`: one it can't (a newer server's) is dropped, never the rest. */
function tolerantArray<T extends z.ZodTypeAny>(entry: T, max: number) {
	return z
		.array(z.unknown())
		.catch([])
		.transform((values) =>
			values
				.slice(0, max * 2)
				.flatMap((value) => {
					const parsed = entry.safeParse(value);
					return parsed.success ? [parsed.data as z.output<T>] : [];
				})
				.slice(0, max),
		);
}
export const loopEvidenceSchema = z.object({
	v: z.literal(1),
	head: z.string().max(200).nullable().catch(null),
	criteria: tolerantArray(
		z.object({
			id: z.string().max(40),
			status: z.enum([
				"verified",
				"judged",
				"unmet",
				"claimed",
				"pending",
			]),
			checks: z
				.array(z.object({ ok: z.boolean(), tail: evidenceText(500) }))
				.max(3)
				.optional(),
			claimed: z.boolean().optional().catch(undefined),
			how: evidenceText(1000),
			why: evidenceText(1000),
		}),
		60,
	),
	requirements: tolerantArray(
		z.object({
			id: z.string().max(60),
			met: z.boolean(),
			why: evidenceText(1000),
		}),
		30,
	),
	tests: tolerantArray(z.string().max(400), 50),
	checks: tolerantArray(
		z.object({
			name: z.string().max(80),
			step: evidenceText(40),
			ok: z.boolean(),
			advisory: z.boolean().optional().catch(undefined),
			noTests: z.boolean().optional().catch(undefined),
			state: evidenceText(40),
		}),
		50,
	),
	findings: tolerantArray(
		z.object({
			source: z.enum(["reviewer", "red_team"]),
			severity: z.string().max(20),
			kind: z.string().max(40),
			where: z.string().max(300),
			evidence: z.string().max(1000),
			state: z.enum(["open", "fixed", "advisory"]),
			head: z.string().max(200),
		}),
		50,
	),
	builtBy: tolerantArray(z.string().max(120), 8).optional(),
	checkedBy: tolerantArray(z.string().max(120), 8).optional(),
	summary: z.object({
		verified: z.number().int().nonnegative(),
		total: z.number().int().nonnegative(),
	}),
});
export type LoopEvidence = z.infer<typeof loopEvidenceSchema>;

export const loopItemSchema = z.object({
	id: z.string().min(1),
	title: z.string().catch(""),
	repo: z.string().catch(""),
	state: itemStateSchema,
	waitingFor: z.string().nullable().optional().catch(null),
	nextCheckAt: z
		.number()
		.int()
		.positive()
		.max(8640000000000000)
		.optional()
		.catch(undefined),
	pullRequest: z
		.object({
			number: z.number().int().nonnegative(),
			url: z.string(),
			branch: z.string().optional(),
			base: z
				.string()
				.regex(/^[0-9a-f]{40}$/i)
				.optional()
				.catch(undefined),
			head: z.string().nullable().optional(),
		})
		.nullable()
		.optional()
		.catch(null),
	criteria: z.preprocess(
		(value) => (Array.isArray(value) ? value : null),
		z
			.array(
				z.object({
					id: z.string(),
					text: z.string(),
					checks: z
						.array(
							z.object({
								command: z.string().min(1).max(500),
								cwd: z.string().min(1).max(200),
								timeoutSeconds: z
									.number()
									.int()
									.min(1)
									.max(300),
							}),
						)
						.min(1)
						.max(3)
						.optional(),
				}),
			)
			.nullable()
			.optional()
			.catch(null),
	),
	risk: z.enum(["low", "medium", "high"]).nullable().optional().catch(null),
	fileScope: z.array(z.string()).optional().catch(undefined),
	revision: z.number().int().nonnegative(),
	stage: z
		.enum(["plan", "build", "verify"])
		.nullable()
		.optional()
		.catch(null),
	gates: z.array(z.string()).optional().catch(undefined),
	external: z
		.object({
			system: z.string(),
			runId: z.string(),
			projectId: z.string(),
			storyId: z.string(),
		})
		.optional()
		.catch(undefined),
	checkpoint: z
		.object({ id: z.string().min(1), stage: z.string(), since: z.string() })
		.nullable()
		.optional(),
	unmet: z.array(z.string()).optional().catch(undefined),
	parts: z
		.array(z.object({ title: z.string(), criteria: z.array(z.string()) }))
		.optional()
		.catch(undefined),
	part: z.number().int().nonnegative().optional().catch(undefined),
	updatedAt: z.string().optional().catch(undefined),
	closedAt: z.string().nullable().optional().catch(null),
	attempts: z
		.array(
			z.object({
				role: z.enum(["planner", "builder", "reviewer", "red_team"]),
				number: z.number().int().positive(),
				state: z.enum([
					"pending",
					"running",
					"succeeded",
					"failed",
					"abandoned",
				]),
				durationMs: z.number().int().nonnegative().nullable(),
				fallback: z.boolean(),
			}),
		)
		.max(32)
		.optional()
		.catch(undefined),
	recovery: z
		.object({
			executionId: z.string().min(1).max(180),
			role: z.string().max(30),
			heartbeatAt: z.number().nullable(),
			fallback: z.boolean(),
		})
		.optional()
		.catch(undefined),
	evidence: loopEvidenceSchema.optional().catch(undefined),
});
export type LoopItem = z.infer<typeof loopItemSchema>;

const statusSchema = z.object({
	capabilities: z.object({
		api: z.number(),
		contextSnapshot: z.number().optional().catch(undefined),
		criterionChecks: z.number().optional().catch(undefined),
		gates: z.array(z.string()),
		cancel: z.boolean(),
		notifications: z.boolean().optional(),
		github: z.enum(["app", "token"]).nullable(),
	}),
});
export type LoopStatus = z.infer<typeof statusSchema>;

/**
 * A status a server reported itself (a relay pairing, where Fabric cannot ask
 * it first); null when it isn't one.
 */
export function parseLoopStatus(raw: unknown): LoopStatus | null {
	const parsed = statusSchema.safeParse(raw);
	return parsed.success ? parsed.data : null;
}

const readinessCheckSchema = z.object({
	id: z.string().max(200),
	status: z.enum(["ok", "warning", "error"]),
	code: z.string().max(80).optional().catch(undefined),
	title: z.string().max(200).catch(""),
	detail: z.string().max(2000).catch(""),
	fix: z.string().max(2000).optional().catch(undefined),
});
const readinessSchema = z.object({
	capacity: z
		.object({
			available: z.number().int().nonnegative(),
			limit: z.number().int().positive(),
		})
		.refine((c) => c.available <= c.limit)
		.optional()
		.catch(undefined),
	ready: z.boolean(),
	checks: tolerantArray(readinessCheckSchema, 100),
});
/**
 * A Loop server's readiness (GET /loop/readiness), read fail-open: a check
 * it can't read is left out, an unknown id or code is kept as it came.
 */
export type LoopReadiness = z.infer<typeof readinessSchema>;
export type LoopReadinessCheck = LoopReadiness["checks"][number];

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

const projectSnapshot = z
	.object({
		version: z.literal(1),
		projectId: z.string().min(1),
		storyId: z.string().min(1),
		sources: z
			.array(
				z
					.object({
						kind: z.enum(["stack", "decision", "meeting-decision"]),
						ref: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
						text: z.string().min(1).max(3000),
					})
					.strict(),
			)
			.min(1)
			.max(8),
	})
	.strict();

export const loopSubmitSnapshot = z
	.object({
		title: z.string(),
		description: z.string(),
		repo: z.string(),
		criteria: z.array(z.string()),
		contextSnapshot: projectSnapshot.optional(),
		gates: z.array(z.literal("plan")).max(1),
		external: z
			.object({
				system: z.literal("fabric"),
				runId: z.string(),
				storyId: z.string(),
				projectId: z.string(),
				url: z.string().optional(),
			})
			.strict(),
	})
	.strict();

export interface LoopSubmitBody {
	contextSnapshot?: z.infer<typeof projectSnapshot>;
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

/** Connection health can still be read for older servers. New work requires checked evidence. */
export function loopSubmissionRefusal(status: LoopStatus): string | null {
	return (
		loopStatusRefusal(status) ??
		(status.capabilities.criterionChecks === 1
			? null
			: "Update Fabric Agents before delegating. This Loop server cannot run acceptance checks.")
	);
}

/** The run's pinned Loop server, the token resolved now. Never stored. */
export async function resolveLoopToken(
	target: LoopServerTarget,
	options: { requireActive?: boolean } = {},
): Promise<string> {
	return (await resolveLoopServer(target, options)).token;
}

/** The pinned server's binding and its token, resolved now. */
async function resolveLoopServer(
	target: LoopServerTarget,
	options: { requireActive?: boolean } = {},
): Promise<{
	token: string;
	binding: Awaited<ReturnType<typeof getLoopServerBinding>>;
}> {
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
	return { token: resolved.value.token, binding };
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
		const { token, binding } = await resolveLoopServer(target, options);
		const origin = new URL(target.url).origin;
		// A server with no public address: through the relay it keeps open
		// to this portal (and never to the `.invalid` address it is kept under).
		if (isLoopRelayOrigin(origin)) {
			// Disconnected, or the Loop off here: the server can no longer
			// collect anything, so say so now rather than wait for it
			// (Gemini 4 Neon review, phase 3 round 1).
			if (!binding.isActive || !isFabricLoopProviderEnabled()) {
				throw new LoopCredentialUnavailable(
					"This Loop server is reached through the relay, which is closed now that it is disconnected or the Fabric Loop is off: Fabric can no longer follow or cancel this run there.",
				);
			}
			return new LoopClient(
				origin,
				token,
				loopRelayFetch({
					connectionId: target.connectionId,
					projectId: target.projectId,
					userId: binding.ownerId,
					scope: binding.scope,
				}),
			);
		}
		return new LoopClient(origin, token);
	}

	async status(): Promise<LoopStatus> {
		const response = await this.request("GET", "/status");
		await this.throwFor(response);
		return this.parse(statusSchema, response);
	}

	/**
	 * The server's readiness, for one repository (`owner/name`) and the
	 * server-wide checks, or all the token may see. Null when the server
	 * doesn't answer it (404: an older version, or the Loop not set up).
	 */
	async readiness(repo?: string): Promise<LoopReadiness | null> {
		const response = await this.request(
			"GET",
			`/readiness${repo ? `?repo=${encodeURIComponent(repo)}` : ""}`,
		);
		if (response.status === 404) {
			return null;
		}
		await this.throwFor(response);
		return this.parse(readinessSchema, response);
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
				undefined,
				problem.code,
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
