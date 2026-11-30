import { db } from "@repo/database";
import { decryptApiKey, encryptApiKey } from "@repo/utils";
import {
	connectionLabel,
	resolveExpiryMs,
	resolveOAuthAppClient,
} from "../oauth-token-shared";
import {
	DropboxNotConnectedError,
	DropboxTokenExpiredError,
} from "./connection-errors";
import {
	DROPBOX_REQUEST_TIMEOUT_MS,
	fetchWithDeadline,
} from "./request-timeout";

export {
	DropboxNotConnectedError,
	DropboxTokenExpiredError,
	isDropboxNotConnectedError,
} from "./connection-errors";

const LOG = "[DropboxToken]";

/** The row holding a tenant's own Dropbox OAuth client, not anyone's token. */
const OAUTH_APP_NAME = "DROPBOX_OAUTH_APP";

const DROPBOX_TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";

// Refresh slightly before the hard expiry so an access token handed back to a
// caller has a usable lifetime ahead of it rather than dying mid-request.
const EXPIRY_BUFFER_MS = 60_000;

/** Dropbox's answer to a refresh-token grant. It carries no new refresh token. */
interface DropboxTokenResponse {
	access_token: string;
	token_type?: string;
	expires_in?: number;
	scope?: string;
}

/**
 * Shape of the decrypted `credentials` JSON persisted by the OAuth callback.
 * `expires_in` is the original lifetime (seconds); combined with
 * `token_obtained_at` it yields the absolute expiry instant.
 */
interface StoredCreds {
	access_token: string;
	token_type?: string;
	refresh_token?: string;
	scope?: string;
	expires_in?: number;
	token_obtained_at?: string;
	/** The OAuth client that issued the grant; absent on older rows. */
	client_id?: string;
}

/** Mirror of the bits of `WorkflowIntegration.settings` we read for expiry. */
interface IntegrationSettings {
	tokenExpiresAt?: string | null;
}

/** Whose connection is read, and in which tenant. */
export interface DropboxConnectionInput {
	userId: string;
	organizationId: string | null | undefined;
	/** The resolved connection to read. Without it, the caller's own active row in this tenant. */
	connectionId?: string;
}

/**
 * Dropbox refused the refresh token itself (revoked, or issued to another
 * app). Any other refresh failure, such as an outage, is worth retrying.
 */
class RefreshRefusedError extends Error {}

async function refreshDropboxAccessToken(
	refreshToken: string,
	clientId: string,
	clientSecret: string,
): Promise<DropboxTokenResponse> {
	// A refresh past its deadline is an outage, retried, not a refusal.
	const response = await fetchWithDeadline(
		fetch,
		DROPBOX_TOKEN_URL,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				refresh_token: refreshToken,
				grant_type: "refresh_token",
			}),
			redirect: "error",
		},
		DROPBOX_REQUEST_TIMEOUT_MS,
		"oauth2/token",
	);
	if (response.status === 400 || response.status === 401) {
		await response.body?.cancel();
		throw new RefreshRefusedError(
			`Dropbox refused the token refresh: ${response.status}`,
		);
	}
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Failed to refresh Dropbox token: ${response.status}`);
	}
	const body = (await response.json()) as DropboxTokenResponse;
	if (!body.access_token) {
		throw new Error("Dropbox answered a token refresh without a token.");
	}
	return body;
}

/**
 * The caller's own active connection row, its decrypted credentials, and the
 * stored ciphertext they came from. Throws `DropboxNotConnectedError` when
 * there is none to use.
 */
async function loadConnection(input: DropboxConnectionInput): Promise<{
	id: string;
	stored: string;
	creds: StoredCreds;
	settings: IntegrationSettings;
}> {
	// Always scoped to the CALLING user, also with a connection id: a Dropbox
	// connection is personal even in an organization, and dropping userId
	// would hand one member's private Dropbox to another. A personal lookup
	// requires organizationId: null, so organization rows never leak into it.
	const row = await db.workflowIntegration.findFirst({
		where: {
			...(input.connectionId ? { id: input.connectionId } : {}),
			userId: input.userId,
			provider: "DROPBOX",
			isActive: true,
			organizationId: input.organizationId ?? null,
			// The DROPBOX_OAUTH_APP row holds OAuth client credentials, not
			// this user's token.
			NOT: { name: OAUTH_APP_NAME },
		},
	});
	if (!row?.credentials) {
		throw new DropboxNotConnectedError();
	}

	let creds: StoredCreds;
	try {
		creds = JSON.parse(decryptApiKey(row.credentials)) as StoredCreds;
	} catch (error) {
		// Corrupt or undecryptable credentials are "not connected" to the
		// caller, but are logged so a crypto outage (key rotation, a
		// cross-environment restore) does not look like users disconnecting.
		console.error(
			`${LOG} Failed to decrypt credentials for ${connectionLabel(input, row.id)}: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		throw new DropboxNotConnectedError();
	}
	if (!creds.access_token) {
		throw new DropboxNotConnectedError();
	}
	return {
		id: row.id,
		stored: row.credentials,
		creds,
		settings: (row.settings ?? {}) as IntegrationSettings,
	};
}

