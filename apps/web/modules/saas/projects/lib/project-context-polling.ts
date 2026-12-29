import {
	CONTEXT_POLL_CAP_MS,
	FAST_POLL_MS,
	sourcePollDelay,
} from "@saas/context-sources/lib/poll-interval";
export const MAX_POLL_DURATION_MS = CONTEXT_POLL_CAP_MS;

type ContextClock = {
	createdAt?: Date | string | null;
	updatedAt?: Date | string | null;
};

export function shouldStopPolling(lastWrite: number, now: number) {
	return now - lastWrite >= MAX_POLL_DURATION_MS;
}

/** A retry restarts polling even when the original upload was days ago. */
export function pollClockMs(row: ContextClock, now: number): number {
	const clock = row.updatedAt ?? row.createdAt;
	return clock ? new Date(clock).getTime() : now;
}

/**
 * The project and wizard both fetch the full list. Follow the newest active
 * write closely, back off on long extractions and check once at the cutoff.
 */
export function projectContextPollInterval(
	rows:
		| readonly (ContextClock & { extractionStatus?: string | null })[]
		| undefined,
	now = Date.now(),
): number | false {
	let delay: number | false = false;
	for (const row of rows ?? []) {
		if (
			row.extractionStatus !== "PENDING" &&
			row.extractionStatus !== "EXTRACTING"
		) {
			continue;
		}
		const interval = sourcePollDelay(now - pollClockMs(row, now));
		if (interval === FAST_POLL_MS) {
			return interval;
		}
		if (interval !== false && (delay === false || interval < delay)) {
			delay = interval;
		}
	}
	return delay;
}
