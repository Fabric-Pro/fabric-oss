import { automationTemplateScope } from "@repo/database/prisma/queries/lib/automation-template-scope";
/**
 * Get Template Procedure
 *
 * Retrieves a template by ID with ownership verification.
 */

import { ORPCError } from "@orpc/client";
import { db } from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { verifyOrganizationMembership } from "../../organizations/lib/membership";

export const getTemplateProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.REPORT_TEMPLATE_READ, {
			requireOrganization: true,
		}),
	)
	.route({
		method: "GET",
		path: "/automation-templates/{id}",
		tags: ["Automation Templates"],
		summary: "Get automation template",
		description: "Get an automation template by ID",
	})
	.input(
		z.object({
			id: z.string(),
			organizationId: z.string().nullable().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		// Verify organization membership if in org context
		if (organizationId) {
			const membership = await verifyOrganizationMembership(
				organizationId,
				user.id,
			);

			if (!membership) {
				throw new ORPCError("FORBIDDEN", {
					message: "You are not a member of this organization",
				});
			}
		}

		const tenantFilter = automationTemplateScope(
			organizationId,
			user.id,
			"visible",
		);

		const template = await db.automationTemplate.findFirst({
			where: {
				id: input.id,
				...tenantFilter,
			},
		});

		if (!template) {
			throw new ORPCError("NOT_FOUND", {
				message: "Template not found",
			});
		}

		return { template, canEdit: template.userId === user.id };
	});
