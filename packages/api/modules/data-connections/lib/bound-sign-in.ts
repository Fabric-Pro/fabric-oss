import { ORPCError } from "@orpc/client";
import {
	createDataConnection,
	type DataConnectionProvider,
	type Prisma,
	updateDataConnection,
} from "@repo/database";
import {
	assertDataConnectionOwner,
	assertDataConnectionSignInReadable,
	DataConnectionSignInError,
	type DataConnectionSignInRef,
	hasDataConnectionSignIn,
	isPersonalDataConnection,
	logLegacyDataConnectionRead,
	resolveDataConnectionSignIn,
} from "@repo/integrations/data-connection-sign-in";

import {
	type AuditRequestContext,
	recordAuditFromRequest,
} from "../../../lib/audit";

function signInError(error: unknown): never {
	if (!(error instanceof DataConnectionSignInError)) {
		throw error;
	}
	const status =
		error.code === "OWNER_REQUIRED" || error.code === "OWNER_NOT_MEMBER"
			? "FORBIDDEN"
			: error.code === "TRANSIENT"
				? "SERVICE_UNAVAILABLE"
				: "PRECONDITION_FAILED";
	throw new ORPCError(status, {
		message: error.message,
		data: { reason: error.code },
	});
}

export async function requireDataConnectionOwner(
	connection: DataConnectionSignInRef,
	actorId: string,
	options?: { relinkAccountId?: string },
): Promise<void> {
	try {
		await assertDataConnectionOwner(connection, actorId, options);
	} catch (error) {
		signInError(error);
	}
}

export function assertDataConnectionSchedulable(
	connection: DataConnectionSignInRef,
): void {
	if (isPersonalDataConnection(connection.provider)) {
		signInError(new DataConnectionSignInError("SCHEDULE_NOT_SUPPORTED"));
	}
}

export function assertNoBoundCredentialInput(
	connection: DataConnectionSignInRef,
): void {
	if (hasDataConnectionSignIn(connection)) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"This data connection uses a saved sign-in. Relink it to change its credentials.",
		});
	}
}

export async function saveBoundDataConnection(input: {
	existing: DataConnectionSignInRef | null;
	audit: AuditRequestContext;
	provider: DataConnectionProvider;
	organizationId: string;
	userId: string;
	signInId: string;
	credentials: string;
	accountId: string | undefined;
	name: string;
	config: Prisma.InputJsonValue | undefined;
	defaultConfig: Prisma.InputJsonValue;
	externalWorkspaceId?: string;
	externalWorkspaceName?: string;
}) {
	if (!input.accountId || !input.signInId) {
		signInError(new DataConnectionSignInError("NEEDS_RECONNECT"));
	}
	try {
		assertDataConnectionSignInReadable(input.credentials);
	} catch (error) {
		signInError(error);
	}
	const { existing, provider, organizationId, userId, name, config } = input;
	const signIn = {
		boundWorkflowIntegrationId: input.signInId,
		boundProviderAccountId: input.accountId,
	};
	const auditBinding = (connectionId: string) =>
		recordAuditFromRequest(input.audit, {
			action: "org.integration.connected",
			category: "org",
			organizationId,
			resource: { type: "data_connection", id: connectionId },
			metadata: { provider, authMethod: "oauth" },
		});
	if (existing) {
		await requireDataConnectionOwner(existing, userId, {
			relinkAccountId: input.accountId,
		});
		const result = await updateDataConnection({
			id: existing.id,
			userId,
			organizationId,
			signIn,
			expectedSignInId: existing.boundWorkflowIntegrationId ?? null,
			data: {
				name,
				status: "CONNECTED",
				lastSyncError: null,
				...(config !== undefined && { config }),
			},
		});
		if (result.count !== 1) {
			throw new ORPCError("CONFLICT", {
				message:
					"The data connection changed while it was being linked. Try again.",
			});
		}
		auditBinding(existing.id);
		return;
	}
	const created = await createDataConnection({
		userId,
		organizationId,
		provider,
		name,
		createdBy: userId,
		externalWorkspaceId: input.externalWorkspaceId,
		externalWorkspaceName: input.externalWorkspaceName,
		signIn,
		config: config ?? input.defaultConfig,
		status: "CONNECTED",
	});
	auditBinding(created.id);
	return created;
}

export async function resolveNotionDataConnectionToken(
	connection: DataConnectionSignInRef & { accessToken?: string | null },
): Promise<string> {
	if (hasDataConnectionSignIn(connection)) {
		try {
			return await resolveDataConnectionSignIn(connection);
		} catch (error) {
			signInError(error);
		}
	}
	logLegacyDataConnectionRead(connection);
	if (!connection.accessToken) {
		throw new ORPCError("BAD_REQUEST", {
			message: "Notion connection is missing an access token",
		});
	}
	return connection.accessToken;
}
