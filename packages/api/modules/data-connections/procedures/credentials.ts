import { ORPCError } from "@orpc/client";
import {
	createDataConnectionCredential,
	type DataConnectionProvider,
	DataConnectionProviderSchema,
	getDataConnectionById,
	getDataConnectionCredentialById,
	getDataConnectionCredentials,
	updateDataConnection,
} from "@repo/database";
import { encryptApiKey } from "@repo/utils";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { verifyOrganizationMembership } from "../../organizations/lib/membership";
import { assertNoBoundCredentialInput } from "../lib/bound-sign-in";
import {
	assertNoGitLabCredentialInput,
	GITLAB_DATA_CONNECTION_CREDENTIAL_REFUSED,
} from "../lib/gitlab-data-connection";

async function ensureTenantAccess(params: {
	organizationId: string | null | undefined;
	userId: string;
}) {
	if (!params.organizationId) {
		return;
	}

	const membership = await verifyOrganizationMembership(
		params.organizationId,
		params.userId,
	);

	if (!membership) {
		throw new ORPCError("FORBIDDEN", {
			message: "You are not a member of this organization",
		});
	}
}

export const credentialsProcedures = {
	list: tenantProtectedProcedure
		.use(
			requireInputOrgPermission(Permissions.ORG_DATA_CONNECTIONS_READ, {
				requireOrganization: true,
			}),
		)
		.route({
			method: "GET",
			path: "/data-connections/credentials",
			tags: ["DataConnections"],
			summary: "List connector credentials",
		})
		.input(
			z.object({
				organizationId: z.string().nullable().optional(),
				provider: DataConnectionProviderSchema.optional(),
			}),
		)
		.handler(async ({ input, context }) => {
			const organizationId = resolveOrganizationId(
				input.organizationId,
				context.session,
			);
			await ensureTenantAccess({
				organizationId,
				userId: context.user.id,
			});

			const credentials = await getDataConnectionCredentials({
				userId: context.user.id,
				organizationId,
				provider: input.provider as DataConnectionProvider | undefined,
			});

			return { credentials };
		}),

	create: tenantProtectedProcedure
		.use(
			requireInputOrgPermission(Permissions.ORG_DATA_CONNECTIONS_MANAGE, {
				requireOrganization: true,
			}),
		)
		.route({
			method: "POST",
			path: "/data-connections/credentials",
			tags: ["DataConnections"],
			summary: "Create connector credential",
		})
		.input(
			z.object({
				organizationId: z.string().nullable().optional(),
				provider: DataConnectionProviderSchema,
				name: z.string().min(1).max(100),
				credentialType: z.string().optional(),
				payload: z.record(z.string(), z.unknown()),
			}),
		)
		.handler(async ({ input, context }) => {
			const organizationId = resolveOrganizationId(
				input.organizationId,
				context.session,
			);
			await ensureTenantAccess({
				organizationId,
				userId: context.user.id,
			});
			// Nothing could use a saved GitLab credential: a GitLab Data
			// Connection cannot be given one.
			if (input.provider === "GITLAB") {
				throw new ORPCError("BAD_REQUEST", {
					message: GITLAB_DATA_CONNECTION_CREDENTIAL_REFUSED,
				});
			}

			const credential = await createDataConnectionCredential({
				userId: context.user.id,
				organizationId,
				provider: input.provider as DataConnectionProvider,
				name: input.name,
				credentialType: input.credentialType,
				encryptedPayload: encryptApiKey(JSON.stringify(input.payload)),
				createdBy: context.user.id,
			});

			return { credential };
		}),

	get: tenantProtectedProcedure
		.use(
			requireInputOrgPermission(Permissions.ORG_DATA_CONNECTIONS_READ, {
				requireOrganization: true,
			}),
		)
		.route({
			method: "GET",
			path: "/data-connections/credentials/:id",
			tags: ["DataConnections"],
			summary: "Get connector credential metadata",
		})
		.input(
			z.object({
				id: z.string(),
				organizationId: z.string().nullable().optional(),
			}),
		)
		.handler(async ({ input, context }) => {
			const organizationId = resolveOrganizationId(
				input.organizationId,
				context.session,
			);
			await ensureTenantAccess({
				organizationId,
				userId: context.user.id,
			});

			const credential = await getDataConnectionCredentialById({
				id: input.id,
				userId: context.user.id,
				organizationId,
			});

			if (!credential) {
				throw new ORPCError("NOT_FOUND", {
					message: "Credential not found",
				});
			}

			return { credential };
		}),

	assignToConnection: tenantProtectedProcedure
		.use(
			requireInputOrgPermission(Permissions.ORG_DATA_CONNECTIONS_MANAGE, {
				requireOrganization: true,
			}),
		)
		.route({
			method: "POST",
			path: "/data-connections/:id/credential",
			tags: ["DataConnections"],
			summary: "Assign connector credential to a connection",
		})
		.input(
			z.object({
				id: z.string(),
				credentialId: z.string(),
				organizationId: z.string().nullable().optional(),
			}),
		)
		.handler(async ({ input, context }) => {
			const organizationId = resolveOrganizationId(
				input.organizationId,
				context.session,
			);
			await ensureTenantAccess({
				organizationId,
				userId: context.user.id,
			});

			const connection = await getDataConnectionById({
				id: input.id,
				userId: context.user.id,
				organizationId,
			});
			if (!connection) {
				throw new ORPCError("NOT_FOUND", {
					message: "Connection not found",
				});
			}
			assertNoBoundCredentialInput(connection);
			assertNoGitLabCredentialInput({
				provider: connection.provider,
				credentialId: input.credentialId,
			});

			const credential = await getDataConnectionCredentialById({
				id: input.credentialId,
				userId: context.user.id,
				organizationId,
			});
			if (!credential) {
				throw new ORPCError("NOT_FOUND", {
					message: "Credential not found",
				});
			}
			// A GitLab credential saved before GitLab connections stopped
			// holding one stays in place, but is not handed to any connection.
			if (credential.provider === "GITLAB") {
				throw new ORPCError("BAD_REQUEST", {
					message: GITLAB_DATA_CONNECTION_CREDENTIAL_REFUSED,
				});
			}

			const result = await updateDataConnection({
				id: connection.id,
				userId: context.user.id,
				organizationId,
				data: {
					credentialId: credential.id,
					status: "CONNECTED",
				},
			});

			if (result.count !== 1) {
				throw new ORPCError("CONFLICT", {
					message: "The data connection changed. Try again.",
				});
			}
			return { ok: true, credentialId: credential.id };
		}),
};
