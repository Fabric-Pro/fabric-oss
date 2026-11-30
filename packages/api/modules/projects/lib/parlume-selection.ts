/**
 * Whether a linked series is still selected for Parlume to join: its switch
 * is on, its syncing is not stopped, and the person a join runs as is the one
 * who turned the switch on. Every automatic join asks this when it is
 * planned, again under the series' lock before its session is created, and
 * once more immediately before the meeting provider is asked for a bot.
 */

/** The series fields `isParlumeSeriesSelected` reads. */
export const parlumeSeriesSelectionSelect = {
	parlumeAutoJoin: true,
	parlumeAutoJoinUserId: true,
	deactivatedAt: true,
} as const;

interface ParlumeSeriesSelection {
	parlumeAutoJoin: boolean;
	parlumeAutoJoinUserId: string | null;
	deactivatedAt: Date | null;
}

/**
 * Why an automatic join sent no bot: the series' selection was withdrawn, or
 * passed to someone else, after the join was planned.
 */
export const PARLUME_SELECTION_WITHDRAWN =
	"Parlume did not join because this series is no longer selected for it.";

export function isParlumeSeriesSelected(
	series: ParlumeSeriesSelection | null | undefined,
	userId: string,
): boolean {
	return Boolean(
		series?.parlumeAutoJoin &&
			!series.deactivatedAt &&
			series.parlumeAutoJoinUserId === userId,
	);
}
