import {
	canManageDataConnections,
	type DataConnectionProvider,
	db,
	getDataConnectionSyncMetadata,
} from "@repo/database";
import {
	DataConnectionSignInError,
	hasDataConnectionSignIn,
	isPersonalDataConnection,
	logLegacyDataConnectionRead,
	resolveDataConnectionSignIn,
} from "@repo/integrations/data-connection-sign-in";
import { decryptApiKey, isEncryptedApiKey } from "@repo/utils";
import { activityInfo } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
	CONNECTOR_SYNC_CONNECTION_NOT_AUTHORIZED,
	CONNECTOR_SYNC_CREDENTIAL_UNREADABLE,
	CONNECTOR_SYNC_ORGANIZATION_REQUIRED,
	CONNECTOR_SYNC_PROVIDER_MISMATCH,
} from "../../../workflows/connector-sync/connection-failures";
import { assertGitLabSyncActor } from "../providers/gitlab-credential";
import type { ConnectorCredentials } from "../providers/types";

export type ConnectorSyncConnectionRef = {
	connectorId: string;
	provider: string;
	userId?: string;
	organizationId?: string;
	/** Accepted from histories scheduled by older workers. */
	credentials?: ConnectorCredentials;
	providerConfig?: Record<string, unknown>;
};

export type ResolvedConnectorSyncConnection = {
	provider: DataConnectionProvider;
	providerConfig: Record<string, unknown>;
	credentials: ConnectorCredentials;
};

function connectionNotAuthorized(): ApplicationFailure {
	return ApplicationFailure.nonRetryable(
		"The connector sync cannot access this data connection in its organization.",
		CONNECTOR_SYNC_CONNECTION_NOT_AUTHORIZED,
	);
}

function assertProvider(expected: string, actual: string): void {
	if (expected !== actual) {
		throw ApplicationFailure.nonRetryable(
			"The data connection provider does not match the connector sync.",
			CONNECTOR_SYNC_PROVIDER_MISMATCH,
		);
	}
}

function decryptStoredToken<T extends string | null>(value: T): T | string {
	return isEncryptedApiKey(value) ? decryptApiKey(value) : value;
}

function credentialObject(value: unknown): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		throw new Error("Expected a stored credential object");
	}
	return value as Record<string, unknown>;
}

/** Resolve the authorized row immediately before a provider call. */
export async function resolveConnectorSyncConnection({
	connectorId,
	organizationId,
	userId,
	provider,
}: ConnectorSyncConnectionRef): Promise<ResolvedConnectorSyncConnection> {
	if (provider === "GITLAB") {
		assertGitLabSyncActor(userId);
	}
	if (!organizationId) {
		throw ApplicationFailure.nonRetryable(
			"An organization is required to sync a data connection.",
			CONNECTOR_SYNC_ORGANIZATION_REQUIRED,
		);
	}

	if (!userId || !(await canManageDataConnections(organizationId, userId))) {
		throw connectionNotAuthorized();
	}

	if (provider === "GITLAB") {
		// GitLab obtains the actor's live credential separately.
		const metadata = await getDataConnectionSyncMetadata({
			id: connectorId,
			userId: userId ?? "",
			organizationId,
		});
		if (!metadata) {
			throw connectionNotAuthorized();
		}
		assertProvider(provider, metadata.provider);
		return {
			provider: metadata.provider,
			providerConfig:
				(metadata.config as Record<string, unknown> | null) ?? {},
			credentials: {},
		};
	}

	const where = { id: connectorId, organizationId };
	const row = await db.dataConnection.findFirst({
		where,
		select: {
			id: true,
			provider: true,
			config: true,
			boundWorkflowIntegrationId: true,
			boundProviderAccountId: true,
		},
	});
	if (!row) {
		throw connectionNotAuthorized();
	}
	assertProvider(provider, row.provider);
	const connection = { ...row, organizationId };
	const providerConfig = (row.config as Record<string, unknown> | null) ?? {};
	const personal = isPersonalDataConnection(row.provider);
	const bound = hasDataConnectionSignIn(connection);
	try {
		if (personal && !bound) {
			throw new DataConnectionSignInError("NEEDS_RECONNECT");
		}
		if (
			personal &&
			activityInfo().workflowType === "connectorScheduledSyncWorkflow"
		) {
			throw new DataConnectionSignInError("SCHEDULE_NOT_SUPPORTED");
		}
		if (bound) {
			const accessToken = await resolveDataConnectionSignIn(
				connection,
				userId,
			);
			if (!(await canManageDataConnections(organizationId, userId))) {
				throw connectionNotAuthorized();
			}
			return {
				provider: row.provider,
				providerConfig,
				credentials: { accessToken },
			};
		}
	} catch (error) {
		if (!(error instanceof DataConnectionSignInError)) {
			throw error;
		}
		throw ApplicationFailure.create({
			message: error.message,
			type:
				error.code === "TRANSIENT"
					? error.code
					: CONNECTOR_SYNC_CREDENTIAL_UNREADABLE,
			details: [{ reason: error.code }],
			nonRetryable: error.code !== "TRANSIENT",
		});
	}

	// The binding predicate keeps a concurrent relink from reading a copy.
	// Read ciphertext directly to fail closed if decryption fails.
	const legacy = await db.dataConnection.findFirst({
		where: {
			...where,
			boundWorkflowIntegrationId: null,
			boundProviderAccountId: null,
		},
		select: {
			accessToken: true,
			refreshToken: true,
			credentials: true,
			credentialId: true,
			credential: {
				select: { organizationId: true, encryptedPayload: true },
			},
		},
	});
	if (
		!legacy ||
		(legacy.credentialId &&
			legacy.credential?.organizationId !== organizationId)
	) {
		throw connectionNotAuthorized();
	}

	logLegacyDataConnectionRead(connection);
	try {
		const credentials: ConnectorCredentials = {
			accessToken: decryptStoredToken(legacy.accessToken),
			refreshToken: decryptStoredToken(legacy.refreshToken),
			...(legacy.credential &&
				credentialObject(
					JSON.parse(
						decryptApiKey(legacy.credential.encryptedPayload),
					),
				)),
			...credentialObject(
				typeof legacy.credentials === "string"
					? JSON.parse(decryptStoredToken(legacy.credentials))
					: (legacy.credentials ?? {}),
			),
		};
		return { provider: row.provider, providerConfig, credentials };
	} catch {
		throw ApplicationFailure.nonRetryable(
			"The saved data connection credentials could not be read.",
			CONNECTOR_SYNC_CREDENTIAL_UNREADABLE,
		);
	}
}
