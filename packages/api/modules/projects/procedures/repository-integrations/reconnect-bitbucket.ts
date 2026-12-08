/**
 * Reconnects a Bitbucket repository with a connection the caller can use,
 * after it reads the repository. Tag, description and branch stay the same.
 */

import { ORPCError } from "@orpc/client";
import { validateBitbucketToken } from "@repo/connectors";
import {
	db,
	getProjectRepoIntegration,
	logRepoIntegrationActivity,
} from "@repo/database";
import { resolveBitbucketRepoCredential } from "@repo/integrations/bitbucket-credential";
import { z } from "zod";
import { recordAuditFromRequest } from "../../../../lib/audit";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";

export const reconnectBitbucketProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "PATCH",
		path: "/projects/:projectId/repository-integrations/:integrationId/bitbucket-connection",
		tags: ["Projects", "Repository Integrations"],
		summary:
			"Reconnect a Bitbucket repository with the caller's Bitbucket connection",
	})
	.input(
		z.object({
			projectId: z.string().min(1),
			integrationId: z.string().min(1),
		}),
	)
	.output(
		z.object({
			integration: z.object({ id: z.string(), status: z.string() }),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;

		// The org comes from the project the caller is authorized on, never
		// from caller input.
		const project = await db.project.findUnique({
			where: { id: input.projectId },
			select: { organizationId: true },
		});
		const organizationId = project?.organizationId ?? null;
		if (!organizationId) {
			throw new ORPCError("NOT_FOUND", { message: "Project not found" });
		}

		const integration = await getProjectRepoIntegration(
			input.integrationId,
			input.projectId,
		);
		if (!integration) {
			throw new ORPCError("NOT_FOUND", {
				message: "Repository integration not found",
			});
		}
		if (integration.provider !== "BITBUCKET") {
			throw new ORPCError("BAD_REQUEST", {
				message: "Only Bitbucket repositories can use this reconnect.",
			});
		}

		const creds = await resolveBitbucketRepoCredential({
			configuredByUserId: user.id,
			organizationId,
		});
		if (!creds) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Connect Bitbucket in Connections first, then reconnect this repository.",
			});
		}

		let status: number | undefined;
		try {
			const validation = await validateBitbucketToken({
				email: creds.email,
				token: creds.token,
				workspace: integration.repositoryOwner,
				repo: integration.repositoryName,
			});
			status = validation.ok ? undefined : validation.status;
		} catch {
			throw new ORPCError("BAD_REQUEST", {
				message:
					"Bitbucket could not be reached. Try again in a moment.",
			});
		}
		if (status !== undefined) {
			throw new ORPCError("BAD_REQUEST", {
				message:
					status === 401
						? "Your Bitbucket connection was rejected. Update it in Connections, then try again."
						: status === 403 || status === 404
							? "Your Bitbucket connection can't read this repository."
							: `Bitbucket returned status ${status}.`,
			});
		}

		// Matched again by project and status, so a repository disconnected
		// meanwhile is not brought back.
		const result = await db.projectRepositoryIntegration.updateMany({
			where: {
				id: integration.id,
				projectId: input.projectId,
				status: { not: "DISCONNECTED" },
			},
			data: {
				configuredByUserId: user.id,
				credentialId: null,
				status: "ACTIVE",
				lastError: null,
				probeFailCount: 0,
			},
		});
		if (result.count === 0) {
			throw new ORPCError("NOT_FOUND", {
				message: "Repository integration not found",
			});
		}

		const repositoryName = `${integration.repositoryOwner}/${integration.repositoryName}`;
		await logRepoIntegrationActivity({
			projectId: input.projectId,
			userId: user.id,
			userName: user.name || "Unknown",
			organizationId,
			activityType: "repo_integration_credential_chosen",
			integrationId: integration.id,
			repositoryName,
			metadata: { provider: "BITBUCKET", source: "connection" },
		});

		recordAuditFromRequest(context, {
			action: "org.integration.credential_rebound",
			category: "org",
			organizationId,
			projectId: input.projectId,
			resource: {
				type: "repository_integration",
				id: integration.id,
				name: repositoryName,
			},
			// IDs only, so a takeover can be traced.
			metadata: {
				provider: "BITBUCKET",
				source: "connection",
				previousConfiguredByUserId:
					integration.configuredByUserId ?? null,
				hadSavedBinding: Boolean(integration.credentialId),
			},
		});

		return { integration: { id: integration.id, status: "ACTIVE" } };
	});
