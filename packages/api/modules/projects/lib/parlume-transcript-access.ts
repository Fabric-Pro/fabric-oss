import { db, type Prisma } from "@repo/database";
import {
	Permissions,
	userHasProjectPermission,
} from "../../../orpc/procedures";

/**
 * Who may read what a Parlume meeting said (its segments and transcript):
 * the people who were in the meeting. They are the session's verified
 * attendees (`attendeeUserIds`), the participants Fabric matched to a Fabric
 * account that reads the project when they joined, and they read it only
 * while they still read the project. Nobody else does, whatever their role:
 * neither the person who invited Parlume nor a project manager unless they
 * were there, nor someone the calendar invitation named who did not join. A
 * participant Fabric could not match, and everyone in a Teams channel
 * meeting, where Fabric checks no one, is no verified attendee. The same
 * rule holds for a confidential meeting.
 *
 * Deleting is a separate right (`canDeleteParlumeSession`): the inviter and
 * the project's managers, the holders of PROJECT_MEMBERS_MANAGE, the
 * permission that invites and removes Parlume. Other project readers see the
 * session, its status and its notes.
 */
export function managesParlumeTranscripts(input: {
	projectId: string;
	userId: string;
}): Promise<boolean> {
	return userHasProjectPermission({
		userId: input.userId,
		projectId: input.projectId,
		permission: Permissions.PROJECT_MEMBERS_MANAGE,
	});
}

/** The inviter and the project's managers: they may delete what it said. */
export async function canDeleteParlumeSession(input: {
	projectId: string;
	userId: string;
	inviterId: string;
}): Promise<boolean> {
	return (
		input.userId === input.inviterId ||
		(await managesParlumeTranscripts(input))
	);
}

/** Whether this reader was in the meeting and still reads the project. */
export async function canReadParlumeTranscript(
	input: { projectId: string; userId: string; attendeeUserIds: string[] },
	client?: Prisma.TransactionClient,
): Promise<boolean> {
	if (!input.attendeeUserIds.includes(input.userId)) {
		return false;
	}
	const permission = {
		userId: input.userId,
		projectId: input.projectId,
		permission: Permissions.PROJECT_READ,
	};
	return client
		? userHasProjectPermission(permission, client)
		: userHasProjectPermission(permission);
}

/** `deleted` once the transcript's text is gone, `withheld` from a reader who may not read it. */
export type ParlumeTranscriptAccess = "readable" | "withheld" | "deleted";

export const PARLUME_TRANSCRIPT_WITHHELD =
	"Only the people who were in this meeting can read its transcript. Unless the meeting is confidential, its notes are on the Parlume page.";

/** What the transcript page says in place of a transcript this reader cannot see. */
export function parlumeTranscriptNotice(
	access: ParlumeTranscriptAccess | null,
): string | null {
	switch (access) {
		case null:
		case "readable":
			return null;
		case "withheld":
			return PARLUME_TRANSCRIPT_WITHHELD;
		case "deleted":
			return "This meeting's transcript was deleted. Its notes are on the Parlume page.";
		default: {
			const unreachable: never = access;
			return unreachable;
		}
	}
}

/** Null when the context is not a Parlume transcript. */
export async function resolveParlumeTranscriptAccess(input: {
	projectId: string;
	userId: string;
	contextId: string;
}): Promise<ParlumeTranscriptAccess | null> {
	const session = await db.parlumeMeetingSession.findFirst({
		where: {
			projectId: input.projectId,
			transcriptContextId: input.contextId,
		},
		select: { transcriptDeletedAt: true, attendeeUserIds: true },
	});
	if (!session) {
		return null;
	}
	if (session.transcriptDeletedAt) {
		return "deleted";
	}
	return (await canReadParlumeTranscript({
		projectId: input.projectId,
		userId: input.userId,
		attendeeUserIds: session.attendeeUserIds,
	}))
		? "readable"
		: "withheld";
}

/**
 * The ids of the project's Parlume transcripts this user may not read: those
 * of every meeting they were not in. A caller has already checked that the
 * user reads the project.
 */
export async function withheldParlumeTranscriptIds(
	input: {
		projectId: string;
		userId: string;
	},
	client: Prisma.TransactionClient = db,
): Promise<Set<string>> {
	const sessions = await client.parlumeMeetingSession.findMany({
		where: {
			projectId: input.projectId,
			transcriptContextId: { not: null },
			NOT: { attendeeUserIds: { has: input.userId } },
		},
		select: { transcriptContextId: true },
	});
	return new Set(
		sessions.flatMap((session) =>
			session.transcriptContextId ? [session.transcriptContextId] : [],
		),
	);
}

/** The project's contexts without the Parlume transcripts this user may not read. */
export async function withoutWithheldParlumeTranscripts<
	Context extends { id: string },
>(
	contexts: Context[],
	input: { projectId: string; userId: string },
): Promise<Context[]> {
	const withheld = await withheldParlumeTranscriptIds(input);
	return contexts.filter((context) => !withheld.has(context.id));
}