/**
 * A usable Dropbox access token for one person's connection, shared by the
 * API and the Temporal worker (which does not depend on `@repo/api`).
 *
 * Reads the `DROPBOX` `WorkflowIntegration` row written by the unified OAuth
 * callback and returns its stored `access_token` while it has more than a
 * minute left. Near expiry it refreshes the token and stores the new one in
 * the callback's shape, but only if the row still holds what was read: a
 * sign-in that completed in between is kept, and this read uses its own
 * refreshed token once.
 *
 * Throws `DropboxNotConnectedError` when there is no active row or no
 * credentials, and `DropboxTokenExpiredError` when the token expired with no
 * refresh token, no OAuth client, or a refresh Dropbox refused. A refresh
 * that failed for any other reason (an outage, a network error) throws a
 * plain error, so the read is retried rather than sent to Reconnect.
 */
export async function getDropboxAccessToken(
	input: DropboxConnectionInput,
): Promise<string> {
	const { id, stored, creds, settings } = await loadConnection(input);
	const expiryMs = resolveExpiryMs(creds, settings);

	// Unknown expiry is treated as still-valid: the callback stores
	// `expires_in` for Dropbox's short-lived tokens, and a token Dropbox no
	// longer accepts is answered 401, which reads as expired anyway.
	const notExpired =
		expiryMs === null || expiryMs - Date.now() > EXPIRY_BUFFER_MS;
	if (notExpired) {
		return creds.access_token;
	}

	if (!creds.refresh_token) {
		throw new DropboxTokenExpiredError();
	}
	const client = await resolveOAuthAppClient(
		input,
		{
			provider: "DROPBOX",
			name: OAUTH_APP_NAME,
			envClientId: "DROPBOX_CLIENT_ID",
			envClientSecret: "DROPBOX_CLIENT_SECRET",
		},
		creds.client_id,
	);
	if (!client) {
		throw new DropboxTokenExpiredError();
	}

	let refreshed: DropboxTokenResponse;
	try {
		refreshed = await refreshDropboxAccessToken(
			creds.refresh_token,
			client.clientId,
			client.clientSecret,
		);
	} catch (error) {
		console.error(
			`${LOG} Token refresh failed for ${connectionLabel(input, id)}: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		if (error instanceof RefreshRefusedError) {
			throw new DropboxTokenExpiredError();
		}
		throw new Error("Dropbox token refresh failed; try again later.");
	}

	// The callback's shape, so the next read derives expiry the same way.
	// Dropbox does not rotate refresh tokens, so the stored one is kept.
	const obtainedAt = new Date();
	const updated: StoredCreds = {
		...creds,
		access_token: refreshed.access_token,
		token_type: refreshed.token_type ?? creds.token_type,
		scope: refreshed.scope ?? creds.scope,
		expires_in: refreshed.expires_in,
		token_obtained_at: obtainedAt.toISOString(),
	};
	const refreshedExpiresAt =
		refreshed.expires_in != null
			? new Date(
					obtainedAt.getTime() + refreshed.expires_in * 1000,
				).toISOString()
			: null;
	try {
		// Conditional on the ciphertext that was read: a sign-in that wrote
		// the row meanwhile changed it, and its credentials win.
		const { count } = await db.workflowIntegration.updateMany({
			where: { id, credentials: stored },
			data: {
				credentials: encryptApiKey(JSON.stringify(updated)),
				settings: { ...settings, tokenExpiresAt: refreshedExpiresAt },
			},
		});
		if (count === 0) {
			console.warn(
				`${LOG} Kept a newer sign-in for ${connectionLabel(input, id)}; the refreshed token is used once.`,
			);
		}
	} catch (error) {
		// The refreshed token is valid either way; the next read refreshes
		// again with the same refresh token.
		console.error(
			`${LOG} Failed to store the refreshed token for ${connectionLabel(input, id)}: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}
	return updated.access_token;
}
