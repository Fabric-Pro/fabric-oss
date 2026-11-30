// Bitbucket email + token for a repo: bound credential first, else the user's Bitbucket connection.

import {
	db,
	fetchCredentialsByProvider,
	isFeatureEnabled,
} from "@repo/database";
import { type ResolveActor, resolveCredential } from "./credential-manager";

export interface BitbucketRepoCredential {
	email: string;
	token: string;
}

export interface ResolveBitbucketRepoCredentialInput {
	integrationId?: string | null;
	credentialId?: string | null;
	configuredByUserId?: string | null;
	organizationId?: string | null;
	/**
	 * Actor used when resolving `credentialId`. Request-path callers passing a
	 * client-supplied `credentialId` MUST pass `{ type: "user", ... }` so
	 * private-credential ownership is enforced; background reads of an
	 * already-bound row omit this to use `{ type: "system", organizationId }`.
	 */
	actor?: ResolveActor;
}

export async function resolveBitbucketRepoCredential(
	input: ResolveBitbucketRepoCredentialInput,
): Promise<BitbucketRepoCredential | null> {
	let organizationId = input.organizationId ?? null;
	let configuredByUserId = input.configuredByUserId ?? null;

	if (input.integrationId) {
		const row = await db.projectRepositoryIntegration.findUnique({
			where: { id: input.integrationId },
			select: {
				configuredByUserId: true,
				project: { select: { organizationId: true } },
			},
		});
		const rowOrg = row?.project.organizationId ?? null;
		if (!rowOrg || (organizationId && organizationId !== rowOrg)) {
			return null;
		}
		organizationId = rowOrg;
		configuredByUserId = row?.configuredByUserId ?? null;
	}

	if (input.credentialId) {
		// A client-supplied credentialId (no row) must carry an explicit actor.
		if (!input.integrationId && !input.actor) {
			return null;
		}
		const managerEnabled = organizationId
			? await isFeatureEnabled(
					"CREDENTIAL_MANAGER",
					organizationId,
				).catch(() => false)
			: false;
		if (!managerEnabled) {
			// A repo row bound to a saved credential does not quietly switch to
			// the user's connection when the credential manager is off.
			if (!input.actor) {
				return null;
			}
		} else {
			if (!organizationId) {
				return null;
			}
			const resolved = await resolveCredential({
				credentialId: input.credentialId,
				actor: input.actor ?? { type: "system", organizationId },
				requirement: {
					provider: "BITBUCKET",
					kinds: ["BASIC"],
					origin: "https://bitbucket.org",
				},
			}).catch(() => null);
			if (!resolved?.ok) {
				return null;
			}
			const email = resolved.value.username?.trim() ?? "";
			const token = resolved.value.token.trim();
			if (!email || !token) {
				return null;
			}
			return { email, token };
		}
	}

	if (!configuredByUserId) {
		return null;
	}

	const credentials = await fetchCredentialsByProvider(
		"BITBUCKET",
		configuredByUserId,
		organizationId ?? undefined,
	);
	const email = credentials?.BITBUCKET_EMAIL?.trim() ?? "";
	const token = credentials?.BITBUCKET_API_TOKEN?.trim() ?? "";
	if (!email || !token) {
		return null;
	}
	return { email, token };
}
