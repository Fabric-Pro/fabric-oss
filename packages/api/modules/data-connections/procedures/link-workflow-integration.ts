/**
 * Link Data Connection from Workflow Integration
 *
 * Reuse the caller's existing OAuth sign-in for search and sync. Providers
 * that support a binding use the live sign-in. GitLab continues to use each
 * sync starter's own sign-in. The remaining providers keep their legacy copy.
 */

import { ORPCError } from "@orpc/client";
import {
	createDataConnection,
	type DataConnectionProvider,
	db,
	getDataConnectionByProvider,
	type Prisma,
	updateDataConnection,
	type WorkflowIntegrationProvider,
} from "@repo/database";
import {
	dataConnectionProviderAccountId,
	dataConnectionSignInProvider,
} from "@repo/integrations/data-connection-sign-in";
import { findUsableGitLabConnection } from "@repo/integrations/gitlab";
import { decryptApiKey } from "@repo/utils";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { authorizeGitLabTenant } from "../../integrations/lib/gitlab-request-tenant";
import { verifyOrganizationMembership } from "../../organizations/lib/membership";
import { saveBoundDataConnection } from "../lib/bound-sign-in";
import { buildDefaultDataConnectionConfig } from "../lib/default-config";
import { GITLAB_DATA_CONNECTION_CLEARED_TOKENS } from "../lib/gitlab-data-connection";
import { getLinkableProviderInfo } from "../lib/linkable-workflow-providers";
import { toClientConnection } from "../lib/serialize-connection";
import { validateWorkspaceTargets } from "../lib/workspace-targets";

export const linkFromWorkflowIntegrationProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.ORG_DATA_CONNECTIONS_MANAGE, {
			requireOrganization: true,
		}),
	)
	.route({
		method: "POST",
		path: "/data-connections/link-workflow",
		tags: ["DataConnections"],
		summary: "Link data connection from workflow integration",
		description:
			"Create or update a search data connection by reusing an existing workflow actions OAuth token. Eliminates the need for a second OAuth flow.",
	})
	.input(
		z.object({
			provider: z.string(),
			name: z.string().min(1).max(100),
			organizationId: z.string().nullable().optional(),
			config: z.record(z.string(), z.unknown()).optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		const providerInfo = getLinkableProviderInfo(input.provider);
		if (!providerInfo) {
			throw new ORPCError("BAD_REQUEST", {
				message: `Provider ${input.provider} does not support credential reuse from workflow integrations`,
			});
		}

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

		await validateWorkspaceTargets(input.config, organizationId, user.id);

		const orgIdForQuery = organizationId ?? null;

		if (providerInfo.dataConnectionProvider === "GITLAB") {
			// The person's GitLab connection is read (and can be classified) in
			// this tenant, and the Data Connection is written there: resolve
			// and authorize the target first — ORG_DATA_CONNECTIONS_MANAGE in
			// the organization the request resolves to, not only the
			// session's, and no organization refused (ADR-018).
			const tenant = await authorizeGitLabTenant(
				Permissions.ORG_DATA_CONNECTIONS_MANAGE,
				input.organizationId,
				context,
			);
			return linkGitLabDataConnection({
				userId: tenant.userId,
				organizationId: tenant.organizationId,
				name: input.name,
				config: input.config,
			});
		}

		const dataConnectionProvider =
			providerInfo.dataConnectionProvider as DataConnectionProvider;
		const boundProvider = dataConnectionSignInProvider(
			dataConnectionProvider,
		);

		// Look up the caller's account-level sign-in.
		const workflowIntegration = await db.workflowIntegration.findFirst({
			where: {
				userId: user.id,
				provider:
					boundProvider ??
					(providerInfo.workflowProvider as WorkflowIntegrationProvider),
				...(boundProvider && { workflowId: null }),
				isActive: true,
				NOT: { name: `${providerInfo.workflowProvider}_OAUTH_APP` },
				...(orgIdForQuery !== null
					? { organizationId: orgIdForQuery }
					: { organizationId: null }),
			},
			...(boundProvider && { orderBy: { createdAt: "desc" } }),
		});

		if (
			!workflowIntegration ||
			(!boundProvider && !workflowIntegration.credentials)
		) {
			throw new ORPCError("NOT_FOUND", {
				message: `No active ${input.provider} workflow integration found. Connect ${input.provider} for actions first.`,
			});
		}

		// Dedicated GitHub OAuth and generic OAuth store the login under different keys.
		const settings = workflowIntegration.settings as Record<
			string,
			unknown
		> | null;
		const login = [settings?.login, settings?.githubLogin].find(
			(value): value is string =>
				typeof value === "string" && value.trim().length > 0,
		);
		const connectionName =
			input.name ||
			(login
				? `${input.provider}: ${login}`
				: `${input.provider} connection`);

		// Create or update the DataConnection
		const existing = await getDataConnectionByProvider({
			provider: dataConnectionProvider,
			userId: user.id,
			organizationId,
		});

		if (boundProvider) {
			if (!organizationId) {
				throw new ORPCError("BAD_REQUEST", {
					message: "An organization is required",
				});
			}
			if (
				!existing &&
				dataConnectionProvider === "GITHUB" &&
				input.config === undefined &&
				!login
			) {
				throw new ORPCError("BAD_REQUEST", {
					message:
						"Reconnect GitHub Actions to identify the repository owner before linking this connection.",
				});
			}
			const created = await saveBoundDataConnection({
				audit: context,
				existing,
				provider: dataConnectionProvider,
				organizationId,
				userId: user.id,
				signInId: workflowIntegration.id,
				credentials: workflowIntegration.credentials,
				accountId: dataConnectionProviderAccountId(
					boundProvider,
					settings,
				),
				name: connectionName,
				config: input.config as Prisma.InputJsonValue | undefined,
				defaultConfig: buildDefaultDataConnectionConfig({
					provider: dataConnectionProvider,
					login,
				}) as Prisma.InputJsonValue,
			});
			const connection =
				created ??
				(await getDataConnectionByProvider({
					provider: dataConnectionProvider,
					userId: user.id,
					organizationId,
				}));
			return { connection: toClientConnection(connection) };
		}

		// Decrypt and extract the access token
		let accessToken: string;
		try {
			const credentialsJson = decryptApiKey(
				workflowIntegration.credentials,
			);
			const credentials = JSON.parse(credentialsJson) as {
				access_token?: string;
			};
			if (!credentials.access_token) {
				throw new Error("No access_token in credentials");
			}
			accessToken = credentials.access_token;
		} catch {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Failed to read credentials from workflow integration",
			});
		}

		if (existing) {
			await updateDataConnection({
				id: existing.id,
				userId: user.id,
				organizationId,
				data: {
					name: connectionName,
					status: "CONNECTED",
					accessToken,
					...(input.config !== undefined && {
						config: input.config as Prisma.InputJsonValue,
					}),
				},
			});

			// Re-fetch the updated connection
			const updated = await getDataConnectionByProvider({
				provider: dataConnectionProvider,
				userId: user.id,
				organizationId,
			});

			return { connection: toClientConnection(updated) };
		}

		const config =
			input.config ??
			buildDefaultDataConnectionConfig({
				provider: dataConnectionProvider,
				login,
			});
		const connection = await createDataConnection({
			userId: user.id,
			organizationId,
			provider: dataConnectionProvider,
			name: connectionName,
			createdBy: user.id,
			accessToken,
			config: config as Prisma.InputJsonValue,
			status: "CONNECTED",
		});

		return { connection: toClientConnection(connection) };
	});

