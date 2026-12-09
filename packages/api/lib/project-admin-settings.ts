import { hasPermission, Permissions } from "@repo/permissions";
import {
	type EffectiveProjectAccess,
	resolveEffectiveProjectPermissions,
} from "./effective-project-permissions";

/**
 * Owner or PROJECT_SETTINGS_EDIT: needed for admin-only project settings such
 * as the Initiatives switch. As at the permission gate, an organization role
 * grants nothing on a project the caller cannot open.
 */
export async function canEditProjectAdminSettings(
	projectId: string,
	userId: string,
): Promise<boolean> {
	return holdsProjectAdminSettings(
		await resolveEffectiveProjectPermissions(projectId, userId),
	);
}

/**
 * The rule of {@link canEditProjectAdminSettings}, for a caller whose access
 * is already resolved.
 */
export function holdsProjectAdminSettings(
	access: EffectiveProjectAccess | null,
): boolean {
	if (!access || access.isVisible === false) {
		return false;
	}
	return (
		access.source === "owner" ||
		hasPermission(access.permissions, Permissions.PROJECT_SETTINGS_EDIT)
	);
}
