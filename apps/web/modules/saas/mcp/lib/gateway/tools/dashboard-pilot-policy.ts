import { sessionMayReachProject } from "../project-binding";
import type { GatewaySession } from "../types";

export const dashboardStatusTool = "fabric_get_project_dashboard_status";
export const dashboardDraftTool = "fabric_draft_project_dashboard_summary";
export const dashboardPreviewTool = "fabric_draft_project_dashboard";

export function dashboardPilotSessionAllowed(
	session: GatewaySession,
	projectId = session.projectId ?? undefined,
): boolean {
	if (
		!session.organizationId ||
		(projectId && !sessionMayReachProject(session, projectId))
	) {
		return false;
	}
	if (session.credential === "session") {
		return true;
	}
	return (
		session.credential === "oauth" &&
		typeof projectId === "string" &&
		session.projectId === projectId &&
		session.scopes.includes("dashboard:read")
	);
}

export function dashboardPilotToolVisible(
	name: string,
	session: GatewaySession,
): boolean {
	return (
		(name !== dashboardStatusTool &&
			name !== dashboardDraftTool &&
			name !== dashboardPreviewTool) ||
		dashboardPilotSessionAllowed(session)
	);
}
