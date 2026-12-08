import { ORPCError } from "@orpc/client";
import { db, isFeatureEnabled } from "@repo/database";
import { hasPermission } from "@repo/permissions";
import { z } from "zod";
import { resolveEffectiveProjectPermissions } from "../../../lib/effective-project-permissions";
import {
	getOrganizationIdFromContext,
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";

/**
 * Whether the project is built on the Fabric UI kit (Fizzy #2611): its
 * prototypes then use the kit's own theme instead of a design document's.
 * A settings decision for every member's prototypes, so only the owner or a
 * PROJECT_SETTINGS_EDIT holder may change it, as with the project's tab
 * visibility.
 */
export const setFabricUiKitProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_UPDATE))
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/prototypes/fabric-ui-kit",
		tags: ["Prototypes"],
		summary: "Set whether prototypes of this project use the Fabric UI kit",
	})
	.input(z.object({ projectId: z.string(), usesFabricUiKit: z.boolean() }))
	.output(z.object({ usesFabricUiKit: z.boolean() }))
	.handler(async ({ input, context }) => {
		const organizationId = getOrganizationIdFromContext(
			context.tenantContext,
		);
		const project = organizationId
			? await db.project.findUnique({
					where: { id: input.projectId },
					select: { organizationId: true },
				})
			: null;
		if (!organizationId || project?.organizationId !== organizationId) {
			throw new ORPCError("NOT_FOUND", { message: "Project not found" });
		}
		if (!(await isFeatureEnabled("PROTOTYPE_SANDBOX", organizationId))) {
			throw new ORPCError("FORBIDDEN", {
				message: "Prototypes are not enabled for this organization.",
			});
		}

		const access = await resolveEffectiveProjectPermissions(
			input.projectId,
			context.user.id,
		);
		const canEdit =
			access?.source === "owner" ||
			(access != null &&
				hasPermission(
					access.permissions,
					Permissions.PROJECT_SETTINGS_EDIT,
				));
		if (!canEdit) {
			throw new ORPCError("FORBIDDEN", {
				message:
					"Only project admins or owners can change the prototype style setting.",
			});
		}

		return await db.project.update({
			where: { id: input.projectId },
			data: { usesFabricUiKit: input.usesFabricUiKit },
			select: { usesFabricUiKit: true },
		});
	});
