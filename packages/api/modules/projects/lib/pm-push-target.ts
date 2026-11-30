import {
	getProjectPMServerKey,
	isGitLabOfficialKey,
} from "@repo/integrations/gitlab";

/**
 * Whether a new story or bug in this project can be pushed to its PM tool:
 * a container is selected, and it is reached through a pinned MCP config or,
 * for GitLab, through the REST routine that uses the project's stored
 * credentials. The server id is a catalog row id or a `key:` sentinel. This
 * is the test `enqueuePmSync` applies before it starts a push, so a caller
 * that gates on it never offers a push that cannot start.
 */
export async function canPushNewItemToPm(project: {
	projectManagementContainerId: string | null;
	projectManagementMcpConfigId: string | null;
	projectManagementMcpServerId: string | null;
}): Promise<boolean> {
	if (!project.projectManagementContainerId) {
		return false;
	}
	if (project.projectManagementMcpConfigId) {
		return true;
	}
	return isGitLabOfficialKey(
		await getProjectPMServerKey(project.projectManagementMcpServerId),
	);
}
