import { db, type WorkflowIntegrationProvider } from "@repo/database";
import { withRefreshLock } from "@repo/database/prisma/queries/lib/refresh-lock";
import { workflowIntegrationLockKey } from "@repo/database/prisma/queries/lib/refresh-lock-key";
import { decryptApiKey, encryptApiKey } from "@repo/utils";
import {
	OAuthRefreshGrantRejected,
	resolveExpiryMs,
	resolveOAuthAppClient,
} from "./oauth-token-shared";

export function dataConnectionSignInProvider(
	provider: string,
): WorkflowIntegrationProvider | undefined {
	switch (provider) {
		case "TEAMS":
		case "MICROSOFT_365":
			return "MICROSOFT_GRAPH";
		case "GITHUB":
		case "GMAIL":
		case "GOOGLE_DRIVE":
		case "NOTION":
		case "SLACK":
			return provider;
	}
}

export function isPersonalDataConnection(provider: string): boolean {
	const signInProvider = dataConnectionSignInProvider(provider);
	return (
		signInProvider !== undefined &&
		signInProvider !== "SLACK" &&
		signInProvider !== "NOTION"
	);
}

export type DataConnectionSignInRef = {
	id: string;
	provider: string;
	organizationId?: string | null;
	boundWorkflowIntegrationId?: string | null;
	boundProviderAccountId?: string | null;
};

export function hasDataConnectionSignIn(
	connection: DataConnectionSignInRef,
): boolean {
	return (
		connection.boundWorkflowIntegrationId != null ||
		connection.boundProviderAccountId != null
	);
}

export function dataConnectionProviderAccountId(
	provider: string,
	settings: unknown,
): string | undefined {
	if (!settings || typeof settings !== "object") {
		return;
	}
	const fields = settings as Record<string, unknown>;
	const id =
		(provider === "GITHUB" ? fields.githubUserId : undefined) ??
		fields.oderId;
	if (typeof id === "string" && id.trim()) {
		return id;
	}
	if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) {
		return String(id);
	}
}

const refusalMessages = {
	MISSING_SIGN_IN:
		"The saved sign-in is unavailable. Reconnect the data connection to continue.",
	REMOVED_SIGN_IN_ACCOUNT_REQUIRED:
		"The sign-in this connection used was removed. Reconnect with the same provider account, or delete the connection and set it up again.",
	OAUTH_SIGN_IN_REQUIRED:
		"This sign-in cannot be used for search and sync. Reconnect through OAuth.",
	OWNER_NOT_MEMBER:
		"The sign-in owner is no longer a member of this organization.",
	ACCOUNT_CHANGED:
		"The provider account has changed. Reconnect the data connection to continue.",
	PROVIDER_MISMATCH:
		"The saved sign-in does not match the data connection provider.",
	NEEDS_RECONNECT: "Reconnect the data connection to continue.",
	TRANSIENT:
		"The data connection sign-in is temporarily unavailable. Try again.",
	OWNER_REQUIRED: "Only the sign-in owner can perform this operation.",
	SCHEDULE_NOT_SUPPORTED:
		"This data connection can only sync when its sign-in owner starts it.",
} as const;

export class DataConnectionSignInError extends Error {
	constructor(readonly code: keyof typeof refusalMessages) {
		super(refusalMessages[code]);
	}
}

const signInSelect = {
	id: true,
	organizationId: true,
	userId: true,
	provider: true,
	workflowId: true,
	isActive: true,
	name: true,
	settings: true,
} as const;

type SignInReader = Pick<typeof db, "workflowIntegration" | "member">;

async function findBoundSignIn(
	connection: DataConnectionSignInRef,
	client: SignInReader,
	includeCredentials = false,
) {
	const { boundWorkflowIntegrationId: id, organizationId } = connection;
	if (!id || !organizationId) {
		throw new DataConnectionSignInError("MISSING_SIGN_IN");
	}
	const row = await client.workflowIntegration.findUnique({
		where: { id },
		select: {
			...signInSelect,
			credentials: includeCredentials,
			updatedAt: includeCredentials,
		},
	});
	if (!row) {
		return null;
	}
	if (
		row.organizationId !== organizationId ||
		row.workflowId !== null ||
		row.name.endsWith("_OAUTH_APP")
	) {
		throw new DataConnectionSignInError("MISSING_SIGN_IN");
	}
	if (row.provider !== dataConnectionSignInProvider(connection.provider)) {
		throw new DataConnectionSignInError("PROVIDER_MISMATCH");
	}
	return { row, organizationId };
}

