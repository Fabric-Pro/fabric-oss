/**
 * v1 work item category routes (Area and custom categories).
 *
 * GET  /projects/:projectId/categories                         list categories and values
 * POST /projects/:projectId/categories/:key/resolve            find the value a name refers to
 * POST /projects/:projectId/categories/:key/values             add a value, or return the match
 * PUT  /projects/:projectId/features/:id/categories/:key       set a work item's values
 * POST /projects/:projectId/features/:id/categories/fill       fill a work item's categories with AI
 * POST /projects/:projectId/categories/refill                  refill existing items' categories with AI (background)
 * GET  /projects/:projectId/categories/refill                  the latest refill's status and counts
 * PATCH /projects/:projectId/categories/:key                   set the instruction, auto-fill, descriptions
 * POST /projects/:projectId/categories/:key/instruction/suggest suggest an instruction from a goal
 *
 * Renaming, merging, aliasing and deleting catalog entries stay in the app
 * (project settings) and the project oRPC API: they rewrite tags across the
 * project and need project-settings rights.
 */

import { ORPCError } from "@orpc/client";
import {
	canEditProjectSettings,
	canUpdateProjectStory,
	getProjectAccessById,
	getUserById,
	getVisibleStoryById,
	listStoryCategories,
	MAX_CATEGORY_INSTRUCTION_LENGTH,
	MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH,
	resolveOrCreateStoryCategoryValue,
	resolveStoryCategoryValue,
	StoryCategoryError,
	setStoryCategoryValueDescription,
	setStoryCategoryValues,
	updateStoryCategorySettings,
} from "@repo/database";
import { MAX_CATEGORY_VALUE_NAME_LENGTH } from "@repo/utils/story-category";
import type { Context, Hono } from "hono";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import {
	badRequest,
	forbidden,
	notFound,
	ok,
	resolveV1Context,
} from "./helpers";

/** No AI model is set up (matched by name: `@repo/ai` loads lazily here). */
function isAiNotConfigured(err: unknown): err is Error {
	return err instanceof Error && err.name === "AIProviderNotConfiguredError";
}

/** The classifier loads `@repo/ai`; import it only when a request needs it. */
const classifier = () => import("@repo/temporal/story-category-classifier");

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

function categoryErrorResponse(c: V1Context, err: unknown) {
	if (err instanceof StoryCategoryError) {
		if (err.code === "NOT_FOUND") {
			return c.json({ error: { message: err.message } }, 404);
		}
		if (err.code === "CONFLICT") {
			return c.json({ error: { message: err.message } }, 409);
		}
		return c.json(badRequest(err.message), 400);
	}
	if (isAiNotConfigured(err)) {
		return c.json(
			{ error: { code: "PRECONDITION_FAILED", message: err.message } },
			412,
		);
	}
	throw err;
}

