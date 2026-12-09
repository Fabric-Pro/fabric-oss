import { ORPCError } from "@orpc/client";
import { os } from "@orpc/server";
import { isFeatureEnabled, resolveProjectTenant } from "@repo/database";
import { PROJECT_NOT_FOUND_MESSAGE } from "../../../../orpc/middleware/project-visibility";

/**
 * Rollout gate for the Project Overview refresh (Fizzy #2188). Off unless the
 * PROJECT_OVERVIEW_REFRESH flag resolves true for the organization that OWNS
 * the project: org override > global override > environment > registry
 * default (off).
 *
 * The organization is always read from the Project row, never from the
 * caller's session or input: a guest working from another organization gets
 * the gate of the organization that owns the project, whatever their own
 * organization has set.
 *
 * Fail closed: a project with no organization (a legacy personal project)
 * has no Overview refresh, and the flag is not even read for it (ADR-018).
 * With the gate off every caller hears NOT_FOUND, in the same words a project
 * id that names nothing gets, so the gate tells an outsider nothing about
 * which projects sit in an enabled organization.
 */

/** The NOT_FOUND an unknown, unreachable or gated-off project answers. */
export function overviewProjectNotFound(): ORPCError<"NOT_FOUND", unknown> {
	return new ORPCError("NOT_FOUND", { message: PROJECT_NOT_FOUND_MESSAGE });
}

/**
 * Whether the Overview refresh is on for an organization the caller has
 * resolved from a project row. False for a null organization.
 */
export async function isOverviewRefreshEnabledForOrganization(
	organizationId: string | null | undefined,
): Promise<boolean> {
	if (!organizationId) {
		return false;
	}
	return isFeatureEnabled("PROJECT_OVERVIEW_REFRESH", organizationId);
}

/**
 * The gate for a project: resolves the owning organization from the Project
 * row, checks the flag for it and returns it. NOT_FOUND when the project does
 * not exist, has no organization, or the flag is off for its organization.
 */
export async function assertOverviewRefreshEnabled(
	projectId: string,
): Promise<string> {
	const tenant = await resolveProjectTenant(projectId);
	const organizationId = tenant?.organizationId;
	if (
		!organizationId ||
		!(await isOverviewRefreshEnabledForOrganization(organizationId))
	) {
		throw overviewProjectNotFound();
	}
	return organizationId;
}

/**
 * {@link assertOverviewRefreshEnabled} as middleware, placed BEFORE
 * `requireProjectPermission`: with the gate off every caller gets NOT_FOUND,
 * where the permission middleware would first answer a viewer's write with
 * FORBIDDEN. A missing `projectId` passes through to the permission
 * middleware, which refuses it as BAD_REQUEST.
 */
export function requireOverviewRefreshEnabled() {
	return os.middleware(async ({ next }, input: unknown) => {
		const projectId = (input as Record<string, unknown> | undefined)
			?.projectId;
		if (typeof projectId === "string" && projectId) {
			await assertOverviewRefreshEnabled(projectId);
		}
		return next();
	});
}
