/**
 * Public v1 API: move or copy a code repository's AI files into a separate
 * instructions repository, and sync a copy one way from its code repository
 * (specs/2026-10-21-ai-artifacts-hub §5.2; specs/2026-12-01-copy-ai-files).
 *
 *   GET  /projects/:projectId/instructions/consolidation                 the newest move or copy
 *   POST /projects/:projectId/instructions/consolidation/preview         plan a code repository's AI files
 *   POST /projects/:projectId/instructions/consolidation                 start a move or a copy
 *   POST /projects/:projectId/instructions/consolidation/retry           retry a failed move or copy
 *   POST /projects/:projectId/instructions/consolidation/sync            sync a copy from its code repository
 *   GET  /projects/:projectId/instructions/consolidation/cleanup-pull-request        a move's cleanup pull request
 *   POST /projects/:projectId/instructions/consolidation/cleanup-pull-request/merge  merge it
 *
 * Every route runs the object-level gate of every instruction route
 * (`resolveInstructionProject`: the creator's live permission, the
 * organization binding of an organization key, a project-bound credential's
 * own project), then the same command functions the Portal's procedures and
 * the MCP tools call, which check the live INSTRUCTION_CREATE and
 * PROJECT_SETTINGS_EDIT themselves. Reads need `instructions:read`; anything
 * that creates a repository, changes where the instructions come from,
 * writes a commit or merges a pull request is project configuration:
 * `projects:write`, never `instructions:write`.
 */
import { ORPCError } from "@orpc/client";
import { db } from "@repo/database";
import { Permissions } from "@repo/permissions";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import { badRequest, ok } from "./helpers";
import { resolveInstructionProject } from "./instruction-project-gate";

type Ctx = Context<{ Variables: ExternalApiVariables }>;

const BASE = "/projects/:projectId/instructions/consolidation";

const commands = () =>
	import("../projects/procedures/instructions/repository-sync/consolidate");
const cleanupCommands = () =>
	import(
		"../projects/procedures/instructions/repository-sync/consolidation-cleanup"
	);

async function gate(c: Ctx, write: boolean) {
	return resolveInstructionProject(
		c.req.param("projectId") ?? "",
		c.get("externalApiContext"),
		{
			org: c.req.query("org"),
			personal: c.req.query("personal") === "1",
			...(write
				? { requiredPermission: Permissions.INSTRUCTION_CREATE }
				: {}),
		},
	);
}

async function actorFor(c: Ctx, userId: string) {
	const apiCtx = c.get("externalApiContext");
	const user = await db.user.findUnique({
		where: { id: userId },
		select: { name: true },
	});
	return {
		userId,
		userName: user?.name ?? "",
		type:
			apiCtx.keyType === "oauth"
				? ("agent" as const)
				: ("api_key" as const),
		via: "api" as const,
		keyPrefix: apiCtx.keyPrefix,
		request: { headers: c.req.raw.headers },
	};
}

async function body<T extends z.ZodType>(
	c: Ctx,
	schema: T,
): Promise<{ data: z.output<T> } | { error: string }> {
	let raw: unknown;
	try {
		raw = await c.req.json();
	} catch {
		return { error: "Invalid JSON body" };
	}
	const parsed = schema.safeParse(raw);
	return parsed.success
		? { data: parsed.data }
		: { error: parsed.error.issues[0]?.message ?? "Invalid body" };
}

const STATUS: Record<string, 400 | 401 | 403 | 404 | 409 | 412 | 429> = {
	BAD_REQUEST: 400,
	UNAUTHORIZED: 401,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	CONFLICT: 409,
	PRECONDITION_FAILED: 412,
	TOO_MANY_REQUESTS: 429,
};

/** A command's refusal as `{ error: { message, code } }` with its status; anything else is 503. */
function failure(c: Ctx, error: unknown) {
	if (error instanceof ORPCError) {
		const data = (error.data ?? {}) as Record<string, unknown>;
		const status = STATUS[error.code];
		if (status) {
			return c.json(
				{
					error: {
						message: error.message,
						...(typeof data.code === "string"
							? { code: data.code }
							: {}),
						...(typeof data.retryAfter === "number"
							? { retryAfter: data.retryAfter }
							: {}),
						...(typeof data.acceptedPermissions === "string"
							? { acceptedPermissions: data.acceptedPermissions }
							: {}),
					},
				},
				status,
			);
		}
	}
	return c.json(
		{
			error: {
				message:
					"The action on the AI files could not be completed. Try again.",
			},
		},
		503,
	);
}