async function readBody(c: V1Context): Promise<Record<string, unknown> | null> {
	try {
		const body = await c.req.json();
		return body && typeof body === "object" && !Array.isArray(body)
			? (body as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

async function readName(c: V1Context): Promise<string | null> {
	try {
		const body = (await c.req.json()) as { name?: unknown } | null;
		const name = typeof body?.name === "string" ? body.name.trim() : "";
		return name && name.length <= MAX_CATEGORY_VALUE_NAME_LENGTH
			? name
			: null;
	} catch {
		return null;
	}
}

export function registerCategoryRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.get(
		"/projects/:projectId/categories",
		requireScope("features:read"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			const categories = await listStoryCategories(scope.projectId);
			return c.json(ok({ categories }));
		},
	);

	app.post(
		"/projects/:projectId/categories/:key/resolve",
		requireScope("features:read"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			const name = await readName(c);
			if (!name) {
				return c.json(
					badRequest(
						`name is required (at most ${MAX_CATEGORY_VALUE_NAME_LENGTH} characters)`,
					),
					400,
				);
			}
			try {
				const value = await resolveStoryCategoryValue({
					projectId: scope.projectId,
					categoryKey: c.req.param("key") as string,
					name,
				});
				return c.json(ok({ value }));
			} catch (err) {
				return categoryErrorResponse(c, err);
			}
		},
	);

	app.post(
		"/projects/:projectId/categories/:key/values",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			if (!(await canUpdateProjectStory(scope.projectId, scope.userId))) {
				return c.json(
					forbidden(
						"No permission to update features in this project",
					),
					403,
				);
			}
			const name = await readName(c);
			if (!name) {
				return c.json(
					badRequest(
						`name is required (at most ${MAX_CATEGORY_VALUE_NAME_LENGTH} characters)`,
					),
					400,
				);
			}
			try {
				const result = await resolveOrCreateStoryCategoryValue({
					projectId: scope.projectId,
					categoryKey: c.req.param("key") as string,
					name,
					createdById: scope.userId,
				});
				return c.json(ok(result), result.created ? 201 : 200);
			} catch (err) {
				return categoryErrorResponse(c, err);
			}
		},
	);

	app.put(
		"/projects/:projectId/features/:id/categories/:key",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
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
			let body: { values?: unknown; allowCreate?: unknown };
			try {
				body = await c.req.json();
			} catch {
				return c.json(badRequest("Invalid JSON body"), 400);
			}
			const raw = Array.isArray(body?.values) ? body.values : null;
			if (!raw || raw.length > 20) {
				return c.json(
					badRequest(
						"values must be an array of up to 20 { id } or { name }",
					),
					400,
				);
			}
			const values: { id?: string; name?: string }[] = [];
			for (const item of raw) {
				const id = typeof item?.id === "string" ? item.id : undefined;
				const name =
					typeof item?.name === "string"
						? item.name.trim()
						: undefined;
				if (!id && !name) {
					return c.json(
						badRequest("each value needs an id or a name"),
						400,
					);
				}
				values.push({ id, name });
			}
			const actor = await getUserById(scope.userId);
			try {
				const result = await setStoryCategoryValues({
					projectId: scope.projectId,
					storyId: story.id,
					categoryKey: c.req.param("key") as string,
					values,
					allowCreate: body.allowCreate !== false,
					actorId: scope.userId,
					actorName: actor?.name ?? null,
				});
				return c.json(ok(result));
			} catch (err) {
				return categoryErrorResponse(c, err);
			}
		},
	);

	app.post(
		"/projects/:projectId/features/:id/categories/fill",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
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
			const body = (await readBody(c)) ?? {};
			const keys = Array.isArray(body.categoryKeys)
				? body.categoryKeys.filter(
						(k): k is string => typeof k === "string",
					)
				: undefined;
			try {
				const results = await (await classifier()).fillStoryCategories({
					projectId: scope.projectId,
					organizationId: scope.organizationId,
					userId: scope.userId,
					storyIds: [story.id],
					categoryKeys: keys,
					withProjectContext: true,
				});
				return c.json(ok({ results }));
			} catch (err) {
				return categoryErrorResponse(c, err);
			}
		},
	);

	app.post(
		"/projects/:projectId/categories/refill",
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
			const body = (await readBody(c)) ?? {};
			const { startStoryCategoryRefill } = await import(
				"../projects/lib/story-category-refill"
			);
			try {
				const result = await startStoryCategoryRefill({
					projectId: scope.projectId,
					organizationId: scope.organizationId,
					userId: scope.userId,
					categoryKeys: Array.isArray(body.categoryKeys)
						? body.categoryKeys.filter(
								(k): k is string => typeof k === "string",
							)
						: undefined,
					includeClosed: body.includeClosed === true,
				});
				return c.json(ok(result), 202);
			} catch (err) {
				if (err instanceof ORPCError) {
					const status =
						err.code === "CONFLICT"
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
		},
	);

	app.get(
		"/projects/:projectId/categories/refill",
		requireScope("features:read"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			const { latestStoryCategoryRefill } = await import(
				"../projects/lib/story-category-refill"
			);
			return c.json(
				ok({ job: await latestStoryCategoryRefill(scope.projectId) }),
			);
		},
	);

	app.patch(
		"/projects/:projectId/categories/:key",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			if (
				!(await canEditProjectSettings(scope.projectId, scope.userId))
			) {
				return c.json(
					forbidden(
						"No permission to change this project's settings",
					),
					403,
				);
			}
			const body = await readBody(c);
			if (!body) {
				return c.json(badRequest("Invalid JSON body"), 400);
			}
			const instruction =
				body.instruction === null
					? null
					: typeof body.instruction === "string"
						? body.instruction
						: undefined;
			if (
				typeof instruction === "string" &&
				instruction.length > MAX_CATEGORY_INSTRUCTION_LENGTH
			) {
				return c.json(
					badRequest(
						`instruction is at most ${MAX_CATEGORY_INSTRUCTION_LENGTH} characters`,
					),
					400,
				);
			}
			const descriptions = Array.isArray(body.valueDescriptions)
				? body.valueDescriptions
				: [];
			if (descriptions.length > 50) {
				return c.json(
					badRequest("valueDescriptions holds at most 50 values"),
					400,
				);
			}
			const key = c.req.param("key") as string;
			try {
				const category = await updateStoryCategorySettings({
					projectId: scope.projectId,
					categoryKey: key,
					instruction,
					autoFill:
						typeof body.autoFill === "boolean"
							? body.autoFill
							: undefined,
					allowNewValues:
						typeof body.allowNewValues === "boolean"
							? body.allowNewValues
							: undefined,
				});
				const values = [];
				for (const item of descriptions) {
					const name =
						typeof item?.name === "string" ? item.name.trim() : "";
					const description =
						typeof item?.description === "string"
							? item.description
							: null;
					if (
						!name ||
						name.length > MAX_CATEGORY_VALUE_NAME_LENGTH ||
						(description?.length ?? 0) >
							MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH
					) {
						return c.json(
							badRequest(
								"each value description needs a name and a description of at most 500 characters",
							),
							400,
						);
					}
					const { value } = await resolveOrCreateStoryCategoryValue({
						projectId: scope.projectId,
						categoryKey: key,
						name,
						createdById: scope.userId,
					});
					values.push(
						await setStoryCategoryValueDescription({
							projectId: scope.projectId,
							valueId: value.id,
							description,
						}),
					);
				}
				return c.json(ok({ category, values }));
			} catch (err) {
				return categoryErrorResponse(c, err);
			}
		},
	);

	app.post(
		"/projects/:projectId/categories/:key/instruction/suggest",
		requireScope("features:write"),
		async (c) => {
			const scope = await projectScope(c);
			if ("response" in scope) {
				return scope.response;
			}
			if (
				!(await canEditProjectSettings(scope.projectId, scope.userId))
			) {
				return c.json(
					forbidden(
						"No permission to change this project's settings",
					),
					403,
				);
			}
			const body = await readBody(c);
			const goal = typeof body?.goal === "string" ? body.goal.trim() : "";
			if (goal.length < 3 || goal.length > 2000) {
				return c.json(
					badRequest("goal is required (3 to 2000 characters)"),
					400,
				);
			}
			const key = c.req.param("key") as string;
			const known = (await listStoryCategories(scope.projectId)).some(
				(category) => category.key === key,
			);
			if (!known) {
				return c.json(notFound("Category"), 404);
			}
			try {
				const suggestion = await (
					await classifier()
				).suggestCategoryInstruction({
					projectId: scope.projectId,
					organizationId: scope.organizationId,
					userId: scope.userId,
					categoryKey: key,
					goal,
				});
				return c.json(ok(suggestion));
			} catch (err) {
				return categoryErrorResponse(c, err);
			}
		},
	);
}
