/**
 * `/verify-email` error codes that have their own text: Better Auth's, and the
 * one packages/auth/lib/email-verify-revocation.ts gives a revoked link.
 */
const VERIFICATION_ERROR_KEYS = new Map([
	["TOKEN_EXPIRED", "auth.errors.verification.tokenExpired"],
	["INVALID_TOKEN", "auth.errors.verification.invalidToken"],
	["VERIFICATION_LINK_REVOKED", "auth.errors.verification.revoked"],
	["USER_NOT_FOUND", "auth.errors.verification.userNotFound"],
	["INVALID_USER", "auth.errors.verification.unauthorized"],
	["UNAUTHORIZED", "auth.errors.verification.unauthorized"],
] as const);

/** The translation key for a verification error code, in any letter case. */
export function verificationErrorKey(code: string | undefined) {
	const keys: ReadonlyMap<
		string,
		typeof VERIFICATION_ERROR_KEYS extends Map<string, infer Key>
			? Key
			: never
	> = VERIFICATION_ERROR_KEYS;
	return (
		keys.get(code?.toUpperCase() ?? "") ??
		"auth.errors.verification.genericError"
	);
}

/**
 * `/verify-email` errors raised only after the address was marked verified,
 * while the first sign-in was being set up: Better Auth could not create the
 * session, the admin plugin refused it for a banned account, or the 2FA hook in
 * packages/auth/auth.ts could not issue its challenge.
 */
const SIGN_IN_FAILED_CODES: ReadonlySet<string> = new Set([
	"FAILED_TO_CREATE_SESSION",
	"BANNED_USER",
	"TWO_FACTOR_CHALLENGE_FAILED",
]);

/** Whether a refused `/verify-email` call had already verified the address. */
export function isVerifiedButNotSignedIn(code: string | undefined): boolean {
	return code !== undefined && SIGN_IN_FAILED_CODES.has(code);
}
