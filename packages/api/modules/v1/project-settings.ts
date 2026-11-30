import { ORPCError } from "@orpc/client";
import { PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH } from "@repo/config/project-settings";
import { Permissions } from "@repo/permissions";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import { searchProjectSettings } from "../projects/procedures/search-settings";
import { resolveContextProject } from "./contexts";
import { badRequest, ok } from "./helpers";

const searchBody = z.strictObject({
	query: z
		.string()
		.trim()
		.min(1)
		.max(PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH),
});

export function registerProjectSettingsRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	app.post(
		"/projects/:projectId/settings/search",
		requireScope("projects:read"),
		bodyLimit({
			maxSize: 4096,
			onError: (c) =>
				c.json(badRequest("Settings query is too large"), 413),
		}),
		async (c) => {
			c.header("Cache-Control", "private, no-store");
			const projectId = c.req.param("projectId");
			const actor = await resolveContextProject(
				projectId,
				c.get("externalApiContext"),
				{
					org: c.req.query("org"),
					personal: c.req.query("personal") === "1",
				},
				{
					permission: Permissions.PROJECT_SETTINGS_READ,
					refusal: "No permission to read this project's settings",
					organizationRefusal:
						"Settings search requires an organization project",
					personalRefusal:
						"Settings search requires an organization project",
				},
			);
			if ("error" in actor) {
				return c.json({ error: actor.error }, actor.status);
			}
			const parsed = searchBody.safeParse(
				await c.req.json().catch(() => null),
			);
			if (!parsed.success) {
				return c.json(
					badRequest("Provide a settings query of 1–500 characters"),
					400,
				);
			}
			try {
				return c.json(
					ok(
						await searchProjectSettings(
							{
								projectId,
								organizationId: actor.organizationId,
								...parsed.data,
							},
							actor.userId,
						),
					),
				);
			} catch (error) {
				if (error instanceof ORPCError) {
					const body = {
						error: { code: error.code, message: error.message },
					};
					switch (error.code) {
						case "BAD_REQUEST":
							return c.json(body, 400);
						case "UNAUTHORIZED":
							return c.json(body, 401);
						case "FORBIDDEN":
							return c.json(body, 403);
						case "NOT_FOUND":
							return c.json(body, 404);
						case "TOO_MANY_REQUESTS":
							return c.json(body, 429);
						default:
							return c.json(
								{
									error: {
										message:
											"Settings search is unavailable.",
									},
								},
								503,
							);
					}
				}
				return c.json(
					{ error: { message: "Settings search is unavailable." } },
					503,
				);
			}
		},
	);
}
