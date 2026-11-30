import { assertOAuthRefreshResponse } from "../oauth-token-shared";
import { microsoftFetch } from "./request";

export interface TokenCredentials {
	access_token: string;
	scope?: string;
	refresh_token?: string;
	expires_in?: number;
	token_type?: string;
}

// Pin the access token to Graph even if the refresh token last redeemed a
// SharePoint token for the channel-recording fallback.
const GRAPH_DEFAULT_SCOPE = "https://graph.microsoft.com/.default";

/**
 * Refresh Microsoft OAuth access token using refresh token.
 * Returns the new token response or throws if refresh fails.
 */
export async function refreshMicrosoftToken(
	refreshToken: string,
	client?: { clientId: string; clientSecret: string },
	timeoutMs?: number,
): Promise<TokenCredentials> {
	const clientId = client?.clientId ?? process.env.MICROSOFT_GRAPH_CLIENT_ID;
	const clientSecret =
		client?.clientSecret ?? process.env.MICROSOFT_GRAPH_CLIENT_SECRET;

	if (!clientId || !clientSecret) {
		throw new Error(
			"Microsoft Graph OAuth not configured. Missing MICROSOFT_GRAPH_CLIENT_ID or MICROSOFT_GRAPH_CLIENT_SECRET.",
		);
	}

	console.log("[MicrosoftTeams] Refreshing expired access token...");

	const response = await microsoftFetch(
		"https://login.microsoftonline.com/common/oauth2/v2.0/token",
		{
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				refresh_token: refreshToken,
				grant_type: "refresh_token",
				scope: GRAPH_DEFAULT_SCOPE,
			}),
		},
		{ timeoutMs },
	);

	await assertOAuthRefreshResponse(response, "Microsoft");
	const raw = await response.json();
	if (!raw?.access_token || typeof raw.access_token !== "string") {
		throw new Error(
			"Invalid token response from Microsoft: missing access_token",
		);
	}
	const tokens = raw as TokenCredentials;
	console.log("[MicrosoftTeams] Successfully refreshed access token");

	return tokens;
}
