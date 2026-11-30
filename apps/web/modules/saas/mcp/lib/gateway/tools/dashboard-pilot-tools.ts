import { dashboardPilotRefusal } from "@repo/api/modules/projects/lib/dashboard-pilot-errors";
import {
	type DashboardDraftKind,
	dashboardDraftOptionsSchema,
} from "@repo/api/modules/projects/lib/dashboard-pilot-schema";
import type { FabricToolDefinition } from "@repo/temporal/fabric-tool-definition";
import { z } from "zod";
import { errorResult, jsonResult } from "../tool-results";
import type { GatewaySession } from "../types";
import {
	dashboardPilotSessionAllowed,
	dashboardDraftTool as draftName,
	dashboardPreviewTool as previewName,
	dashboardStatusTool as statusName,
} from "./dashboard-pilot-policy";
import { type PlatformToolHandler, toolFamily } from "./tool-family";

const schema = z.strictObject({ projectId: z.string().trim().min(1).max(128) });
const defaultDraftSchema = schema.transform(
	(input): { projectId: string; kind: DashboardDraftKind } => ({
		...input,
		kind: "summary",
	}),
);
const draftSchema = schema.extend(dashboardDraftOptionsSchema.shape);

export function createDashboardPilotTools(
	authorize: (
		projectId: string,
		session: GatewaySession,
	) => Promise<{ organizationId: string | null } | null>,
) {
	const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, {
		io: "input",
	});
	const { $schema: _draftSchema, ...draftInputSchema } = z.toJSONSchema(
		draftSchema,
		{ io: "input" },
	);
	const definitions: FabricToolDefinition[] = [
		{
			name: statusName,
			description:
				"Read this project's private dashboard status. Requires a signed-in user or project-bound OAuth with dashboard:read consent.",
			inputSchema,
			scope: "dashboard:read",
			annotations: { readOnlyHint: true, idempotentHint: true },
		},
		{
			name: previewName,
			description:
				"Preview a private dashboard summary, report or proposed requirements from current metrics. Requires dashboard:read consent. Uses AI credits and saves no draft.",
			inputSchema: draftInputSchema,
			scope: "dashboard:read",
			annotations: { readOnlyHint: true, idempotentHint: false },
		},
		{
			name: draftName,
			description:
				"Draft a private summary from current dashboard metrics using AI credits. Requires a signed-in user or project-bound OAuth with dashboard:read consent. Saves no draft.",
			inputSchema,
			scope: "dashboard:read",
			annotations: { readOnlyHint: true, idempotentHint: false },
		},
	];
	function handler(draft: boolean, acceptsKind = false): PlatformToolHandler {
		return async (args, session) => {
			const parsed = (
				acceptsKind ? draftSchema : defaultDraftSchema
			).safeParse(args);
			if (!parsed.success) {
				return errorResult(
					acceptsKind
						? "Provide a valid project identifier and choose summary, report or requirements."
						: "Provide a valid project identifier.",
					{ code: "INVALID_INPUT" },
				);
			}
			const { projectId, kind } = parsed.data;
			if (
				!dashboardPilotSessionAllowed(session, projectId) ||
				!session.organizationId
			) {
				return errorResult(
					"Sign in for this project with explicit dashboard:read consent.",
					{ code: "FORBIDDEN" },
				);
			}
			try {
				const access = await authorize(projectId, session);
				if (access?.organizationId !== session.organizationId) {
					return errorResult("Project not found.", {
						code: "NOT_FOUND",
					});
				}
				const commands = await import(
					"@repo/api/modules/projects/lib/dashboard-pilot"
				);
				const input = {
					projectId,
					organizationId: session.organizationId,
				};
				return jsonResult(
					await (draft
						? commands.generateDashboardPilotDraft(
								input,
								session.userId,
								"public-api",
								kind,
							)
						: commands.getDashboardPilotStatus(
								input,
								session.userId,
							)),
				);
			} catch (error) {
				const refusal = dashboardPilotRefusal(error);
				return errorResult(refusal.message, { code: refusal.code });
			}
		};
	}
	return toolFamily(
		definitions,
		new Map([
			[statusName, handler(false)],
			[draftName, handler(true)],
			[previewName, handler(true, true)],
		]),
	);
}
