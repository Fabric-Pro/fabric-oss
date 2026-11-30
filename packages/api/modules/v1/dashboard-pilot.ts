import { Permissions } from "@repo/permissions";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireScope } from "../external-api/middleware/api-key-auth";
import type { ExternalApiVariables } from "../external-api/types";
import { dashboardPilotRefusal } from "../projects/lib/dashboard-pilot-errors";
import {
	type DashboardDraftKind,
	dashboardDraftOptionsSchema,
} from "../projects/lib/dashboard-pilot-schema";
import { resolveContextProject } from "./contexts";
import { ok } from "./helpers";

async function dashboard(
	c: Context<{ Variables: ExternalApiVariables }>,
	draft: boolean,
) {
	const credential = c.get("externalApiContext");
	const projectId = c.req.param("projectId") ?? "";
	if (
		credential.keyType !== "oauth" ||
		credential.boundProjectId !== projectId ||
		!credential.organizationId ||
		!credential.scopes.includes("dashboard:read")
	) {
		return c.json(
			{
				error: {
					code: "FORBIDDEN",
					message:
						"Run fabric auth login --project <id> --dashboard to authorize this source. Remove FABRIC_API_KEY from this invocation if it selects an API key.",
				},
			},
			403,
		);
	}
	if (Object.keys(c.req.query()).some((key) => key !== "org")) {
		return c.json(
			{
				error: {
					code: "INVALID_INPUT",
					message: "Only the organization selector is supported.",
				},
			},
			400,
		);
	}
	let kind: DashboardDraftKind = "summary";
	if (draft) {
		const body = await c.req.text();
		try {
			kind = dashboardDraftOptionsSchema.parse(
				body.trim() ? JSON.parse(body) : {},
			).kind;
		} catch {
			return c.json(
				{
					error: {
						code: "INVALID_INPUT",
						message: "Choose summary, report or requirements.",
					},
				},
				400,
			);
		}
	}
	try {
		const actor = await resolveContextProject(
			projectId,
			credential,
			{ org: c.req.query("org"), personal: false },
			{
				permission: Permissions.CONTEXT_READ,
				refusal: "Project context access is required.",
			},
		);
		if ("error" in actor) {
			return c.json({ error: actor.error }, actor.status);
		}
		if (actor.organizationId !== credential.organizationId) {
			return c.json(
				{ error: { code: "NOT_FOUND", message: "Project not found." } },
				404,
			);
		}
		const commands = await import("../projects/lib/dashboard-pilot");
		const input = { projectId, organizationId: credential.organizationId };
		return c.json(
			ok(
				await (draft
					? commands.generateDashboardPilotDraft(
							input,
							credential.userId,
							"public-api",
							kind,
						)
					: commands.getDashboardPilotStatus(
							input,
							credential.userId,
						)),
			),
		);
	} catch (error) {
		const refusal = dashboardPilotRefusal(error);
		return c.json(
			{ error: { code: refusal.code, message: refusal.message } },
			refusal.status,
		);
	}
}

export function registerDashboardPilotRoutes(
	app: Hono<{ Variables: ExternalApiVariables }>,
) {
	const path = "/projects/:projectId/contexts/dashboard";
	app.get(path, requireScope("dashboard:read"), (c) => dashboard(c, false));
	app.post(
		`${path}/draft`,
		requireScope("dashboard:read"),
		bodyLimit({ maxSize: 128 }),
		(c) => dashboard(c, true),
	);
}
