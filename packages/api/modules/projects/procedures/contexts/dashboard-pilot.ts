import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	dashboardPilotDraftInputSchema,
	dashboardPilotInputSchema,
	generateDashboardPilotDraft,
	getDashboardPilotStatus,
} from "../../lib/dashboard-pilot";
import { resolveProjectOrganizationId } from "../../lib/project-organization";

/** AUTHORIZATION: Effective context permission plus exact project, tenant and actor binding. */
export const dashboardStatusProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.CONTEXT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/contexts/dashboard",
		tags: ["Projects", "Contexts"],
		summary: "Read the private dashboard pilot connection state",
	})
	.input(dashboardPilotInputSchema)
	.handler(async ({ input, context }) => {
		context.resHeaders?.set("Cache-Control", "private, no-store");
		const { projectId } = input;
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			projectId,
		);
		return getDashboardPilotStatus(
			{ projectId, organizationId },
			context.user.id,
		);
	});

/** AUTHORIZATION: Effective context permission and current caller-owned provider grant. */
export const dashboardDraftProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.CONTEXT_READ))
	.route({
		method: "POST",
		path: "/projects/{projectId}/contexts/dashboard/draft",
		tags: ["Projects", "Contexts"],
		summary:
			"Preview a private summary, report or proposed requirements from current dashboard metrics",
	})
	.input(dashboardPilotDraftInputSchema)
	.handler(async ({ input, context }) => {
		context.resHeaders?.set("Cache-Control", "private, no-store");
		const { projectId, kind } = input;
		const organizationId = await resolveProjectOrganizationId(
			input.organizationId,
			projectId,
		);
		return generateDashboardPilotDraft(
			{ projectId, organizationId },
			context.user.id,
			"interactive",
			kind,
		);
	});