async function validateBoundSignIn(
	connection: DataConnectionSignInRef,
	client: SignInReader,
	actorId?: string,
	includeCredentials = false,
) {
	const signIn = await findBoundSignIn(
		connection,
		client,
		includeCredentials,
	);
	if (!signIn) {
		throw new DataConnectionSignInError("MISSING_SIGN_IN");
	}
	const { row, organizationId } = signIn;
	if (!row.isActive) {
		throw new DataConnectionSignInError("NEEDS_RECONNECT");
	}
	if (
		dataConnectionProviderAccountId(row.provider, row.settings) !==
		(connection.boundProviderAccountId ?? null)
	) {
		throw new DataConnectionSignInError("ACCOUNT_CHANGED");
	}

	const membership = await client.member.findUnique({
		where: {
			organizationId_userId: { organizationId, userId: row.userId },
		},
		select: { organization: { select: { deletedAt: true } } },
	});
	if (!membership || membership.organization.deletedAt) {
		throw new DataConnectionSignInError("OWNER_NOT_MEMBER");
	}
	assertOwner(row.userId, actorId, connection.provider);
	return { row, organizationId };
}

function assertOwner(
	ownerId: string,
	actorId: string | undefined,
	provider: string,
): void {
	if (isPersonalDataConnection(provider) && actorId !== ownerId) {
		throw new DataConnectionSignInError("OWNER_REQUIRED");
	}
}

/** Authorize an owner-only operation without decrypting or refreshing a token. */
export async function assertDataConnectionOwner(
	connection: DataConnectionSignInRef,
	actorId: string,
	{ relinkAccountId }: { relinkAccountId?: string } = {},
): Promise<void> {
	if (!isPersonalDataConnection(connection.provider)) {
		return;
	}
	if (!hasDataConnectionSignIn(connection)) {
		if (relinkAccountId !== undefined) {
			return;
		}
		throw new DataConnectionSignInError("NEEDS_RECONNECT");
	}
	if (relinkAccountId === undefined) {
		await validateBoundSignIn(connection, db, actorId);
		return;
	}

	// A surviving sign-in identifies its owner. After deletion, repair
	// requires the replacement sign-in to use the recorded provider account.
	const signIn = await findBoundSignIn(connection, db);
	if (signIn) {
		assertOwner(signIn.row.userId, actorId, connection.provider);
	} else if (relinkAccountId !== connection.boundProviderAccountId) {
		throw new DataConnectionSignInError("REMOVED_SIGN_IN_ACCOUNT_REQUIRED");
	}
}

export function logLegacyDataConnectionRead(
	connection: DataConnectionSignInRef,
): void {
	console.info("Reading legacy data connection credentials", {
		provider: connection.provider,
		connectionId: connection.id,
	});
}

type StoredToken = {
	access_token?: string;
	refresh_token?: string | null;
	expires_in?: number;
	token_obtained_at?: string;
	client_id?: string;
	scope?: string | null;
	token_type?: string;
};

type SignInRow = NonNullable<
	Awaited<ReturnType<typeof findBoundSignIn>>
>["row"];
const EXPIRY_BUFFER_MS = 60_000;
const REFRESH_EXCHANGE_BUDGET_MS = 12_000;

function readOAuthCredentials(
	ciphertext: string,
	refusal: "NEEDS_RECONNECT" | "OAUTH_SIGN_IN_REQUIRED",
) {
	let credentials: StoredToken;
	try {
		credentials = JSON.parse(decryptApiKey(ciphertext)) as StoredToken;
	} catch {
		throw new DataConnectionSignInError(refusal);
	}
	if (
		typeof credentials?.access_token !== "string" ||
		!credentials.access_token.trim()
	) {
		throw new DataConnectionSignInError(refusal);
	}
	return { ...credentials, access_token: credentials.access_token };
}

/** Apply the resolver's credential-reading rule without refreshing or returning the token. */
export function assertDataConnectionSignInReadable(ciphertext: string): void {
	readOAuthCredentials(ciphertext, "OAUTH_SIGN_IN_REQUIRED");
}

function readToken(row: SignInRow) {
	const credentials = readOAuthCredentials(
		row.credentials,
		"NEEDS_RECONNECT",
	);
	const settings = (row.settings ?? {}) as { tokenExpiresAt?: string | null };
	const expiry = resolveExpiryMs(credentials, settings);
	const hasExpiry =
		credentials.expires_in != null || settings.tokenExpiresAt != null;
	const expiringProvider =
		row.provider === "GOOGLE_DRIVE" ||
		row.provider === "GMAIL" ||
		row.provider === "MICROSOFT_GRAPH";
	const needsRefresh =
		expiry === null
			? hasExpiry ||
				expiringProvider ||
				(row.provider === "GITHUB" && !!credentials.refresh_token)
			: expiry <= Date.now() + EXPIRY_BUFFER_MS;
	return { credentials, needsRefresh };
}

async function resolveRefreshClient(
	row: SignInRow,
	organizationId: string,
	issuer?: string,
) {
	const { provider, userId } = row;
	if (provider === "GITHUB") {
		const { resolveGitHubRefreshClient } = await import("./github");
		return resolveGitHubRefreshClient({ userId, organizationId, issuer });
	}
	if (
		provider === "GOOGLE_DRIVE" ||
		provider === "GMAIL" ||
		provider === "MICROSOFT_GRAPH"
	) {
		const prefix = provider === "MICROSOFT_GRAPH" ? provider : "GOOGLE";
		return resolveOAuthAppClient(
			{ userId, organizationId },
			{
				provider,
				name: `${provider}_OAUTH_APP`,
				envClientId: `${prefix}_CLIENT_ID`,
				envClientSecret: `${prefix}_CLIENT_SECRET`,
			},
			issuer,
		);
	}
	return null;
}

