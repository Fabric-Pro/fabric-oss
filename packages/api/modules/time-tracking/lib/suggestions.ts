/**
 * What the suggestion procedures share: loading the caller's own suggestion,
 * and the wire shape of one.
 *
 * A suggestion is personal. Someone else's answers NOT_FOUND exactly as a
 * missing one does, whatever the caller's role; each procedure then checks
 * the suggestion's project like the entry procedures do.
 */

import { ORPCError } from "@orpc/server";
import {
	findTimeSuggestionForOwner,
	listLinkedMeetingSubjects,
	type TimeSuggestionRow,
} from "@repo/database";
import {
	meetingLengthSource,
	summarizeTimeEvidence,
} from "@repo/utils/time-suggestions";
import type { EffectiveTimePolicy } from "@repo/utils/time-tracking";

const SUGGESTION_NOT_FOUND_MESSAGE = "Time suggestion not found";

/** The caller's own suggestion, or NOT_FOUND. */
export async function requireOwnSuggestion(params: {
	suggestionId: string;
	userId: string;
}): Promise<TimeSuggestionRow> {
	const suggestion = await findTimeSuggestionForOwner({
		id: params.suggestionId,
		userId: params.userId,
	});
	if (!suggestion) {
		throw new ORPCError("NOT_FOUND", {
			message: SUGGESTION_NOT_FOUND_MESSAGE,
		});
	}
	return suggestion;
}

/** Linked Teams series subjects by series id, with the project of each. */
export type MeetingSubjects = ReadonlyMap<
	string,
	{ projectId: string; subject: string }
>;

/**
 * The subjects of the linked series the suggestions' meetings belong to.
 *
 * Display only: read per request from the series the project's members can
 * already read on its meetings page, returned to the suggestion's owner and
 * never stored with the suggestion, logged or given to a model.
 */
export async function loadMeetingSubjects(
	organizationId: string,
	suggestions: readonly TimeSuggestionRow[],
): Promise<MeetingSubjects> {
	const ids = new Set(
		suggestions.flatMap((suggestion) =>
			suggestion.evidence.flatMap((item) =>
				item.linkedMeetingId && meetingLengthSource(item.kind)
					? [item.linkedMeetingId]
					: [],
			),
		),
	);
	const rows = await listLinkedMeetingSubjects({
		organizationId,
		ids: [...ids],
	});
	return new Map(
		rows.map((row) => [
			row.id,
			{ projectId: row.projectId, subject: row.subject },
		]),
	);
}

/**
 * The meetings a suggestion holds, in time order: when each ran, whether its
 * length is the calendar's schedule or the meeting agent's stay, and the
 * subject of its linked series when that series is on the suggestion's own
 * project. Null when there is none: no title is invented.
 */
function suggestionMeetings(
	suggestion: TimeSuggestionRow,
	subjects: MeetingSubjects,
) {
	return suggestion.evidence.flatMap((item) => {
		const source = meetingLengthSource(item.kind);
		if (!source) {
			return [];
		}
		const series = item.linkedMeetingId
			? subjects.get(item.linkedMeetingId)
			: undefined;
		return [
			{
				source,
				title:
					series?.projectId === suggestion.projectId
						? series.subject
						: null,
				startAt: (item.startAt ?? item.occurredAt).toISOString(),
				endAt: item.endAt?.toISOString() ?? null,
			},
		];
	});
}

/**
 * A suggestion as every suggestion procedure returns it, with the policy a
 * confirmed entry on its project would be saved under now, its evidence as
 * counts and times per kind, and its meetings: never the content it came
 * from.
 */
export function serializeTimeSuggestion(
	suggestion: TimeSuggestionRow,
	policy: EffectiveTimePolicy,
	subjects: MeetingSubjects,
) {
	return {
		id: suggestion.id,
		projectId: suggestion.projectId,
		projectName: suggestion.projectName,
		workDate: suggestion.workDate,
		timezone: suggestion.timezone,
		activity: suggestion.activity,
		billable: suggestion.billable,
		durationMinutes: suggestion.durationMinutes,
		startAt: suggestion.startAt?.toISOString() ?? null,
		stopAt: suggestion.stopAt?.toISOString() ?? null,
		description: suggestion.description,
		explanation: suggestion.explanation,
		storyId: suggestion.storyId,
		storyIdentifier: suggestion.storyIdentifier,
		storyTitle: suggestion.storyTitle,
		status: suggestion.status,
		expiresAt: suggestion.expiresAt.toISOString(),
		createdAt: suggestion.createdAt.toISOString(),
		startStopRequired: policy.startStopRequired,
		defaultBillable: policy.defaultBillable,
		evidence: summarizeTimeEvidence(suggestion.evidence).map((summary) => ({
			kind: summary.kind,
			count: summary.count,
			earliestAt: summary.earliestAt.toISOString(),
			latestAt: summary.latestAt.toISOString(),
		})),
		meetings: suggestionMeetings(suggestion, subjects),
	};
}
