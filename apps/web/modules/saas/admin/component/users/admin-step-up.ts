/**
 * Client half of the Tier-1 admin step-up gate
 * (`@repo/auth`'s `lib/admin-step-up.ts`, SOC 2 CC6.1).
 *
 * In observe mode the server never refuses, so this helper is inert: the
 * first attempt's result passes straight through. Once the deployment
 * flips to enforce, an enrolled admin whose grant is missing or stale
 * gets `STEP_UP_REQUIRED` — this helper prompts for the current
 * two-factor code, verifies it through the existing two-factor client
 * (which mints a fresh grant server-side), and retries the action ONCE.
 * An admin with no active factor gets `ADMIN_TWO_FACTOR_REQUIRED` and
 * is handed to {@link AdminStepUpDeps.onTwoFactorRequired} (enrolment)
 * instead of a prompt that could never succeed.
 *
 * The prompt is injected by the caller; the admin user list supplies the
 * `AdminStepUpDialog` (TOTP or backup code), so this helper stays
 * presentation-free and unit-testable.
 */

/**
 * The error code on a Better Auth client result, wherever the client
 * happens to carry it: `error.code` on the standard shape, or
 * `error.body.code` in the flows that nest it (mirrors the defensive
 * read in the settings two-factor block).
 */
export function getAdminStepUpErrorCode(error: unknown): string | undefined {
	if (typeof error !== "object" || error === null) {
		return undefined;
	}
	const e = error as { code?: unknown; body?: { code?: unknown } };
	if (typeof e.code === "string") {
		return e.code;
	}
	return typeof e.body?.code === "string" ? e.body.code : undefined;
}

export interface AdminStepUpDeps {
	/** Ask the user for their current two-factor code; null/empty cancels. */
	promptForCode: () => string | null | Promise<string | null>;
	/** Verify the entered code through the existing two-factor client. */
	verifyCode: (code: string) => Promise<{ error: unknown }>;
	/** The caller has no active factor: send them to enrolment. */
	onTwoFactorRequired: () => void;
}

/**
 * Run an admin action once, applying the step-up contract on refusal:
 * enrolment routing for `ADMIN_TWO_FACTOR_REQUIRED`, one prompt +
 * verify + retry for `STEP_UP_REQUIRED`, untouched pass-through for
 * every other outcome (successes included). A failed verification
 * returns the VERIFY error (the actionable one — wrong code, locked
 * account), never a retry on an unminted grant.
 */
export async function withAdminStepUpRetry<
	T extends {
		error: { code?: unknown; body?: { code?: unknown } } | null | undefined;
	},
>(attempt: () => Promise<T>, deps: AdminStepUpDeps): Promise<T> {
	const first = await attempt();
	const code = getAdminStepUpErrorCode(first.error);

	// Literal codes, matching the settings two-factor block's
	// convention: the canonical spellings are type-only on the client
	// surface (`AuthClientErrorCodes`), with no runtime const to import.
	if (code === "ADMIN_TWO_FACTOR_REQUIRED") {
		deps.onTwoFactorRequired();
		return first;
	}
	if (code !== "STEP_UP_REQUIRED") {
		return first;
	}

	const entered = await deps.promptForCode();
	const enteredCode = entered?.trim() ?? "";
	if (!enteredCode) {
		return first;
	}

	const verification = await deps.verifyCode(enteredCode);
	if (verification.error) {
		return {
			...first,
			error: verification.error,
		} as T;
	}

	return attempt();
}
