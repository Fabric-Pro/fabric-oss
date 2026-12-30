import { ORPCError } from "@orpc/server";
import { getAgentTemplate } from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";

const getInputSchema = z.object({
	slugOrId: z.string(),
	organizationId: z.string().optional(),
});

export const getTemplateProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.AGENT_TEMPLATE_READ, {
			requireOrganization: true,
		}),
	)
	.input(getInputSchema)
	.handler(async ({ input, context }) => {
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);
		const template = await getAgentTemplate(input.slugOrId, {
			userId: context.user.id,
			organizationId,
		});

		if (!template) {
			throw new ORPCError("NOT_FOUND", {
				message: "Template not found",
			});
		}

		return { template };
	});
