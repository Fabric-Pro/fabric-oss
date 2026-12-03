import { ApplicationFailure } from "@temporalio/common";

/**
 * Azure DevOps rejects the stored credential itself: the identity behind it is
 * disabled in Microsoft Entra (`AadUserStateException`) or is no longer
 * authorized (`TF400813`). Every chunk and every retry fails the same way until
 * someone replaces the credential, so the poll stops instead of logging one
 * error per chunk.
 */
const CREDENTIAL_REJECTED =
	/AadUserStateException|is currently Disabled within the following Microsoft Entra tenant|TF400813/;

export function isAdoCredentialRejected(err: unknown): boolean {
	return CREDENTIAL_REJECTED.test(
		err instanceof Error ? err.message : String(err),
	);
}

export function adoCredentialRejectedFailure(err: unknown): ApplicationFailure {
	const detail = err instanceof Error ? err.message : String(err);
	return ApplicationFailure.nonRetryable(
		`Azure DevOps rejected the connection's credential. Reconnect the Azure DevOps integration with an active, authorized account. ${detail}`,
		"AdoCredentialRejected",
	);
}
