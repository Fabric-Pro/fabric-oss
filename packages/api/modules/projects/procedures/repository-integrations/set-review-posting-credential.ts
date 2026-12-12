/**
 * Choose the credential-manager credential that only POSTS the automatic
 * pull-request review on a connected repository, or clear the choice.
 *
 * Exists so the credential the repository is read with can stay read-only: on
 * Azure DevOps, a PAT with Code (Read) reads and a second PAT with Pull
 * Request Threads (Read & write) posts. While one is chosen, posting uses it
 * and nothing else; when it can no longer be used, posting fails rather than
 * falling back to the reading credential. Clearing the choice returns posting
 * to the reading credential.
 *
 * Resolved as the caller, so a credential the caller may not use is refused.
 * Not probed against the repository: a threads-only token cannot read it.
 * Available only while the credential manager is on for the organization.
 */

import { ORPCError } from "@orpc/client";
import { db, getProjectRepoIntegration } from "@repo/database";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { resolveCredentialActor } from "../../../credential-manager/lib/context";
import { resolveSavedCredentialAsCaller } from "./lib/saved-credential";

export const setRepoIntegrationReviewPostingCredentialProcedure =
	tenantProtectedProcedure
		.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
		.route({
			method: "PATCH",
			path: "/projects/:projectId/repository-integrations/:integrationId/review-posting-credential",
			tags: ["Projects", "Repository Integrations"],
			summary:
				"Choose the credential that posts automatic pull-request reviews",
		})
		.input(
			z.object({
				projectId: z.string().min(1),
				integrationId: z.string().min(1),
				/** A credential-manager credential, or null to post with the reading one. */
				credentialId: z.string().min(1).nullable(),
			}),
		)
		.output(
			z.object({
				integration: z.object({
					id: z.string(),
					reviewPostingCredentialId: z.string().nullable(),
				}),
			}),
		)
		.handler(async ({ input, context }) => {
			// The org comes from the project the caller is authorized on,
			// never from caller input.
			const project = await db.project.findUnique({
				where: { id: input.projectId },
				select: { organizationId: true },
			});
			const organizationId = project?.organizationId ?? null;
			if (!organizationId) {
				throw new ORPCError("NOT_FOUND", {
					message: "Project not found",
				});
			}
			// Refuses while the credential manager is off.
			const actor = await resolveCredentialActor(
				organizationId,
				context.user.id,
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
				integration.provider !== "GITHUB" &&
				integration.provider !== "GITLAB" &&
				integration.provider !== "AZURE_DEVOPS"
			) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Only GitHub, GitLab and Azure DevOps repositories post pull-request reviews.",
				});
			}

			if (input.credentialId) {
				await resolveSavedCredentialAsCaller({
					credentialId: input.credentialId,
					actor,
					provider: integration.provider,
				});
			}

			const updated = await db.projectRepositoryIntegration.update({
				where: { id: integration.id },
				data: { reviewPostingCredentialId: input.credentialId },
				select: { id: true, reviewPostingCredentialId: true },
			});

			recordAuditFromRequest(context, {
				action: "org.integration.credential_rebound",
				category: "org",
				organizationId,
				projectId: input.projectId,
				resource: {
					type: "repository_integration",
					id: integration.id,
					name: `${integration.repositoryOwner}/${integration.repositoryName}`,
				},
				metadata: {
					provider: integration.provider,
					purpose: "review-posting",
					source: input.credentialId ? "saved" : "reading",
				},
			});

			return { integration: updated };
		});