async function exchangeRefreshToken(
	provider: WorkflowIntegrationProvider,
	refreshToken: string,
	client: { clientId: string; clientSecret: string },
) {
	if (provider === "GITHUB") {
		const { exchangeGitHubRefreshToken } = await import("./github");
		const refreshed = await exchangeGitHubRefreshToken({
			refreshToken,
			client,
		});
		if (!refreshed.ok) {
			throw new DataConnectionSignInError(
				refreshed.reason === "rejected"
					? "NEEDS_RECONNECT"
					: "TRANSIENT",
			);
		}
		return {
			access_token: refreshed.accessToken,
			refresh_token: refreshed.refreshToken,
			scope: refreshed.scope,
			expires_in: (refreshed.expiresAt.getTime() - Date.now()) / 1000,
		};
	}
	if (provider === "MICROSOFT_GRAPH") {
		const { refreshMicrosoftToken } = await import(
			"./microsoft/token-refresh"
		);
		return refreshMicrosoftToken(
			refreshToken,
			client,
			REFRESH_EXCHANGE_BUDGET_MS,
		);
	}
	const { refreshGoogleAccessToken } = await import("./google/token");
	return refreshGoogleAccessToken(
		refreshToken,
		client.clientId,
		client.clientSecret,
		REFRESH_EXCHANGE_BUDGET_MS,
	);
}

/** Resolve exactly the recorded account-level sign-in, fully rechecking it under the refresh lock. */
export async function resolveDataConnectionSignIn(
	connection: DataConnectionSignInRef,
	actorId?: string,
): Promise<string> {
	try {
		const { row, organizationId } = await validateBoundSignIn(
			connection,
			db,
			actorId,
			true,
		);
		const original = readToken(row);
		if (!original.needsRefresh) {
			return original.credentials.access_token;
		}
		if (
			!original.credentials.refresh_token ||
			row.provider === "SLACK" ||
			row.provider === "NOTION"
		) {
			throw new DataConnectionSignInError("NEEDS_RECONNECT");
		}
		const client = await resolveRefreshClient(
			row,
			organizationId,
			original.credentials.client_id,
		);
		return await withRefreshLock(
			workflowIntegrationLockKey(row.id),
			async (tx, assertBudget) => {
				const { row: current } = await validateBoundSignIn(
					connection,
					tx,
					actorId,
					true,
				);
				const { credentials, needsRefresh } = readToken(current);
				if (!needsRefresh) {
					return credentials.access_token;
				}
				if (!client || !credentials.refresh_token) {
					throw new DataConnectionSignInError("NEEDS_RECONNECT");
				}
				// Client lookup can use the pool, so it runs before acquiring the
				// lock. If a reconnect changed the issuer, retry with the new one.
				if (credentials.client_id !== original.credentials.client_id) {
					throw new DataConnectionSignInError("TRANSIENT");
				}
				assertBudget(REFRESH_EXCHANGE_BUDGET_MS);
				const refreshed = await exchangeRefreshToken(
					current.provider,
					credentials.refresh_token,
					client,
				);
				const obtainedAt = new Date();
				if (
					!refreshed.access_token?.trim() ||
					!refreshed.expires_in ||
					!Number.isFinite(refreshed.expires_in) ||
					refreshed.expires_in <= 0
				) {
					throw new DataConnectionSignInError("TRANSIENT");
				}
				const expiresAt = new Date(
					obtainedAt.getTime() + refreshed.expires_in * 1000,
				);
				const updated = await tx.workflowIntegration.updateMany({
					where: {
						id: current.id,
						userId: current.userId,
						organizationId,
						provider: current.provider,
						workflowId: null,
						isActive: true,
						name: current.name,
						credentials: current.credentials,
						updatedAt: current.updatedAt,
					},
					data: {
						credentials: encryptApiKey(
							JSON.stringify({
								...credentials,
								...refreshed,
								scope: refreshed.scope ?? credentials.scope,
								refresh_token:
									refreshed.refresh_token ||
									credentials.refresh_token,
								token_obtained_at: obtainedAt.toISOString(),
							}),
						),
						settings: {
							...(current.settings as Record<string, unknown>),
							tokenExpiresAt: expiresAt.toISOString(),
						},
					},
				});
				if (updated.count !== 1 || expiresAt.getTime() <= Date.now()) {
					throw new DataConnectionSignInError("TRANSIENT");
				}
				return refreshed.access_token;
			},
		);
	} catch (error) {
		if (error instanceof DataConnectionSignInError) {
			throw error;
		}
		throw new DataConnectionSignInError(
			error instanceof OAuthRefreshGrantRejected
				? "NEEDS_RECONNECT"
				: "TRANSIENT",
		);
	}
}
