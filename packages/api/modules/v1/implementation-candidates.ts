import { ORPCError } from "@orpc/client";
import { Permissions } from "@repo/permissions";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import {
	dismissImplementationCandidate,
	listImplementationCandidates,
} from "../projects/lib/implementation-candidates";
import { resolveContextProject } from "./contexts";
import { badRequest, ok } from "./helpers";

type Env = { Variables: ExternalApiVariables };

const dismissBody = z.strictObject({
	mergeCommitSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
	mergedAt: z.iso
		.datetime({ offset: true })
		.transform((value) => new Date(value)),
});

async function invoke(
	c: Context<Env>,
	permission: typeof Permissions.STORY_READ | typeof Permissions.STORY_UPDATE,
	command: (actor: {
		userId: string;
		organizationId: string;
		projectId: string;
	}) => Promise<object>,
) {
	c.header("Cache-Control", "private, no-store");
	const projectId = c.req.param("projectId") ?? "";
	const actor = await resolveContextProject(
		projectId,
		c.get("externalApiContext"),
		{ org: c.req.query("org"), personal: c.req.query("personal") === "1" },
		{
			permission,
			refusal: "Missing required project permission",
			organizationRefusal:
				"Implementation review requires an organization project",
			personalRefusal:
				"Implementation review requires an organization project",
		},
	);
	if ("error" in actor) {
		return c.json({ error: actor.error }, actor.status);
	}
	try {
		return c.json(ok(await command({ ...actor, projectId })));
	} catch (error) {
		if (error instanceof ORPCError) {
			const status =
				error.code === "NOT_FOUND"
					? 404
					: error.code === "FORBIDDEN"
						? 403
						: 400;
			return c.json(
				{ error: { code: error.code, message: error.message } },
				status,
			);
		}
		throw error;
	}
}

export function registerImplementationCandidateRoutes(app: Hono<Env>) {
	app.get(
		"/projects/:projectId/implementation-candidates",
		requireScope("features:read"),
		(c) =>
			invoke(c, Permissions.STORY_READ, (actor) =>
				listImplementationCandidates(
					{
						projectId: actor.projectId,
						organizationId: actor.organizationId,
					},
					actor.userId,
				),
			),
	);
	app.post(
		"/projects/:projectId/implementation-candidates/:candidateId/dismiss",
		requireScope("features:write"),
		bodyLimit({
			maxSize: 1024,
			onError: (c) =>
				c.json(badRequest("Evidence body is too large"), 413),
		}),
		(c) =>
			invoke(c, Permissions.STORY_UPDATE, async (actor) => {
				const parsed = dismissBody.safeParse(
					await c.req.json().catch(() => null),
				);
				if (!parsed.success) {
					throw new ORPCError("BAD_REQUEST", {
						message:
							"Provide the reviewed merge SHA and ISO merge timestamp",
					});
				}
				const api = c.get("externalApiContext");
				return dismissImplementationCandidate(
					{
						projectId: actor.projectId,
						organizationId: actor.organizationId,
						candidateId: c.req.param("candidateId"),
						...parsed.data,
					},
					actor.userId,
					{
						request: { headers: c.req.raw.headers },
						actor: {
							type: api.keyType === "oauth" ? "agent" : "api_key",
							userId: actor.userId,
						},
					},
				);
			}),
	);
}
