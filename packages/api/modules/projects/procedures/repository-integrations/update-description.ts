/**
 * Update Repository Integration Description
 *
 * Updates the short plain-text description of a project-level repository
 * integration. PROJECT_ADMIN+ (via PROJECT_SETTINGS_EDIT).
 */

import { ORPCError } from "@orpc/client";
import {
	db,
	getProjectRepoIntegration,
	logRepoIntegrationActivity,
} from "@repo/database";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import {
	Permissions,
	requireInputOrgPermission,
	requireProjectPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import {
	normalizeRepositoryDescription,
	repositoryDescriptionSchema,
} from "../../lib/repository-description";

export const updateRepoIntegrationDescriptionProcedure =
	tenantProtectedProcedure
		.use(requireInputOrgPermission(Permissions.PROJECT_SETTINGS_EDIT))
		.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
		.route({
			method: "PATCH",
			path: "/projects/:projectId/repository-integrations/:integrationId/description",
			tags: ["Projects", "Repository Integrations"],
			summary: "Update the description of a repository integration",
		})
		.input(
			z.object({
				projectId: z.string().min(1),
				integrationId: z.string().min(1),
				organizationId: z.string().nullable().optional(),
				description: repositoryDescriptionSchema.nullable(),
				expectedPreviousDescription: z.string().nullable().optional(),
			}),
		)
		.output(
			z.object({
				integration: z.object({
					id: z.string(),
					description: z.string().nullable(),
				}),
			}),
		)
		.handler(async ({ input, context }) => {
			const user = context.user;
			const organizationId = resolveOrganizationId(
				input.organizationId,
				context.session,
			);

			const integration = await getProjectRepoIntegration(
				input.integrationId,
				input.projectId,
			);

			if (!integration) {
				throw new ORPCError("NOT_FOUND", {
					message: "Repository integration not found",
				});
			}

			if (
				input.expectedPreviousDescription !== undefined &&
				integration.description !== input.expectedPreviousDescription
			) {
				throw new ORPCError("CONFLICT", {
					message:
						"The repository description was modified by another user. Please refresh and try again.",
				});
			}

			const newDescription = normalizeRepositoryDescription(
				input.description,
			);

			const updated = await db.projectRepositoryIntegration.update({
				where: { id: input.integrationId },
				data: { description: newDescription },
				select: { id: true, description: true },
			});

			await logRepoIntegrationActivity({
				projectId: input.projectId,
				userId: user.id,
				userName: user.name || "Unknown",
				organizationId,
				activityType: "repo_integration_configured",
				integrationId: integration.id,
				repositoryName: `${integration.repositoryOwner}/${integration.repositoryName}`,
				metadata: {
					action: "update_description",
					previousDescription: integration.description,
					newDescription,
				},
			});

			recordAuditFromRequest(context, {
				action: "org.integration.updated",
				category: "org",
				organizationId,
				projectId: input.projectId,
				resource: {
					type: "repository_integration",
					id: integration.id,
					name: `${integration.repositoryOwner}/${integration.repositoryName}`,
				},
				metadata: {
					previousDescription: integration.description,
					newDescription,
				},
			});

			return { integration: updated };
		});