/**
 * Link the GitLab Data Connection without copying a token. The caller must
 * have a usable personal GitLab connection in this tenant (the connection
 * service's exclusive `(userId, organizationId)` lookup). An existing row keeps
 * its stored `config` unless the caller sends one, and any legacy token copy
 * on it is cleared.
 */
async function linkGitLabDataConnection(input: {
	userId: string;
	organizationId: string | null;
	name: string;
	config: Record<string, unknown> | undefined;
}) {
	const usable = await findUsableGitLabConnection({
		userId: input.userId,
		organizationId: input.organizationId,
	});
	if (!usable) {
		throw new ORPCError("NOT_FOUND", {
			message:
				"No active GitLab connection found. Connect GitLab for actions first.",
		});
	}

	const existing = await getDataConnectionByProvider({
		provider: "GITLAB",
		userId: input.userId,
		organizationId: input.organizationId,
	});

	if (existing) {
		await updateDataConnection({
			id: existing.id,
			userId: input.userId,
			organizationId: input.organizationId,
			data: {
				name: input.name,
				status: "CONNECTED",
				...GITLAB_DATA_CONNECTION_CLEARED_TOKENS,
				...(input.config !== undefined && {
					config: input.config as Prisma.InputJsonValue,
				}),
			},
		});
		const updated = await getDataConnectionByProvider({
			provider: "GITLAB",
			userId: input.userId,
			organizationId: input.organizationId,
		});
		return { connection: toClientConnection(updated) };
	}

	const connection = await createDataConnection({
		userId: input.userId,
		organizationId: input.organizationId,
		provider: "GITLAB",
		name: input.name,
		createdBy: input.userId,
		config: (input.config ??
			buildDefaultDataConnectionConfig({
				provider: "GITLAB",
			})) as Prisma.InputJsonValue,
		status: "CONNECTED",
	});
	return { connection: toClientConnection(connection) };
}