export function registerInstructionConsolidationRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.get(BASE, requireScope("instructions:read"), async (c: Ctx) => {
		const resolved = await gate(c, false);
		if ("error" in resolved) {
			return c.json({ error: resolved.error }, resolved.status);
		}
		try {
			const { getConsolidationCommand } = await commands();
			return c.json(
				ok(
					await getConsolidationCommand(
						{ projectId: c.req.param("projectId") ?? "" },
						await actorFor(c, resolved.userId),
					),
				),
			);
		} catch (error) {
			return failure(c, error);
		}
	});

	app.post(
		`${BASE}/preview`,
		requireScope("projects:write"),
		async (c: Ctx) => {
			const input = await body(
				c,
				z.object({ repositoryIntegrationId: z.string().min(1) }),
			);
			if ("error" in input) {
				return c.json(badRequest(input.error), 400);
			}
			const resolved = await gate(c, true);
			if ("error" in resolved) {
				return c.json({ error: resolved.error }, resolved.status);
			}
			try {
				const { previewConsolidationCommand } = await commands();
				return c.json(
					ok(
						await previewConsolidationCommand(
							{
								projectId: c.req.param("projectId") ?? "",
								repositoryIntegrationId:
									input.data.repositoryIntegrationId,
							},
							await actorFor(c, resolved.userId),
						),
					),
				);
			} catch (error) {
				return failure(c, error);
			}
		},
	);

	app.post(BASE, requireScope("projects:write"), async (c: Ctx) => {
		const { startConsolidationInput, startConsolidationCommand } =
			await commands();
		const input = await body(c, startConsolidationInput);
		if ("error" in input) {
			return c.json(badRequest(input.error), 400);
		}
		const resolved = await gate(c, true);
		if ("error" in resolved) {
			return c.json({ error: resolved.error }, resolved.status);
		}
		try {
			return c.json(
				ok(
					await startConsolidationCommand(
						{
							...input.data,
							projectId: c.req.param("projectId") ?? "",
						},
						await actorFor(c, resolved.userId),
					),
				),
				202,
			);
		} catch (error) {
			return failure(c, error);
		}
	});

	for (const [suffix, pick] of [
		["retry", "retryConsolidationCommand"],
		["sync", "syncConsolidationCommand"],
	] as const) {
		app.post(
			`${BASE}/${suffix}`,
			requireScope("projects:write"),
			async (c: Ctx) => {
				const resolved = await gate(c, true);
				if ("error" in resolved) {
					return c.json({ error: resolved.error }, resolved.status);
				}
				try {
					const command = (await commands())[pick];
					return c.json(
						ok(
							await command(
								{ projectId: c.req.param("projectId") ?? "" },
								await actorFor(c, resolved.userId),
							),
						),
						202,
					);
				} catch (error) {
					return failure(c, error);
				}
			},
		);
	}

	app.get(
		`${BASE}/cleanup-pull-request`,
		requireScope("instructions:read"),
		async (c: Ctx) => {
			const resolved = await gate(c, false);
			if ("error" in resolved) {
				return c.json({ error: resolved.error }, resolved.status);
			}
			try {
				const { getConsolidationCleanupPullRequestCommand } =
					await cleanupCommands();
				return c.json(
					ok(
						await getConsolidationCleanupPullRequestCommand(
							{ projectId: c.req.param("projectId") ?? "" },
							await actorFor(c, resolved.userId),
						),
					),
				);
			} catch (error) {
				return failure(c, error);
			}
		},
	);

	app.post(
		`${BASE}/cleanup-pull-request/merge`,
		requireScope("projects:write"),
		async (c: Ctx) => {
			const {
				mergeConsolidationCleanupPullRequestInput,
				mergeConsolidationCleanupPullRequestCommand,
			} = await cleanupCommands();
			const input = await body(
				c,
				mergeConsolidationCleanupPullRequestInput,
			);
			if ("error" in input) {
				return c.json(badRequest(input.error), 400);
			}
			const resolved = await gate(c, true);
			if ("error" in resolved) {
				return c.json({ error: resolved.error }, resolved.status);
			}
			try {
				return c.json(
					ok(
						await mergeConsolidationCleanupPullRequestCommand(
							{
								...input.data,
								projectId: c.req.param("projectId") ?? "",
							},
							await actorFor(c, resolved.userId),
						),
					),
				);
			} catch (error) {
				return failure(c, error);
			}
		},
	);
}
