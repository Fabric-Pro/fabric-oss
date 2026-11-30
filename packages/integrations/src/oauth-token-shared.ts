/**
 * Pieces the Google Drive and Dropbox token helpers share: when a stored
 * token expires, how a connection is named in logs, and which OAuth client
 * refreshes it.
 */

import { db } from "@repo/database";
import { decryptApiKey } from "@repo/utils";

/**
 * The absolute expiry instant (epoch ms) of the stored token, or `null` when
 * unknown: `token_obtained_at + expires_in` from the credentials, else the
 * ISO `settings.tokenExpiresAt` mirror the callback also writes.
 */
export function resolveExpiryMs(
	creds: { expires_in?: number; token_obtained_at?: string },
	settings: { tokenExpiresAt?: string | null },
): number | null {
	if (creds.expires_in && creds.token_obtained_at) {
		const obtainedAt = Date.parse(creds.token_obtained_at);
		if (!Number.isNaN(obtainedAt)) {
			return obtainedAt + creds.expires_in * 1000;
		}
	}
	if (settings.tokenExpiresAt) {
		const parsed = Date.parse(settings.tokenExpiresAt);
		if (!Number.isNaN(parsed)) {
			return parsed;
		}
	}
	return null;
}

/** A refresh endpoint explicitly rejected this grant. */
export class OAuthRefreshGrantRejected extends Error {}

export async function assertOAuthRefreshResponse(
	response: Response,
	provider: string,
): Promise<void> {
	if (response.ok) {
		return;
	}
	const error: unknown = await response.json().catch(() => null);
	if (
		error &&
		typeof error === "object" &&
		"error" in error &&
		error.error === "invalid_grant"
	) {
		throw new OAuthRefreshGrantRejected(
			`${provider} sign-in needs to reconnect`,
		);
	}
	throw new Error(`Failed to refresh ${provider} token: ${response.status}`);
}

/** A connection row as it is named in logs. */
export function connectionLabel(
	input: { userId: string; organizationId: string | null | undefined },
	rowId: string,
): string {
	return `integration ${rowId} (user=${input.userId}, org=${input.organizationId ?? "personal"})`;
}

/**
 * An environment value, or `undefined` when it is missing or is the literal
 * "placeholder" the Azure deployment writes to Key Vault for a secret that is
 * not synced yet. Without this a placeholder would win over the
 * organization's app row for grants that carry no issuing client id.
 */
function configuredEnv(name: string): string | undefined {
	const value = process.env[name];
	return value && value !== "placeholder" ? value : undefined;
}

/**
 * The OAuth client that issued a token, needed to refresh it. Candidates come
 * in the order the OAuth flow uses (`getOAuthCredentialsWithDb`): the
 * environment's, then the organization's app row, then the person's own.
 * Never an unscoped row, which could be another tenant's app. An app row that
 * cannot be read is skipped.
 *
 * `issuedClientId` is the client the callback recorded on the grant. With it,
 * only the candidate with that client id is returned, and `null` when none
 * has it: a refresh with another client's secret is refused anyway, so the
 * caller asks the person to reconnect. Without it (rows written before the
 * callback recorded it), the first candidate wins.
 */
export async function resolveOAuthAppClient(
	input: { userId: string; organizationId: string | null | undefined },
	app: {
		provider: "GOOGLE_DRIVE" | "GMAIL" | "MICROSOFT_GRAPH" | "DROPBOX";
		/** The row holding the tenant's OAuth client, such as `DROPBOX_OAUTH_APP`. */
		name: string;
		envClientId: string;
		envClientSecret: string;
	},
	issuedClientId?: string,
): Promise<{ clientId: string; clientSecret: string } | null> {
	const accepts = (clientId: string) =>
		!issuedClientId || clientId === issuedClientId;

	const envId = configuredEnv(app.envClientId);
	const envSecret = configuredEnv(app.envClientSecret);
	if (envId && envSecret && accepts(envId)) {
		return { clientId: envId, clientSecret: envSecret };
	}
	const row = {
		provider: app.provider,
		name: app.name,
		isActive: true,
	};
	const scopes = [
		...(input.organizationId
			? [{ organizationId: input.organizationId, ...row }]
			: []),
		{ userId: input.userId, organizationId: null, ...row },
	];
	for (const where of scopes) {
		const found = await db.workflowIntegration.findFirst({
			where,
			select: { credentials: true },
		});
		if (!found?.credentials) {
			continue;
		}
		try {
			const parsed = JSON.parse(decryptApiKey(found.credentials)) as {
				client_id?: string;
				client_secret?: string;
			};
			if (
				parsed.client_id &&
				parsed.client_secret &&
				accepts(parsed.client_id)
			) {
				return {
					clientId: parsed.client_id,
					clientSecret: parsed.client_secret,
				};
			}
		} catch {
			// An unreadable app row is no client; try the next scope.
		}
	}
	return null;
}
