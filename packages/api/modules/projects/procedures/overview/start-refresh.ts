import { OVERVIEW_REFRESH_MODES } from "@repo/utils/project-overview";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { startOverviewRefresh } from "../../lib/overview/commands";
import { requireOverviewRefreshEnabled } from "../../lib/overview/feature";
import { overviewRefreshStartOutputSchema } from "../../lib/overview/view-schema";

/**
 * Refresh now (Fizzy #2188): start one Overview refresh with the project's
 * default mode, or with a one-time `mode` for this run only. Returns the run
 * to poll with `projects.overview.getRefreshRun`; the refresh itself runs in
 * the background and proposes recommendations only.
 *
 * AUTHORIZATION: the rollout gate first (off → NOT_FOUND for every caller),
 * then `PROJECT_UPDATE` at the gate (no tie → NOT_FOUND, a Viewer →
 * FORBIDDEN); the command checks both again for other transports. Browser
 * sessions only. Refusals: no AI provider (PRECONDITION_FAILED,
 * `AI_PROVIDER_NOT_CONFIGURED`); a run in progress (CONFLICT,
 * `OVERVIEW_REFRESH_IN_PROGRESS` with its `runId` and `mode`); a trashed or
 * draft project (CONFLICT); a busy project (CONFLICT `OVERVIEW_BUSY`,
 * retryable). Audited as `project.overview.refresh_started`.
 */
export const startOverviewRefreshProcedure = tenantProtectedProcedure
	.use(requireOverviewRefreshEnabled())
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/overview/refresh",
		tags: ["Projects", "Overview"],
		summary: "Refresh the project Overview",
		description:
			"Start one background refresh that proposes changes to the Overview. Uses the project's refresh mode unless a one-time mode is given.",
	})
	.input(
		z.object({
			projectId: z.string().min(1),
			/** A one-time mode for this run; the project's default is unchanged. */
			mode: z.enum(OVERVIEW_REFRESH_MODES).optional(),
		}),
	)
	.output(overviewRefreshStartOutputSchema)
	.handler(async ({ input, context }) =>
		startOverviewRefresh(
			{
				projectId: input.projectId,
				userId: context.user.id,
				request: context,
			},
			{ mode: input.mode },
		),
	);
