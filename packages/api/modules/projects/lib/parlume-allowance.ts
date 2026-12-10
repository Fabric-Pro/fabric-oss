import { createHash, randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { buildParlumeAllowanceUrl, db, type Prisma } from "@repo/database";
import {
	activeParlumeAllowanceWhere,
	parlumeDepartureNotice,
	printableName,
} from "./parlume-attendee-standing";
import { parlumeLog } from "./parlume-log";

/** How long the link in a departure notice can be used. */
export const PARLUME_ALLOWANCE_LINK_TTL_MS = 30 * 60 * 1000;

/** The stored form of an allowance link's token. */
export function digestParlumeAllowanceToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

/**
 * Creates the single-use link that asks to allow one participant Parlume
 * could not confirm, for the meeting it is leaving, and returns its address.
 * The allowance is bound to the participant's exact Teams participant id and
 * holds nothing until a project editor in the meeting grants it.
 */
async function createParlumeAllowanceLink(input: {
	session: { id: string; projectId: string; organizationId: string };
	participant: { id: string; name: string | null };
}): Promise<string> {
	const token = randomBytes(32).toString("base64url");
	await db.parlumeAttendeeAllowance.create({
		data: {
			organizationId: input.session.organizationId,
			projectId: input.session.projectId,
			blockedSessionId: input.session.id,
			participantId: input.participant.id,
			participantName: printableName(input.participant.name),
			tokenDigest: digestParlumeAllowanceToken(token),
			expiresAt: new Date(Date.now() + PARLUME_ALLOWANCE_LINK_TTL_MS),
		},
		select: { id: true },
	});
	return buildParlumeAllowanceUrl({
		projectId: input.session.projectId,
		organizationId: input.session.organizationId,
		token,
	});
}

/**
 * Attaches a rejoin's allowances to its new session, in the transaction that
 * creates it. The granted allowance holds for that session until it ends.
 * Each granted allowance of the session Parlume left that is still in force
 * is copied for the new session, until the new session ends, with no link;
 * another session's allowances are never copied.
 */
export async function attachParlumeAllowances(
	tx: Prisma.TransactionClient,
	input: {
		grantedId: string;
		carryFromSessionId: string;
		sessionId: string;
		organizationId: string;
		projectId: string;
		hardStopAt: Date;
	},
): Promise<void> {
	const scope = {
		organizationId: input.organizationId,
		projectId: input.projectId,
	};
	const attached = await tx.parlumeAttendeeAllowance.updateMany({
		where: {
			...scope,
			id: input.grantedId,
			blockedSessionId: input.carryFromSessionId,
			sessionId: null,
			grantedAt: { not: null },
		},
		data: { sessionId: input.sessionId, expiresAt: input.hardStopAt },
	});
	if (attached.count === 0) {
		throw new ORPCError("CONFLICT", {
			message: "This allowance is no longer open.",
		});
	}
	const carried = await tx.parlumeAttendeeAllowance.findMany({
		where: {
			...scope,
			sessionId: input.carryFromSessionId,
			...activeParlumeAllowanceWhere(new Date()),
		},
		select: {
			blockedSessionId: true,
			participantId: true,
			participantName: true,
			grantedByUserId: true,
			grantedByName: true,
			grantedAt: true,
		},
	});
	if (carried.length > 0) {
		await tx.parlumeAttendeeAllowance.createMany({
			data: carried.map((allowance) => ({
				...scope,
				...allowance,
				sessionId: input.sessionId,
				expiresAt: input.hardStopAt,
				tokenDigest: null,
			})),
		});
	}
}

/**
 * What Parlume says as it leaves because it could not confirm a participant:
 * with a link to allow them for this meeting, or, when the link could not be
 * made, without one. Parlume leaves either way.
 */
export async function parlumeUnconfirmedAttendeeNotice(input: {
	session: { id: string; projectId: string; organizationId: string };
	participant: { id: string; name: string | null };
}): Promise<string> {
	try {
		const allowUrl = await createParlumeAllowanceLink(input);
		return parlumeDepartureNotice({
			kind: "allowable",
			name: input.participant.name,
			allowUrl,
		});
	} catch (error) {
		parlumeLog("warn", "allowance.link_failed", {
			sessionId: input.session.id,
			error: error instanceof Error ? error.message : String(error),
		});
		return parlumeDepartureNotice({
			kind: "attendee",
			name: input.participant.name,
		});
	}
}
