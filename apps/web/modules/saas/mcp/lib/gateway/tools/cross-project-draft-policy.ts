import { sessionMayReachProject } from "../project-binding";
import type { GatewaySession } from "../types";

export const crossProjectDraftListTool =
	"fabric_list_cross_project_draft_sources";
export const crossProjectDraftGenerateTool =
	"fabric_generate_cross_project_draft";

export function isCrossProjectDraftTool(name: string) {
	return (
		name === crossProjectDraftListTool ||
		name === crossProjectDraftGenerateTool
	);
}

export function crossProjectDraftScopeAllowed(
	name: string,
	session: Pick<GatewaySession, "credential" | "scopes">,
): boolean | undefined {
	if (!isCrossProjectDraftTool(name)) {
		return undefined;
	}
	if (session.credential === "service") {
		return false;
	}
	return (
		session.credential === "session" ||
		session.scopes.includes("*") ||
		(session.scopes.includes("projects:read") &&
			(name === crossProjectDraftListTool ||
				session.scopes.includes("workspaces:read")))
	);
}

export function crossProjectDraftToolVisible(
	name: string,
	session: GatewaySession,
) {
	const allowed = crossProjectDraftScopeAllowed(name, session);
	return allowed === undefined
		? true
		: allowed &&
				Boolean(session.organizationId) &&
				sessionMayReachProject(session, null);
}
