import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { getOverviewRefreshRun } from "../../lib/overview/commands";
import { requireOverviewRefreshEnabled } from "../../lib/overview/feature";
import { overviewRefreshRunOutputSchema } from "../../lib/overview/view-schema";

/**
 * One Overview refresh run, for polling after Refresh now (Fizzy #2188): its
 * status, mode, whether the mode was a one-time override, trigger, start and
 * completion times, error code and section outcomes. Never recommendation
 * content.
 *
 * AUTHORIZATION: the rollout gate first (off → NOT_FOUND), then the project
 * read gate (`PROJECT_READ`; no tie → NOT_FOUND). A run id of another project
 * is NOT_FOUND. No session check: the poll carries no recommendation content,
 * so any caller that reads the project may poll, a later MCP client included.
 */
export const getOverviewRefreshRunProcedure = tenantProtectedProcedure
	.use(requireOverviewRefreshEnabled())
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/overview/refresh-runs/{runId}",
		tags: ["Projects", "Overview"],
		summary: "Get an Overview refresh run",
		description:
			"The status of one Overview refresh of the project, for polling. Carries no recommendation content.",
	})
	.input(
		z.object({
			projectId: z.string().min(1),
			runId: z.string().min(1),
		}),
	)
	.output(overviewRefreshRunOutputSchema)
	.handler(async ({ input, context }) =>
		getOverviewRefreshRun(
			{ projectId: input.projectId, userId: context.user.id },
			input.runId,
		),
	);
