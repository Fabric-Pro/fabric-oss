import { ORPCError } from "@orpc/server";
import { db, hasProjectAccess, LINKED_MEETING_SOURCE } from "@repo/database";
import type {
	ParlumeMeetingEndReason,
	ParlumeMeetingSessionStatus,
	ParlumeOperatingMode,
	ParlumeSessionTrigger,
} from "@repo/database/prisma/generated/enums";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import type { ParlumeSuggestionAudience } from "../../lib/parlume-suggestion-audience";

export interface ConfigRow {
	linkedMeetingId: string;
	subject: string | null;
	includedInDigest: boolean;
	/** Its transcripts stay out of later answers, recaps and agendas. */
	confidential: boolean;
	lastMeetingDate: Date | null;
}

/**
 * The series' latest Parlume session, manual or automatic: whether Parlume
 * attended, shown apart from whether the series is selected.
 */
interface ParlumeAttendanceSummary {
	sessionId: string;
	trigger: ParlumeSessionTrigger;
	status: ParlumeMeetingSessionStatus;
	endReason: ParlumeMeetingEndReason | null;
	/** The occurrence an automatic join was for; null for a manual invitation. */
	occurrenceStart: Date | null;
	createdAt: Date;
	/** When the bot was admitted to the meeting; null if it never was. */
	joinedAt: Date | null;
}

/** A series' Parlume auto-join switch, as the config panel shows it. */
export interface ParlumeAutoJoinState {
	/** Whether the series is selected: Parlume joins its occurrences. */
	enabled: boolean;
	/** What Parlume does in each occurrence it joins. */
	mode: ParlumeOperatingMode;
	toolsReadOnly: boolean;
	suggestionsEnabled: boolean;
	suggestionAudience: ParlumeSuggestionAudience;
	/** Who turned it on; null when off, or when their account is gone. */
	enabledBy: { id: string; name: string } | null;
	/** When they turned it on; null when off, or turned on before this was kept. */
	enabledAt: Date | null;
	error: string | null;
	errorAt: Date | null;
	/** Syncing is stopped for the series, so the scheduler skips it. */
	syncStopped: boolean;
	/** The series' latest session; null when Parlume was never asked to join it. */
	lastAttempt: ParlumeAttendanceSummary | null;
}

/** Pure mapper — unit-tested in isolation, no DB. */
export function toParlumeAutoJoinState(row: {
	deactivatedAt: Date | null;
	parlumeAutoJoin: boolean;
	parlumeAutoJoinMode: ParlumeOperatingMode;
	parlumeAutoJoinToolsReadOnly: boolean;
	parlumeAutoJoinSuggestions: boolean;
	parlumeAutoJoinSuggestionAudience: ParlumeSuggestionAudience;
	parlumeAutoJoinError: string | null;
	parlumeAutoJoinErrorAt: Date | null;
	parlumeAutoJoinUser: { id: string; name: string } | null;
	parlumeAutoJoinEnabledAt: Date | null;
	/** Newest first; only the first is read. */
	parlumeSessions: Array<{
		id: string;
		trigger: ParlumeSessionTrigger;
		status: ParlumeMeetingSessionStatus;
		endReason: ParlumeMeetingEndReason | null;
		occurrenceStart: Date | null;
		createdAt: Date;
		joinedAt: Date | null;
	}>;
}): ParlumeAutoJoinState {
	const [latest] = row.parlumeSessions;
	return {
		enabled: row.parlumeAutoJoin,
		mode: row.parlumeAutoJoinMode,
		toolsReadOnly: row.parlumeAutoJoinToolsReadOnly,
		suggestionsEnabled: row.parlumeAutoJoinSuggestions,
		suggestionAudience: row.parlumeAutoJoinSuggestionAudience,
		enabledBy: row.parlumeAutoJoin ? row.parlumeAutoJoinUser : null,
		enabledAt: row.parlumeAutoJoin ? row.parlumeAutoJoinEnabledAt : null,
		error: row.parlumeAutoJoinError,
		errorAt: row.parlumeAutoJoinErrorAt,
		syncStopped: row.deactivatedAt !== null,
		lastAttempt: latest
			? {
					sessionId: latest.id,
					trigger: latest.trigger,
					status: latest.status,
					endReason: latest.endReason,
					occurrenceStart: latest.occurrenceStart,
					createdAt: latest.createdAt,
					joinedAt: latest.joinedAt,
				}
			: null,
	};
}

/** Pure mapper — unit-tested in isolation, no DB. */
export function toConfigRows(
	linked: Array<{
		id: string;
		subject: string | null;
		includedInDigest: boolean;
		confidential: boolean;
	}>,
	lastMeetingByLinkedId: Map<string, Date>,
): ConfigRow[] {
	return linked.map((l) => ({
		linkedMeetingId: l.id,
		subject: l.subject,
		includedInDigest: l.includedInDigest,
		confidential: l.confidential,
		lastMeetingDate: lastMeetingByLinkedId.get(l.id) ?? null,
	}));
}

export const listConfigurableMeetingsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/meeting-digest/configurable",
		tags: ["Projects", "Meeting Digest"],
		summary: "List configurable meetings (one row per meeting series)",
	})
	.input(
		z.object({
			projectId: z.string(),
			organizationId: z.string().nullable().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		const user = context.user;
		const organizationId = resolveOrganizationId(
			input.organizationId,
			context.session,
		);

		const access = await hasProjectAccess(
			input.projectId,
			user.id,
			organizationId,
		);
		if (!access) {
			throw new ORPCError("FORBIDDEN", {
				message: "You do not have access to this project",
			});
		}

		const rows = await db.projectLinkedMeeting.findMany({
			where: {
				projectId: input.projectId,
				source: LINKED_MEETING_SOURCE.TEAMS,
			},
			select: {
				id: true,
				subject: true,
				includedInDigest: true,
				confidential: true,
				deactivatedAt: true,
				parlumeAutoJoin: true,
				parlumeAutoJoinMode: true,
				parlumeAutoJoinToolsReadOnly: true,
				parlumeAutoJoinSuggestions: true,
				parlumeAutoJoinSuggestionAudience: true,
				parlumeAutoJoinError: true,
				parlumeAutoJoinErrorAt: true,
				parlumeAutoJoinUser: { select: { id: true, name: true } },
				parlumeAutoJoinEnabledAt: true,
				parlumeSessions: {
					orderBy: [{ createdAt: "desc" }, { id: "desc" }],
					take: 1,
					select: {
						id: true,
						trigger: true,
						status: true,
						endReason: true,
						occurrenceStart: true,
						createdAt: true,
						joinedAt: true,
					},
				},
			},
			orderBy: { subject: "asc" },
		});

		// Latest transcript date per series (deliberately not date-filtered) so
		// the panel can show when a series last produced a meeting.
		const latest = rows.length
			? await db.projectMeetingTranscript.groupBy({
					by: ["linkedMeetingId"],
					where: { projectId: input.projectId },
					_max: { meetingDate: true },
				})
			: [];
		const lastMeetingByLinkedId = new Map<string, Date>();
		for (const g of latest) {
			if (g._max.meetingDate) {
				lastMeetingByLinkedId.set(
					g.linkedMeetingId,
					g._max.meetingDate,
				);
			}
		}

		const autoJoinById = new Map(
			rows.map((row) => [row.id, toParlumeAutoJoinState(row)]),
		);
		return {
			meetings: toConfigRows(rows, lastMeetingByLinkedId).map((row) => ({
				...row,
				parlumeAutoJoin: autoJoinById.get(row.linkedMeetingId) ?? null,
			})),
		};
	});
