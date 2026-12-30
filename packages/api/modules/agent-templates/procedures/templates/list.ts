import { listAgentTemplates } from "@repo/database";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";

const AgentTemplateCategorySchema = z.enum([
	"DATA",
	"DESIGN",
	"ENGINEERING",
	"FINANCE",
	"HIRING",
	"KNOWLEDGE",
	"LEGAL",
	"MARKETING",
	"OPERATIONS",
	"PRODUCT",
	"PRODUCT_MANAGEMENT",
	"PRODUCTIVITY",
	"SALES",
	"SUPPORT",
	"GENERAL",
]);

const listInputSchema = z.object({
	organizationId: z.string().nullable().optional(),
	summary: z.boolean().optional(),
	scope: z.enum(["SYSTEM", "ORGANIZATION", "USER"]).optional(),
	category: AgentTemplateCategorySchema.optional(),
	tags: z.array(z.string()).optional(),
	search: z.string().optional(),
	isPublished: z.boolean().optional(),
	isFeatured: z.boolean().optional(),
	limit: z.number().min(1).max(100).default(50),
	offset: z.number().min(0).default(0),
	sortBy: z
		.enum(["name", "createdAt", "updatedAt", "useCount", "lastUsedAt"])
		.default("updatedAt"),
	sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export const listTemplatesProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.AGENT_TEMPLATE_READ, {
			requireOrganization: true,
		}),
	)
	.input(listInputSchema)
	.handler(async ({ input, context }) => {
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		const { templates, total } = await listAgentTemplates({
			userId: context.user.id,
			organizationId,
			scope: input.scope,
			category: input.category,
			tags: input.tags,
			search: input.search,
			isPublished: input.isPublished,
			isFeatured: input.isFeatured,
			limit: input.limit,
			offset: input.offset,
			sortBy: input.sortBy,
			sortOrder: input.sortOrder,
		});

		return {
			templates: input.summary
				? templates.map(
						({
							id,
							slug,
							name,
							displayName,
							description,
							category,
							isFeatured,
							scope,
							tags,
							useCount,
						}) => ({
							id,
							slug,
							name,
							displayName,
							description,
							category,
							isFeatured,
							scope,
							tags,
							useCount,
						}),
					)
				: templates,
			total,
			hasMore: input.offset + templates.length < total,
		};
	});
