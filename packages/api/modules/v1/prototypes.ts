/**
 * External API v1 - feature prototypes (Fizzy #2611).
 *
 *   POST /projects/:projectId/prototypes                start generating a prototype of a feature
 *   GET  /projects/:projectId/prototypes/runs/:runId   a prototype run's state
 *
 * The same operations as the app's procedures and the MCP gateway's tools
 * (`../prototypes/lib/prototype-runs`): the PROTOTYPE_SANDBOX flag, the
 * placement and feature checks, and the style disclosure, which a caller must
 * acknowledge explicitly. The project goes through `resolveContextProject`
 * with the caller's live STORY_UPDATE (start) or STORY_READ (read); the
 * organization is the project's host, never the request's.
 */

import { ORPCError } from "@orpc/server";
import { db } from "@repo/database";
import { Permissions } from "@repo/permissions";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import { MAX_PROTOTYPE_IDEA_CHARS } from "../prototypes/lib/prototype-idea";
import type { PrototypeCaller } from "../prototypes/lib/prototype-runs";
import {
	type RequiredContextPermission,
	resolveContextProject,
} from "./contexts";
import { ok } from "./helpers";

type V1Context = Context<{ Variables: ExternalApiVariables }>;

const START_PERMISSION: RequiredContextPermission = {
	permission: Permissions.STORY_UPDATE,
	refusal: "No permission to add pages to this project's features",
	organizationRefusal: "Prototypes require an organization project",
	personalRefusal:
		"Prototypes are an organization surface; ?personal=1 is not supported",
};

const READ_PERMISSION: RequiredContextPermission = {
	permission: Permissions.STORY_READ,
	refusal: "No permission to read this project's features",
	organizationRefusal: "Prototypes require an organization project",
	personalRefusal:
		"Prototypes are an organization surface; ?personal=1 is not supported",
};

const startBody = z.object({
	storyId: z.string().min(1),
	idea: z.string().trim().max(MAX_PROTOTYPE_IDEA_CHARS).optional(),
	acknowledgeStyleDisclosure: z.boolean(),
});

/** The app procedure's rate-limit key, so every transport shares one budget. */
const GENERATE_RATE_LIMIT_PATH = ["prototypes", "generate"] as const;

const ERROR_STATUS: Readonly<
	Record<string, 400 | 403 | 404 | 429 | 500 | 503>
> = {
	BAD_REQUEST: 400,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	TOO_MANY_REQUESTS: 429,
	INTERNAL_SERVER_ERROR: 500,
	SERVICE_UNAVAILABLE: 503,
};

function refusal(c: V1Context, error: unknown) {
	if (error instanceof ORPCError) {
		return c.json(
			{ error: { code: error.code, message: error.message } },
			ERROR_STATUS[error.code] ?? 400,
		);
	}
	throw error;
}

async function resolveCaller(
	c: V1Context,
	required: RequiredContextPermission,
): Promise<PrototypeCaller | Response> {
	const resolved = await resolveContextProject(
		c.req.param("projectId") ?? "",
		c.get("externalApiContext"),
		{ org: c.req.query("org"), personal: c.req.query("personal") === "1" },
		required,
	);
	if ("error" in resolved) {
		return c.json({ error: resolved.error }, resolved.status);
	}
	const user = await db.user.findUnique({
		where: { id: resolved.userId },
		select: { email: true },
	});
	return {
		organizationId: resolved.organizationId,
		userId: resolved.userId,
		userEmail: user?.email ?? "",
	};
}

export function registerPrototypeRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.post(
		"/projects/:projectId/prototypes",
		requireScope("frames:write"),
		bodyLimit({ maxSize: 16 * 1024 }),
		async (c: V1Context) => {
			const parsed = startBody.safeParse(
				await c.req.json().catch(() => null),
			);
			if (!parsed.success) {
				return c.json(
					{
						error: {
							code: "BAD_REQUEST",
							message:
								"storyId and acknowledgeStyleDisclosure (boolean) are required; idea is optional text.",
						},
					},
					400,
				);
			}
			const caller = await resolveCaller(c, START_PERMISSION);
			if (caller instanceof Response) {
				return caller;
			}
			try {
				// Loaded on use, as the service below: both pull in billing and
				// Temporal, which no other v1 route loads.
				const { enforceAiRateLimit } = await import(
					"../../orpc/procedures"
				);
				await enforceAiRateLimit(
					caller.userId,
					GENERATE_RATE_LIMIT_PATH,
				);
				const { requestPrototype } = await import(
					"../prototypes/lib/prototype-runs"
				);
				const started = await requestPrototype(caller, {
					projectId: c.req.param("projectId") ?? "",
					...parsed.data,
				});
				return c.json(ok(started), 202);
			} catch (error) {
				return refusal(c, error);
			}
		},
	);

	app.get(
		"/projects/:projectId/prototypes/runs/:runId",
		requireScope("frames:read"),
		async (c: V1Context) => {
			const caller = await resolveCaller(c, READ_PERMISSION);
			if (caller instanceof Response) {
				return caller;
			}
			try {
				const { readPrototypeRun } = await import(
					"../prototypes/lib/prototype-runs"
				);
				return c.json(
					ok(
						await readPrototypeRun(caller, {
							projectId: c.req.param("projectId") ?? "",
							runId: c.req.param("runId") ?? "",
						}),
					),
				);
			} catch (error) {
				return refusal(c, error);
			}
		},
	);
}
