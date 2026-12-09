import { OVERVIEW_REFRESH_MODES } from "@repo/utils/project-overview";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { changeOverviewRefreshMode } from "../../lib/overview/commands";
import { requireOverviewRefreshEnabled } from "../../lib/overview/feature";
import { overviewRefreshModeOutputSchema } from "../../lib/overview/view-schema";

/**
 * Set the project's default Overview refresh mode (Fizzy #2188): Determine
 * from Context, Recommend To Be, or Do Both. Changing it never starts a
 * refresh.
 *
 * AUTHORIZATION: the rollout gate first (off → NOT_FOUND for every caller),
 * then `PROJECT_UPDATE` at the gate (no tie → NOT_FOUND, a Viewer →
 * FORBIDDEN), then the admin-only setting rule in the command
 * (`holdsProjectAdminSettings`: owner or `PROJECT_SETTINGS_EDIT`), so an
 * Editor is FORBIDDEN too. Browser sessions only. A trashed or draft project
 * is refused with CONFLICT. Audited as `project.overview.refresh_mode_changed`.
 */
export const setOverviewRefreshModeProcedure = tenantProtectedProcedure
	.use(requireOverviewRefreshEnabled())
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "PUT",
		path: "/projects/{projectId}/overview/refresh-mode",
		tags: ["Projects", "Overview"],
		summary: "Set the Overview refresh mode",
		description:
			"Set the default mode a Refresh now uses. Project admins only. Never starts a refresh.",
	})
	.input(
		z.object({
			projectId: z.string().min(1),
			mode: z.enum(OVERVIEW_REFRESH_MODES),
		}),
	)
	.output(overviewRefreshModeOutputSchema)
	.handler(async ({ input, context }) =>
		changeOverviewRefreshMode(
			{
				projectId: input.projectId,
				userId: context.user.id,
				request: context,
			},
			input.mode,
		),
	);
