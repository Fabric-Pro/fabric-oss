import { hasExtractionLifecycle } from "@repo/api/modules/projects/lib/extraction-lifecycle";
import {
	CONTEXT_POLL_CAP_MS,
	sourcePollDelay,
} from "@saas/context-sources/lib/poll-interval";
export const MAX_POLL_DURATION_MS = CONTEXT_POLL_CAP_MS;

type ContextClock = {
	type?: string;
	metadata?: unknown;
	contentPreview?: string | null;
	indexingExcluded?: boolean;
	embeddedAt?: Date | string | null;
	extractionError?: string | null;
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
		if (row.type && !hasExtractionLifecycle({ ...row, type: row.type })) {
			continue;
		}
		const age = now - pollClockMs(row, now);
		// A successful extraction often lands one write before search is
		// indexed. Bound the follow-up even if no embedding worker is running.
		if (
			row.extractionStatus === "COMPLETED" &&
			row.embeddedAt === null &&
			!row.indexingExcluded &&
			!row.extractionError &&
			age >= -5000 &&
			age < 60_000 &&
			row.updatedAt
		) {
			const followUp = Math.min(5_000, 60_000 - age);
			if (delay === false || followUp < delay) {
				delay = followUp;
			}
			continue;
		}
		if (
			row.extractionStatus !== "PENDING" &&
			row.extractionStatus !== "EXTRACTING"
		) {
			continue;
		}
		const interval = sourcePollDelay(age);
		if (interval !== false && (delay === false || interval < delay)) {
			delay = interval;
		}
	}
	return delay;
}
