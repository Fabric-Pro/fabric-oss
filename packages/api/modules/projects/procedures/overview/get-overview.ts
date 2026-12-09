import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { readOverview } from "../../lib/overview/commands";
import { requireOverviewRefreshEnabled } from "../../lib/overview/feature";
import { overviewViewSchema } from "../../lib/overview/view-schema";

/**
 * The Project Overview with a state for each item (Fizzy #2188): the Brief,
 * the items of Goals, Feature Snapshot, Tech Stack and Project Types, the
 * refresh mode, the last refresh and any running or failed one, and the
 * undecided recommendations — their content for people who may edit the
 * project, the count and the flag badges for everyone else.
 *
 * Writes nothing: opening the Overview never refreshes and never syncs.
 *
 * AUTHORIZATION: the rollout gate first (off for the project's owning
 * organization → NOT_FOUND for every caller), then the project read gate
 * `projects.get` uses (`PROJECT_READ`; no tie to the project → NOT_FOUND).
 * `readOverview` checks both again, for transports without this middleware.
 * Browser sessions only: no API key reaches an oRPC procedure.
 */
export const getOverviewProcedure = tenantProtectedProcedure
	.use(requireOverviewRefreshEnabled())
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/overview",
		tags: ["Projects", "Overview"],
		summary: "Get the project Overview",
		description:
			"The project Overview with a state for each item, the refresh mode, refresh status and undecided recommendations. Recommendation content is returned only to people who may edit the project.",
	})
	.input(z.object({ projectId: z.string().min(1) }))
	.output(overviewViewSchema)
	.handler(async ({ input, context }) =>
		readOverview({ projectId: input.projectId, userId: context.user.id }),
	);
