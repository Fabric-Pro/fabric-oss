/**
 * Asks a credential's provider, right now, whether it still accepts the
 * stored secret. One cheap read-only "who am I" call per provider; the secret
 * is only sent to that provider and never logged or put in a message.
 */
import { readGitHubTokenAccount } from "@repo/connectors";
import type { CredentialMetadata, CredentialSecret } from "@repo/database";
import { safeFetchOutbound } from "@repo/utils/url-security";
import { isGitHubDotComOrigin } from "./github-token-check";

export type CredentialCheck =
	| { outcome: "valid"; account: string | null }
	| { outcome: "rejected"; message: string }
	| { outcome: "unreachable"; message: string }
	| { outcome: "unsupported"; message: string };

const CHECK_TIMEOUT_MS = 10_000;

function tokenOf(secret: CredentialSecret): string | null {
	const value = secret.token ?? secret.accessToken;
	return typeof value === "string" && value.length > 0 ? value : null;
}

function trimOrigin(origin: string): string {
	return origin.replace(/\/+$/, "");
}

async function readLogin(
	response: Response,
	field: string,
): Promise<string | null> {
	try {
		const body = (await response.json()) as Record<string, unknown>;
		const value = body[field];
		return typeof value === "string" && value ? value : null;
	} catch {
		return null;
	}
}

function answer(status: number, providerName: string): CredentialCheck | null {
	if (status === 401 || status === 403) {
		return {
			outcome: "rejected",
			message: `${providerName} rejected the stored secret (${status}). Update it or reconnect.`,
		};
	}
	return null;
}

async function checkGitHub(
	credential: CredentialMetadata,
	token: string,
): Promise<CredentialCheck> {
	if (isGitHubDotComOrigin(credential.origin)) {
		const account = await readGitHubTokenAccount({
			pat: token,
			signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
		});
		if (account.ok) {
			return { outcome: "valid", account: account.login };
		}
		return (
			answer(account.status ?? 0, "GitHub") ?? {
				outcome: "unreachable",
				message: "GitHub did not answer the check. Try again later.",
			}
		);
	}
	const response = await safeFetchOutbound(
		`${trimOrigin(credential.origin)}/api/v3/user`,
		{
			headers: {
				Authorization: `Bearer ${token}`,
				Accept: "application/vnd.github+json",
			},
			signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
		},
	);
	if (response.ok) {
		return {
			outcome: "valid",
			account: await readLogin(response, "login"),
		};
	}
	return (
		answer(response.status, "GitHub") ?? {
			outcome: "unreachable",
			message: `GitHub answered ${response.status}. Try again later.`,
		}
	);
}

async function checkGitLab(
	credential: CredentialMetadata,
	token: string,
): Promise<CredentialCheck> {
	const headers: Record<string, string> =
		credential.kind === "OAUTH"
			? { Authorization: `Bearer ${token}` }
			: { "PRIVATE-TOKEN": token };
	const response = await safeFetchOutbound(
		`${trimOrigin(credential.origin)}/api/v4/user`,
		{ headers, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) },
	);
	if (response.ok) {
		return {
			outcome: "valid",
			account: await readLogin(response, "username"),
		};
	}
	return (
		answer(response.status, "GitLab") ?? {
			outcome: "unreachable",
			message: `GitLab answered ${response.status}. Try again later.`,
		}
	);
}

async function checkAzureDevOps(token: string): Promise<CredentialCheck> {
	const response = await safeFetchOutbound(
		"https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1",
		{
			headers: {
				Authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}`,
			},
			signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
		},
	);
	if (response.ok) {
		return {
			outcome: "valid",
			account: await readLogin(response, "emailAddress"),
		};
	}
	return (
		answer(response.status, "Azure DevOps") ?? {
			outcome: "unreachable",
			message: `Azure DevOps answered ${response.status}. Try again later.`,
		}
	);
}

/** Check one credential against its provider. Never throws for an answer. */
export async function checkCredentialWithProvider(
	credential: CredentialMetadata,
	secret: CredentialSecret | null,
): Promise<CredentialCheck> {
	const token = secret ? tokenOf(secret) : null;
	if (!token) {
		return {
			outcome: "unsupported",
			message: "This credential has no stored token Fabric can check.",
		};
	}
	try {
		switch (credential.provider) {
			case "GITHUB":
				return await checkGitHub(credential, token);
			case "GITLAB":
				return await checkGitLab(credential, token);
			case "AZURE_DEVOPS":
				return await checkAzureDevOps(token);
			default:
				return {
					outcome: "unsupported",
					message: "Fabric can't check this kind of credential yet.",
				};
		}
	} catch {
		return {
			outcome: "unreachable",
			message: "The provider could not be reached. Try again later.",
		};
	}
}
