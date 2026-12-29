export const CONTEXT_POLL_CAP_MS = 5 * 60_000;
export const FAST_POLL_MS = 2_000;

/** Follow new uploads closely, then back off until the final status check. */
export function sourcePollDelay(ageMs: number): number | false {
	if (!Number.isFinite(ageMs) || ageMs >= CONTEXT_POLL_CAP_MS) {
		return false;
	}
	if (ageMs < 20_000) {
		return FAST_POLL_MS;
	}
	return Math.min(
		ageMs < 60_000 ? 5_000 : 10_000,
		CONTEXT_POLL_CAP_MS - ageMs,
	);
}
