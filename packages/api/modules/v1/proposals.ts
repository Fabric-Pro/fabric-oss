/**
 * v1 pending proposal investigation routes.
 *
 * POST /projects/:projectId/proposals/:proposalId/investigation  investigate the proposal (background)
 * GET  /projects/:projectId/proposals/:proposalId/investigation  the stored investigation, or null
 * POST /projects/:projectId/features/:id/pre-investigation        pre-investigate a work item (background)
 * GET  /projects/:projectId/features/:id/pre-investigation        its stored pre-investigation, or null
 *
 * The investigation reads the project's code, Living Memory, decisions,
 * documents and backlog and stores its findings on the proposal. It never
 * changes the proposal's items. Reviewing and approving proposals stays in
 * the app.
 */

import { ORPCError } from "@orpc/client";
import {
	canUpdateProjectStory,
	getProjectAccessById,
	getVisibleStoryById,
} from "@repo/database";
import type { Context, Hono } from "hono";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import { forbidden, notFound, ok, resolveV1Context } from "./helpers";

type V1Context = Context<{ Variables: ExternalApiVariables }>;

/** Resolve the caller and the project, or return the error response. */
async function projectScope(c: V1Context) {
	const ctx = await resolveV1Context(
		c.get("externalApiContext"),
		c.req.query("org"),
		c.req.query("personal") === "1",
		c.req.param("projectId"),
	);
	if ("error" in ctx) {
		return {
			response: c.json({ error: { message: ctx.error } }, ctx.status),
		};
	}
	const projectId = c.req.param("projectId") as string;
	const project = await getProjectAccessById(
		projectId,
		ctx.userId,
		ctx.organizationId ?? undefined,
	);
	if (!project) {
		return { response: c.json(notFound("Project"), 404) };
	}
	return {
		projectId,
		userId: ctx.userId,
		organizationId: ctx.organizationId ?? null,
	};
}

function errorResponse(c: V1Context, err: unknown) {
	if (err instanceof ORPCError) {
		const status =
			err.code === "NOT_FOUND"
				? 404
				: err.code === "CONFLICT"
					? 409
					: err.code === "PRECONDITION_FAILED"
						? 412
						: 500;
		return c.json(
			{ error: { code: err.code, message: err.message } },
			status,
		);
	}
	throw err;
}

export function registerProposalRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.post(
		"/projects/:projectId/proposals/:proposalId/investigation",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			if (!scope.organizationId) {
				return c.json(notFound("Project"), 404);
			}
			if (!(await canUpdateProjectStory(scope.projectId, scope.userId))) {
				return c.json(
					forbidden(
						"No permission to update features in this project",
					),
					403,
				);
			}
			const { startProposalInvestigation } = await import(
				"../projects/lib/proposal-investigation"
			);
			let body: { changeIndexes?: unknown } = {};
			try {
				body = (await c.req.json()) ?? {};
			} catch {
				// No body: the automatic selection.
			}
			const changeIndexes = Array.isArray(body.changeIndexes)
				? body.changeIndexes
						.filter(
							(i): i is number =>
								Number.isInteger(i) && (i as number) >= 0,
						)
						.slice(0, 50)
				: undefined;
			try {
				const result = await startProposalInvestigation({
					projectId: scope.projectId,
					organizationId: scope.organizationId,
					userId: scope.userId,
					proposalId: c.req.param("proposalId") as string,
					changeIndexes,
				});
				return c.json(ok(result), 202);
			} catch (err) {
				return errorResponse(c, err);
			}
		},
	);

	app.get(
		"/projects/:projectId/proposals/:proposalId/investigation",
		requireScope("features:read"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			const { getProposalInvestigation } = await import(
				"../projects/lib/proposal-investigation"
			);
			try {
				return c.json(
					ok(
						await getProposalInvestigation({
							projectId: scope.projectId,
							organizationId: scope.organizationId,
							proposalId: c.req.param("proposalId") as string,
						}),
					),
				);
			} catch (err) {
				return errorResponse(c, err);
			}
		},
	);

	app.post(
		"/projects/:projectId/features/:id/pre-investigation",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			if (!scope.organizationId) {
				return c.json(notFound("Project"), 404);
			}
			if (!(await canUpdateProjectStory(scope.projectId, scope.userId))) {
				return c.json(
					forbidden(
						"No permission to update features in this project",
					),
					403,
				);
			}
			const story = await getVisibleStoryById(
				c.req.param("id") as string,
				scope.projectId,
			);
			if (!story) {
				return c.json(notFound("Feature"), 404);
			}
			let body: { force?: unknown } = {};
			try {
				body = (await c.req.json()) ?? {};
			} catch {
				// No body: a person's request.
			}
			const { startStoryPreInvestigation } = await import(
				"../projects/lib/story-pre-investigation"
			);
			try {
				const result = await startStoryPreInvestigation({
					projectId: scope.projectId,
					organizationId: scope.organizationId,
					userId: scope.userId,
					storyId: story.id,
					force: body.force !== false,
				});
				return c.json(ok(result), 202);
			} catch (err) {
				return errorResponse(c, err);
			}
		},
	);

	app.get(
		"/projects/:projectId/features/:id/pre-investigation",
		requireScope("features:read"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			const story = await getVisibleStoryById(
				c.req.param("id") as string,
				scope.projectId,
			);
			if (!story) {
				return c.json(notFound("Feature"), 404);
			}
			const { getStoryPreInvestigation } = await import(
				"../projects/lib/story-pre-investigation"
			);
			try {
				return c.json(
					ok(
						await getStoryPreInvestigation({
							projectId: scope.projectId,
							organizationId: scope.organizationId,
							storyId: story.id,
						}),
					),
				);
			} catch (err) {
				return errorResponse(c, err);
			}
		},
	);
}
