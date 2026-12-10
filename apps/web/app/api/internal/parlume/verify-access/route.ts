import {
	findParlumeAttendeeWithoutStanding,
	parlumeDepartureNotice,
	parlumeStandingExceptions,
} from "@repo/api/modules/projects/lib/parlume-attendee-standing";
import { finalizeParlumeSession } from "@repo/api/modules/projects/lib/parlume-finalization";
import { requestParlumeLeave } from "@repo/api/modules/projects/lib/parlume-leave";
import { parlumeLog } from "@repo/api/modules/projects/lib/parlume-log";
import {
	db,
	getProjectAccessContext,
	isOrganizationLive,
} from "@repo/database";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isParlumeServiceRequestAuthorized } from "../lib";

const bodySchema = z.object({
	sessionId: z.string().min(1).max(128),
	botId: z.string().min(1).max(256),
	openConnections: z.number().int().min(0).optional(),
});

// The bot has left and its stream is closed, or the bridge holds no socket for
// it, so no stream-closed report can ever arrive: record the close here and
// finalize. A stream close and a terminal callback that arrive together can
// each find the other not yet recorded, and neither finalizes. The hard-stop
// watchdog stays the backstop if finalization fails now.
async function finalizeGoneBot(session: {
	id: string;
	streamGeneration: number;
	streamClosedAt: Date | null;
}): Promise<void> {
	if (!session.streamClosedAt) {
		const closed = await db.parlumeMeetingSession.updateMany({
			where: {
				id: session.id,
				status: { in: ["ACTIVE", "LEAVING"] },
				streamGeneration: session.streamGeneration,
				finalizedAt: null,
				streamClosedAt: null,
			},
			data: { streamClosedAt: new Date() },
		});
		if (closed.count === 0) {
			return;
		}
	}
	try {
		await finalizeParlumeSession(session.id, {
			expectedStreamGeneration: session.streamGeneration,
		});
	} catch (error) {
		parlumeLog("warn", "access.finalize_deferred", {
			sessionId: session.id,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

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
	const session = await db.parlumeMeetingSession.findFirst({
		where: {
			id: parsed.data.sessionId,
			providerBotId: parsed.data.botId,
			status: { in: ["ACTIVE", "LEAVING", "STOP_FAILED"] },
		},
		select: {
			id: true,
			projectId: true,
			organizationId: true,
			userId: true,
			providerBotId: true,
			status: true,
			streamGeneration: true,
			endReason: true,
			captureStoppedAt: true,
			terminalCallbackAt: true,
			streamClosedAt: true,
			standingExceptions: true,
		},
	});
	// A recorded terminal callback means the bot has already left the meeting;
	// the bridge should close its socket rather than keep capturing.
	if (!session?.providerBotId) {
		return NextResponse.json({ accepted: true, captureStopped: true });
	}
	if (session.terminalCallbackAt) {
		if (session.streamClosedAt || parsed.data.openConnections === 0) {
			await finalizeGoneBot(session);
		}
		return NextResponse.json({ accepted: true, captureStopped: true });
	}
	const access = await getProjectAccessContext(
		session.projectId,
		session.userId,
	);
	const hasAccess =
		access !== null &&
		(!access.organizationId ||
			(await isOrganizationLive(access.organizationId)));
	const leave = await decideLeave(session, hasAccess);
	if (!leave) {
		return NextResponse.json({ accepted: true, captureStopped: false });
	}
	try {
		await requestParlumeLeave({
			session: {
				id: session.id,
				providerBotId: session.providerBotId,
				streamGeneration: session.streamGeneration,
			},
			...leave,
			captureStopped: true,
		});
	} catch {
		return NextResponse.json({ error: "Retry required" }, { status: 503 });
	}
	return NextResponse.json({ accepted: true, captureStopped: true });
}

type LeaveDecision = Pick<
	Parameters<typeof requestParlumeLeave>[0],
	"reason" | "lastError" | "notice"
>;

/**
 * Why Parlume leaves now, or null while it may stay: the inviter lost access,
 * or a participant in the meeting through an exception no longer stands.
 */
async function decideLeave(
	session: {
		id: string;
		projectId: string;
		providerBotId: string | null;
		endReason: LeaveDecision["reason"] | null;
		captureStoppedAt: Date | null;
		standingExceptions: unknown;
	},
	hasAccess: boolean,
): Promise<LeaveDecision | null> {
	if (session.captureStoppedAt) {
		// The bridge's minute-by-minute retry of a leave the provider has not
		// confirmed, so keep the first reason.
		return {
			reason: session.endReason ?? "ACCESS_REVOKED",
			lastError: null,
		};
	}
	if (!hasAccess) {
		parlumeLog("warn", "access.revoked", {
			sessionId: session.id,
			botId: session.providerBotId,
		});
		return {
			reason: session.endReason ?? "ACCESS_REVOKED",
			lastError: "The inviter no longer has access to this project.",
		};
	}
	// Whoever is in the meeting through a pending invitation or an allowance
	// is checked again here, every minute and in every mode, so a withdrawn
	// invitation or an expired allowance ends Parlume's stay even where no
	// turn runs.
	const exceptions = parlumeStandingExceptions(session.standingExceptions);
	const lost = await findParlumeAttendeeWithoutStanding({
		session,
		keys: exceptions.map((exception) => exception.key),
	});
	if (!lost) {
		return null;
	}
	parlumeLog("warn", "access.exception_lapsed", {
		sessionId: session.id,
		botId: session.providerBotId,
	});
	return {
		reason: "ATTENDEE_NOT_AUTHORIZED",
		lastError: null,
		notice: parlumeDepartureNotice({
			kind: "attendee",
			// The name stored at join when the recheck finds none.
			name:
				lost.name ??
				exceptions.find((exception) => exception.key === lost.key)
					?.name ??
				null,
		}),
	};
}
