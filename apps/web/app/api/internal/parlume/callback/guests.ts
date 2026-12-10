import { parlumeUnconfirmedAttendeeNotice } from "@repo/api/modules/projects/lib/parlume-allowance";
import {
	getParlumeBridgeSettings,
	sendParlumeGuestUpdates,
} from "@repo/api/modules/projects/lib/parlume-attendee";
import {
	confirmParlumeAttendee,
	isParlumeChannelMeeting,
} from "@repo/api/modules/projects/lib/parlume-attendee-access";
import {
	clearParlumeStandingException,
	parlumeDepartureNotice,
	parlumeStandingKey,
	recordParlumeStandingException,
} from "@repo/api/modules/projects/lib/parlume-attendee-standing";
import { recordParlumeAttendee } from "@repo/api/modules/projects/lib/parlume-confidential";
import { isParlumeExternalParticipant } from "@repo/api/modules/projects/lib/parlume-guests";
import { requestParlumeLeave } from "@repo/api/modules/projects/lib/parlume-leave";
import { parlumeLog } from "@repo/api/modules/projects/lib/parlume-log";
import { recordParlumeSpeakerMark } from "@repo/api/modules/projects/lib/parlume-speaker-marks";
import { db } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";

// Attendee's `participant_events.join_leave` data. Only the fields Parlume
// uses are read, each bounded.
export const participantEventSchema = z.object({
	participant_name: z.string().max(256).nullish(),
	participant_uuid: z.string().min(1).max(256),
	participant_user_uuid: z.string().max(256).nullish(),
	event_type: z.enum(["join", "leave"]),
	timestamp_ms: z.number().finite().nullish(),
});

type GuestRelay = Pick<
	Parameters<typeof sendParlumeGuestUpdates>[0],
	"updates" | "placing"
>;

/**
 * Someone joined or left the meeting. Before Fabric checks someone who joined
 * (`confirmParlumeAttendee`), the bridge is told they are being checked, so
 * Parlume says nothing while the lookup runs; then it is told the outcome.
 * Parlume does not stay in front of anyone it cannot confirm, nor in a
 * channel meeting, whose chat people outside the meeting read: the bridge
 * stops speaking at once, the chat is told why, and Parlume leaves. The first
 * external guest is also recorded on the session, which keeps the meeting on
 * the classic voice, and everyone who joined is marked a member or a guest
 * for the transcript. A failed relay asks Attendee to redeliver: a lost join
 * would leave Parlume speaking in front of someone it must not.
 */
export async function forwardParticipantEvent(
	sessionId: string,
	botId: string,
	event: z.infer<typeof participantEventSchema>,
): Promise<NextResponse> {
	const session = await db.parlumeMeetingSession.findFirst({
		where: {
			id: sessionId,
			providerBotId: botId,
			status: { in: ["JOINING", "ACTIVE", "LEAVING"] },
		},
		select: {
			id: true,
			status: true,
			projectId: true,
			organizationId: true,
			userId: true,
			providerBotId: true,
			streamGeneration: true,
			guestJoinedAt: true,
			meetingUrl: true,
			channelId: true,
			channelRootMessageId: true,
			channelChatStatus: true,
		},
	});
	const settings = getParlumeBridgeSettings();
	if (!session?.providerBotId || !settings) {
		return NextResponse.json({ accepted: true });
	}
	const participant = {
		id: event.participant_uuid,
		userId: event.participant_user_uuid ?? null,
		name: event.participant_name ?? null,
	};
	const { id } = participant;
	// The bridge ignores a check for a join seen before this participant's
	// last leave: a delivery repeated after it.
	const at = event.timestamp_ms ?? undefined;
	const relay = async (guests: GuestRelay): Promise<boolean> => {
		try {
			await sendParlumeGuestUpdates({
				settings,
				sessionId: session.id,
				...guests,
			});
			return true;
		} catch (error) {
			parlumeLog("warn", "callback.guest_forward_failed", {
				sessionId: session.id,
				botId,
				error: error instanceof Error ? error.message : String(error),
			});
			return false;
		}
	};
	const retry = () =>
		NextResponse.json(
			{ error: "Guest relay retry required" },
			{ status: 503 },
		);

	if (event.event_type === "leave") {
		parlumeLog("info", "callback.participant", {
			sessionId: session.id,
			botId,
			joined: false,
		});
		await clearParlumeStandingException({
			sessionId: session.id,
			participantId: id,
		});
		const left = await relay({
			updates: [{ id, joined: false }],
			placing: [{ id, pending: false, at }],
		});
		return left ? NextResponse.json({ accepted: true }) : retry();
	}
	const channel = isParlumeChannelMeeting(session);
	// Parlume falls silent before the lookup, which can take seconds.
	const checking: GuestRelay = {
		updates: [],
		placing: [{ id, pending: true, at }],
	};
	if (!channel && !(await relay(checking))) {
		return retry();
	}
	const standing = channel
		? null
		: await confirmParlumeAttendee({ session, participant });
	// What the bridge keeps for them and sends back with each turn.
	const key = standing ? parlumeStandingKey(standing) : null;
	// Recorded before the bridge hears of them, so a turn they ask, and the
	// confidential discussion they are present for, find them on the session.
	// Only a project reader is a verified attendee; someone admitted through
	// a pending invitation or an allowance is kept for the minute-by-minute
	// recheck instead, and reads nothing.
	if (standing?.kind === "reader") {
		await recordParlumeAttendee({
			sessionId: session.id,
			userId: standing.userId,
		});
	} else if (key) {
		await recordParlumeStandingException({
			sessionId: session.id,
			participantId: id,
			key,
			name: participant.name,
		});
	}
	// The transcript and the Parlume page mark them by the outcome the bridge
	// is told next: it takes no request from a guest. Only a project reader
	// is marked a member.
	await recordParlumeSpeakerMark({
		sessionId: session.id,
		participantId: id,
		mark: standing?.kind === "reader" ? "member" : "guest",
	});
	if (!session.guestJoinedAt && isParlumeExternalParticipant(participant)) {
		await db.parlumeMeetingSession.updateMany({
			where: { id: session.id, guestJoinedAt: null },
			data: { guestJoinedAt: new Date() },
		});
	}
	parlumeLog("info", "callback.participant", {
		sessionId: session.id,
		botId,
		joined: true,
		confirmed: standing?.kind ?? null,
	});
	// An allowed external guest is placed, not reported as a guest, so the
	// meeting does not turn notes-only for them.
	let relayed = await relay(
		key
			? {
					updates: [],
					placing: [{ id, pending: false, userId: key, at }],
				}
			: {
					updates: [{ id, joined: true }],
					placing: [{ id, pending: false, at }],
				},
	);
	if (!key && session.status !== "LEAVING") {
		try {
			await requestParlumeLeave({
				session: {
					id: session.id,
					providerBotId: session.providerBotId,
					// Someone already in the meeting is reported as the bot is
					// admitted, while its stream verifies.
					streamGeneration: null,
				},
				reason: "ATTENDEE_NOT_AUTHORIZED",
				lastError: null,
				captureStopped: true,
				// Outside a channel meeting, an editor in the meeting may
				// allow this participant for the meeting through the link the
				// notice carries.
				notice: channel
					? parlumeDepartureNotice({ kind: "channel" })
					: await parlumeUnconfirmedAttendeeNotice({
							session,
							participant,
						}),
			});
		} catch {
			relayed = false;
		}
	}
	return relayed ? NextResponse.json({ accepted: true }) : retry();
}
