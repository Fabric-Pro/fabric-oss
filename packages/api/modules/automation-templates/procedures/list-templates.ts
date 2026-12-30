import { automationTemplateScope } from "@repo/database/prisma/queries/lib/automation-template-scope";
/**
 * List Templates Procedure
 *
 * Lists templates for a user/organization with filtering.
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

export const listTemplatesProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.REPORT_TEMPLATE_READ, {
			requireOrganization: true,
		}),
	)
	.route({
		method: "GET",
		path: "/automation-templates",
		tags: ["Automation Templates"],
		summary: "List automation templates",
		description: "List automation templates with filtering options",
	})
	.input(
		z.object({
			organizationId: z.string().nullable().optional(),
			category: z.string().optional(),
			tags: z.array(z.string()).optional(),
			visibility: z.enum(["private", "shared"]).optional(),
			summary: z.boolean().optional(),
			includePublic: z.boolean().optional().default(true),
			limit: z.number().min(1).max(100).optional().default(20),
			offset: z.number().min(0).optional().default(0),
			search: z.string().optional(),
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
			input.visibility ?? (input.includePublic ? "visible" : "private"),
		);

		const where = {
			AND: [tenantFilter],
			...(input.category ? { category: input.category } : {}),
			...(input.tags?.length ? { tags: { hasSome: input.tags } } : {}),
			...(input.search
				? {
						OR: [
							{
								name: {
									contains: input.search,
									mode: "insensitive" as const,
								},
							},
							{
								description: {
									contains: input.search,
									mode: "insensitive" as const,
								},
							},
						],
					}
				: {}),
		};

		// Get templates with count
		const [templates, total, categoryRows] = await Promise.all([
			db.automationTemplate.findMany({
				where,
				take: input.limit,
				skip: input.offset,
				orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
				...(input.summary
					? {
							select: {
								id: true,
								name: true,
								description: true,
								category: true,
								tags: true,
								isPublic: true,
								useCount: true,
								lastUsedAt: true,
								createdAt: true,
								updatedAt: true,
								version: true,
								userId: true,
							},
						}
					: {}),
			}),
			db.automationTemplate.count({ where }),
			input.summary
				? db.automationTemplate.groupBy({
						by: ["category"],
						where: {
							...automationTemplateScope(organizationId, user.id),
							category: { not: null },
						},
						orderBy: { category: "asc" },
					})
				: [],
		]);

		return {
			templates: templates.map((template) => ({
				...template,
				canEdit: template.userId === user.id,
			})),
			categories: categoryRows.flatMap((row) =>
				row.category ? [row.category] : [],
			),
			total,
			limit: input.limit,
			offset: input.offset,
			hasMore: input.offset + templates.length < total,
		};
	});
