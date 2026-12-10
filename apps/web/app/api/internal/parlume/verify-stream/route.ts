import { buildParlumePageUrl, db } from "@repo/database";
import {
	PARLUME_APPROVER_FALLBACK_NAME,
	PARLUME_JOIN_NOTICE_SPOKEN,
	parlumeJoinNoticeText,
} from "@repo/utils/parlume-join-notice";
import { parlumeModeAllows } from "@repo/utils/parlume-mode";
import { after, type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isParlumeServiceRequestAuthorized, sessionTokenDigest } from "../lib";

const bodySchema = z.object({
	sessionId: z.string().min(1).max(128),
	streamToken: z.string().min(32).max(256),
	botId: z.string().min(1).max(256),
});

export async function POST(request: NextRequest) {
	if (
		!isParlumeServiceRequestAuthorized(
			request.headers.get("X-Agent-Service-Token"),
		)
	) {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}
	const parsed = bodySchema.safeParse(await request.json());
	if (!parsed.success) {
		return NextResponse.json({ error: "Invalid request" }, { status: 400 });
	}
	const session = await db.parlumeMeetingSession.findUnique({
		where: { id: parsed.data.sessionId },
		select: {
			id: true,
			providerBotId: true,
			streamTokenDigest: true,
			status: true,
			hardStopAt: true,
			mode: true,
			suggestionsEnabled: true,
			suggestionAudience: true,
			userId: true,
			organizationId: true,
			projectId: true,
			toolsReadOnly: true,
			linkedMeetingId: true,
			channelChatStatus: true,
			externalInvitees: true,
		},
	});
	if (
		!session ||
		session.streamTokenDigest !==
			sessionTokenDigest(parsed.data.streamToken)
	) {
		return NextResponse.json({ error: "Invalid stream" }, { status: 401 });
	}
	if (session.status === "PENDING" && !session.providerBotId) {
		return NextResponse.json({ pending: true }, { status: 202 });
	}
	if (
		session.providerBotId !== parsed.data.botId ||
		(session.status !== "JOINING" &&
			session.status !== "ACTIVE" &&
			session.status !== "LEAVING" &&
			session.status !== "STOP_FAILED")
	) {
		return NextResponse.json({ error: "Invalid stream" }, { status: 401 });
	}
	// Each authenticated stream receives a durable generation. A close can only
	// mark this same generation closed, so a reconnect cannot be finalized by an
	// earlier socket after any Durable Object await.
	const [verified] = await db.parlumeMeetingSession.updateManyAndReturn({
		where: {
			id: session.id,
			providerBotId: parsed.data.botId,
			status: session.status,
		},
		data: {
			...(session.status === "JOINING"
				? { status: "ACTIVE", joinedAt: new Date() }
				: {}),
			streamClosedAt: null,
			streamGeneration: { increment: 1 },
		},
		select: { streamGeneration: true },
	});
	if (!verified) {
		return NextResponse.json({ error: "Invalid stream" }, { status: 401 });
	}
	if (
		(session.status === "JOINING" || session.status === "ACTIVE") &&
		session.channelChatStatus &&
		session.channelChatStatus !== "ATTENDEE" &&
		session.hardStopAt
	) {
		const hardStopAt = session.hardStopAt.toISOString();
		after(async () => {
			const { startParlumeChannelChat } = await import(
				"../channel-chat/start"
			);
			await startParlumeChannelChat({
				sessionId: session.id,
				organizationId: session.organizationId,
				hardStopAt,
			});
		});
	}
	// The bot has just been admitted: warm what its first question will need
	// once this response is on its way. A reconnect of the same meeting does
	// not repeat it. A meeting Parlume only keeps notes in asks no questions,
	// and gets no recap.
	if (session.status === "JOINING") {
		const origin = request.nextUrl.origin;
		const { id, userId, organizationId, projectId, toolsReadOnly } =
			session;
		// Loaded here so the Temporal client stays out of this route's
		// start-up, which every reconnect pays.
		if (parlumeModeAllows(session.mode, "warmup")) {
			after(async () => {
				const { warmParlumeRuntime } = await import("../warm");
				await warmParlumeRuntime({
					origin,
					session: {
						id,
						userId,
						organizationId,
						projectId,
						toolsReadOnly,
					},
				});
			});
		}
		// A meeting of a linked series opens with one "Since last time" post.
		if (
			parlumeModeAllows(session.mode, "suggestions") &&
			session.linkedMeetingId &&
			(!session.channelChatStatus ||
				session.channelChatStatus === "ATTENDEE")
		) {
			after(async () => {
				const { startParlumeRecap } = await import("../recap");
				await startParlumeRecap(id);
			});
		}
	}
	const pageUrl = await buildParlumePageUrl(session);
	// A session Parlume rejoined after a participant was allowed says in its
	// join notice who allowed whom. Both names were stored fit to print.
	const allowances = await db.parlumeAttendeeAllowance.findMany({
		where: { sessionId: session.id, grantedAt: { not: null } },
		orderBy: { grantedAt: "asc" },
		select: { participantName: true, grantedByName: true },
	});
	return NextResponse.json({
		valid: true,
		hardStopAt: session.hardStopAt,
		streamGeneration: verified.streamGeneration,
		// What Parlume does in the meeting, fixed when it joined. The routes
		// it calls refuse whatever the mode leaves out.
		mode: session.mode,
		suggestionsEnabled:
			session.suggestionsEnabled &&
			parlumeModeAllows(session.mode, "suggestions"),
		suggestionAudience: session.suggestionAudience,
		// The bridge posts it once, when the bot is first admitted.
		joinNotice: {
			text: parlumeJoinNoticeText(
				pageUrl,
				allowances.map((allowance) => ({
					approver:
						allowance.grantedByName ??
						PARLUME_APPROVER_FALLBACK_NAME,
					participant: allowance.participantName,
				})),
			),
			spoken: PARLUME_JOIN_NOTICE_SPOKEN,
		},
		// An invitee from outside the organization counts as a guest in the
		// meeting from the start.
		externalInvitees: session.externalInvitees,
		// The participant callback checks everyone who joins: the bridge holds
		// its answers until someone is confirmed and while anyone is checked.
		checksAttendees: true,
		// The session's Parlume page. A suggestion posted in the meeting links
		// to it with `?suggestion=<tag>`, where a member can have it said.
		pageUrl,
	});
}
