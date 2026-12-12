/**
 * A credential-manager credential, resolved as the caller and probed against
 * one repository before anything binds it (ADR-026). Shared by choosing a
 * credential for a connected repository (`setCredential`) and by connecting
 * a new repository with a saved one (`connect`).
 *
 * Azure DevOps runs with a saved PAT only: its repository reads send the
 * token as Basic auth, which an OAuth access token is not.
 */

import { ORPCError } from "@orpc/client";
import { verifyRepositoryAccess } from "@repo/connectors";
import type { CredentialActor } from "@repo/database";
import {
	type ResolvedCredential,
	resolveCredential,
} from "@repo/integrations/credential-manager";
import { REPOSITORY_CREDENTIAL_KINDS } from "@repo/integrations/repo-auth";

/** Kinds an Azure DevOps repository can run with. */
const AZURE_DEVOPS_CREDENTIAL_KINDS = ["PAT"] as const;

/** Kinds a Bitbucket Cloud repository can run with (email + API token). */
const BITBUCKET_CREDENTIAL_KINDS = ["BASIC"] as const;

const ACCESS_MESSAGES: Record<string, string> = {
	unauthorized:
		"The provider rejected this credential. Choose another one or reconnect it in the credential manager.",
	forbidden:
		"This credential cannot read the repository. Grant it access to the repository, or choose another one.",
	"not-found":
		"This credential cannot see the repository. Grant it access to the repository, or choose another one.",
	unreachable: "The provider could not be reached. Try again in a moment.",
};

type SavedCredentialProvider =
	| "GITHUB"
	| "GITLAB"
	| "AZURE_DEVOPS"
	| "BITBUCKET";

/**
 * Resolve a saved credential as the caller, refusing one the caller may not
 * use or one of the wrong kind for the provider. Nothing is probed: the pull
 * request review's posting credential may be scoped to comment threads only
 * and so cannot read the repository it posts to.
 */
export async function resolveSavedCredentialAsCaller(input: {
	credentialId: string;
	actor: CredentialActor;
	provider: SavedCredentialProvider;
}): Promise<ResolvedCredential> {
	const kinds =
		input.provider === "AZURE_DEVOPS"
			? AZURE_DEVOPS_CREDENTIAL_KINDS
			: input.provider === "BITBUCKET"
				? BITBUCKET_CREDENTIAL_KINDS
				: REPOSITORY_CREDENTIAL_KINDS;
	const origin =
		input.provider === "GITLAB"
			? "https://gitlab.com"
			: input.provider === "BITBUCKET"
				? "https://bitbucket.org"
				: undefined;
	const resolved = await resolveCredential({
		credentialId: input.credentialId,
		actor: { type: "user", ...input.actor },
		requirement: {
			provider: input.provider,
			kinds,
			// The repository reads go to gitlab.com / bitbucket.org only: a
			// credential for another instance must not have its token sent there.
			...(origin ? { origin } : {}),
		},
	});
	if (!resolved.ok) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				resolved.failure.code === "needs-reauth"
					? "This credential needs to be reconnected in the credential manager."
					: "This credential cannot be used for this repository.",
		});
	}
	if (input.provider === "BITBUCKET" && !resolved.value.username?.trim()) {
		throw new ORPCError("BAD_REQUEST", {
			message:
				"This Bitbucket credential is missing an Atlassian account email.",
		});
	}
	return resolved.value;
}

export async function resolveSavedCredentialForRepository(input: {
	credentialId: string;
	actor: CredentialActor;
	provider: SavedCredentialProvider;
	repositoryUrl: string;
	owner: string;
	repo: string;
}): Promise<ResolvedCredential> {
	const resolved = await resolveSavedCredentialAsCaller(input);
	const access = await verifyRepositoryAccess({
		provider: input.provider,
		token: resolved.token,
		repositoryUrl: input.repositoryUrl,
		owner: input.owner,
		repo: input.repo,
		...(input.provider === "AZURE_DEVOPS"
			? { azureOrganization: input.owner }
			: {}),
		...(input.provider === "BITBUCKET"
			? { email: resolved.username?.trim() }
			: {}),
		gitlabAuth:
			resolved.credential.kind === "PAT" ? "private-token" : "bearer",
	});
	if (access.outcome !== "accessible") {
		throw new ORPCError("BAD_REQUEST", {
			message:
				ACCESS_MESSAGES[access.outcome] ??
				"This credential cannot read the repository.",
		});
	}
	return resolved;
}
