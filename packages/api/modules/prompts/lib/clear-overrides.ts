import { ORPCError } from "@orpc/client";
import { clearAllPromptOverrides } from "@repo/database";
import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";
import { z } from "zod";
import {
	type AuditRequestContext,
	recordAuditFromRequest,
} from "../../../lib/audit";
import { DELETED_ORGANIZATION_ERROR_CODE } from "../../../lib/deleted-organization";
import { verifyOrganizationMembership } from "../../organizations/lib/membership";

export const promptOverrideConfirmationSchema = z.strictObject({
	confirmOrganization: z.boolean(),
});

export async function clearPromptOverridesCommand(
	{ organizationId, userId }: { organizationId: string; userId: string },
	{ confirmOrganization }: z.infer<typeof promptOverrideConfirmationSchema>,
	auditContext: AuditRequestContext,
	actorType: "user" | "api_key",
) {
	const membership = await verifyOrganizationMembership(
		organizationId,
		userId,
	);
	if (!membership) {
		throw new ORPCError("FORBIDDEN", {
			message: "You are not a member of this organization",
		});
	}
	if (membership.organization.deletedAt) {
		throw new ORPCError("FORBIDDEN", {
			message: "This organization has been deleted",
			data: { errorCode: DELETED_ORGANIZATION_ERROR_CODE },
		});
	}
	const isOrgAdmin =
		membership.role === "admin" || membership.role === "owner";
	if (
		isOrgAdmin &&
		!hasPermission(
			resolveOrgPermissions(membership.role),
			Permissions.PROMPT_UPDATE,
		)
	) {
		throw new ORPCError("FORBIDDEN", {
			message: "You do not have permission to update prompt defaults",
		});
	}

	if (confirmOrganization !== isOrgAdmin) {
		throw new ORPCError("CONFLICT", {
			message:
				"Your override clear scope changed. Refresh and try again.",
		});
	}

	const result = await clearAllPromptOverrides({
		userId,
		organizationId: isOrgAdmin ? organizationId : undefined,
	});
	recordAuditFromRequest(auditContext, {
		action: "activity.prompts.bindings.clearAll",
		category: "activity",
		actor: { type: actorType, userId },
		organizationId,
		resource: { type: "organization", id: organizationId },
		metadata: {
			procedure: "prompts.bindings.clearAll",
			confirmOrganization,
			organizationCleared: result.organizationCleared,
		},
	});
	return result;
}
