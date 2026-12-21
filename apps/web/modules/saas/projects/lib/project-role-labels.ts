import type { ProjectRole } from "@repo/permissions";

/**
 * The one place a project role gets its visible name. The members page and the
 * organization member picker both read it, so the two cannot drift apart. The
 * names follow the organization level's vocabulary: Owner, Admin.
 */
export const PROJECT_ROLE_LABELS: Record<ProjectRole, string> = {
	OWNER: "Owner",
	PROJECT_ADMIN: "Admin",
	EDITOR: "Editor",
	COMMENTER: "Commenter",
	VIEWER: "Viewer",
};

/** The visible name of a role value, or the value itself if it is unknown. */
export function projectRoleLabel(role: string): string {
	return PROJECT_ROLE_LABELS[role as ProjectRole] ?? role;
}
