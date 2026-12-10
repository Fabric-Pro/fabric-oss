import { db, type Prisma } from "@repo/database";
import { Permissions } from "@repo/permissions";
import { z } from "zod";
import { userHasProjectPermission } from "../../../orpc/middleware/require-permission";

/** The name printed for a participant whose display name leaves nothing fit to print. */
export const PARLUME_PARTICIPANT_FALLBACK_NAME = "a participant";

const MAX_NAME_CHARS = 80;
const SCHEME_OR_ADDRESS = /:\/\/|@/;
// Ideographic and halfwidth full stops read as dots in a link.
const FULL_STOPS = /[。｡]/g;
// Brackets and quotes can wrap a link inside one word: "[x](example.com)".
const WRAPPERS = /[()[\]{}<>"'`“”‘’«»]+/;
const EDGE_PUNCTUATION = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu;
// A dotted host such as "www.example.com/path". Its ending is letters in
// one case, as a domain's is, so "Dr.Smith" stays a name.
const HOST =
	/^[^\s.]+(?:\.[^\s.]+)*\.(?:[a-z]{2,63}|[A-Z]{2,63})(?:[/:?#]\S*)?$/;

const INVITATION_PREFIX = "invitation:";
const ALLOWANCE_PREFIX = "allowance:";

/**
 * Why Parlume may answer in front of a participant. A project reader, by
 * their Fabric account. Two exceptions hold for Parlume's meeting checks
 * only, and give no Fabric access: a valid pending invitation to the
 * project, matched to the participant's verified address, and an allowance
 * a project editor in the meeting gave that one participant for one session.
 * Neither makes the participant a verified attendee: they read no
 * transcript, ask no lookup and see no confidential discussion.
 */
export type ParlumeStanding =
	| { kind: "reader"; userId: string }
	| {
			kind: "invitation";
			invitationId: string;
			/**
			 * Their Fabric account when they had one: the access it gains
			 * keeps them standing once the invitation is gone.
			 */
			userId: string | null;
	  }
	| { kind: "allowance"; allowanceId: string };

/**
 * The key the bridge keeps for a confirmed participant and sends back with
 * each turn. A reader's is their Fabric account id, as it always was; an
 * exception's is prefixed, and Fabric user ids hold no colon.
 */
export function parlumeStandingKey(standing: ParlumeStanding): string {
	switch (standing.kind) {
		case "reader":
			return standing.userId;
		case "invitation":
			return standing.userId
				? `${INVITATION_PREFIX}${standing.invitationId}:${standing.userId}`
				: `${INVITATION_PREFIX}${standing.invitationId}`;
		case "allowance":
			return `${ALLOWANCE_PREFIX}${standing.allowanceId}`;
		default: {
			const unreachable: never = standing;
			return unreachable;
		}
	}
}

/** The standing a key names, or null for a key Fabric never issued. */
export function parseParlumeStandingKey(key: string): ParlumeStanding | null {
	if (key.startsWith(INVITATION_PREFIX)) {
		const [invitationId, userId, ...rest] = key
			.slice(INVITATION_PREFIX.length)
			.split(":");
		return invitationId && userId !== "" && !rest.length
			? { kind: "invitation", invitationId, userId: userId ?? null }
			: null;
	}
	if (key.startsWith(ALLOWANCE_PREFIX)) {
		const allowanceId = key.slice(ALLOWANCE_PREFIX.length);
		return allowanceId ? { kind: "allowance", allowanceId } : null;
	}
	return key && !key.includes(":") ? { kind: "reader", userId: key } : null;
}

/** Whether this Fabric account may read the project Parlume answers for. */
export function mayReadParlumeProject(input: {
	userId: string;
	projectId: string;
}): Promise<boolean> {
	return userHasProjectPermission({
		...input,
		permission: Permissions.PROJECT_READ,
	});
}

/** The one test of a project invitation that still qualifies while pending. */
export function pendingParlumeInvitationWhere(
	now: Date,
): Prisma.ProjectInvitationWhereInput {
	return { status: "PENDING", expiresAt: { gt: now } };
}

/** The one test of an allowance that holds: granted and not yet expired. */
export function activeParlumeAllowanceWhere(
	now: Date,
): Prisma.ParlumeAttendeeAllowanceWhereInput {
	return { grantedAt: { not: null }, expiresAt: { gt: now } };
}

/**
 * A pending, unexpired invitation to this project for one of these
 * addresses, which Microsoft verified for the participant. A withdrawn
 * invitation is deleted, so it is never found.
 */
export async function findPendingParlumeInvitation(input: {
	projectId: string;
	emails: string[];
}): Promise<string | null> {
	const emails = [
		...new Set(input.emails.map((email) => email.trim().toLowerCase())),
	].filter(Boolean);
	if (!emails.length) {
		return null;
	}
	const invitation = await db.projectInvitation.findFirst({
		where: {
			projectId: input.projectId,
			email: { in: emails },
			...pendingParlumeInvitationWhere(new Date()),
		},
		select: { id: true },
	});
	return invitation?.id ?? null;
}

/**
 * Whether an invitation still qualifies: pending and unexpired, or accepted
 * by a verified account that now reads the project. Withdrawn (deleted),
 * declined, expired, or for another project: it does not.
 */
async function invitationStands(
	invitationId: string,
	projectId: string,
): Promise<boolean> {
	const invitation = await db.projectInvitation.findFirst({
		where: {
			id: invitationId,
			projectId,
			OR: [
				pendingParlumeInvitationWhere(new Date()),
				{ status: "ACCEPTED" },
			],
		},
		select: { email: true, status: true },
	});
	if (!invitation) {
		return false;
	}
	if (invitation.status === "PENDING") {
		return true;
	}
	const user = await db.user.findFirst({
		where: {
			emailVerified: true,
			email: { equals: invitation.email, mode: "insensitive" },
		},
		select: { id: true },
	});
	return user ? mayReadParlumeProject({ userId: user.id, projectId }) : false;
}

/**
 * Whether one key still stands for this session, and the name to print if
 * it does not. An allowance holds only for the session it was given for,
 * until it expires.
 */
async function recheckStanding(
	key: string,
	session: { id: string; projectId: string },
): Promise<{ stands: boolean; name: string | null }> {
	const standing = parseParlumeStandingKey(key);
	if (!standing) {
		return { stands: false, name: null };
	}
	switch (standing.kind) {
		case "reader": {
			if (
				await mayReadParlumeProject({
					userId: standing.userId,
					projectId: session.projectId,
				})
			) {
				return { stands: true, name: null };
			}
			const user = await db.user.findUnique({
				where: { id: standing.userId },
				select: { name: true },
			});
			return { stands: false, name: user?.name ?? null };
		}
		case "invitation":
			// A withdrawn invitation does not undo access the person has
			// on their own account.
			return {
				stands:
					(await invitationStands(
						standing.invitationId,
						session.projectId,
					)) ||
					(standing.userId !== null &&
						(await mayReadParlumeProject({
							userId: standing.userId,
							projectId: session.projectId,
						}))),
				name: null,
			};
		case "allowance": {
			const scope = {
				id: standing.allowanceId,
				sessionId: session.id,
				projectId: session.projectId,
			};
			if (
				await db.parlumeAttendeeAllowance.findFirst({
					where: {
						...scope,
						...activeParlumeAllowanceWhere(new Date()),
					},
					select: { id: true },
				})
			) {
				return { stands: true, name: null };
			}
			const lapsed = await db.parlumeAttendeeAllowance.findFirst({
				where: scope,
				select: { participantName: true },
			});
			return { stands: false, name: lapsed?.participantName ?? null };
		}
		default: {
			const unreachable: never = standing;
			return unreachable;
		}
	}
}

/**
 * Records that a participant in the meeting stands through an exception,
 * for the minute-by-minute recheck. Done in SQL so two joins at once cannot
 * drop each other's entry.
 */
export async function recordParlumeStandingException(input: {
	sessionId: string;
	participantId: string;
	key: string;
	name: string | null;
}): Promise<void> {
	await db.$executeRaw`UPDATE "parlume_meeting_session" SET "standingExceptions" = "standingExceptions" || jsonb_build_object(${input.participantId}::text, jsonb_build_object('key', ${input.key}::text, 'name', ${printableName(input.name)}::text)) WHERE "id" = ${input.sessionId}`;
}

/** The participant left, or was checked again: no exception is kept for them. */
export async function clearParlumeStandingException(input: {
	sessionId: string;
	participantId: string;
}): Promise<void> {
	await db.$executeRaw`UPDATE "parlume_meeting_session" SET "standingExceptions" = "standingExceptions" - ${input.participantId}::text WHERE "id" = ${input.sessionId}`;
}

const standingExceptionSchema = z.object({
	key: z.string().min(1),
	name: z.string(),
});

/** One participant kept for the recheck: their standing key, and their name at join, fit to print. */
export type ParlumeStandingException = z.infer<typeof standingExceptionSchema>;

/** The exceptions a session's `standingExceptions` holds; a malformed entry is skipped. */
export function parlumeStandingExceptions(
	value: unknown,
): ParlumeStandingException[] {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		return [];
	}
	return Object.values(value).flatMap((entry) => {
		const parsed = standingExceptionSchema.safeParse(entry);
		return parsed.success ? [parsed.data] : [];
	});
}

/**
 * Checked from the database alone, as each turn starts and on the bridge's
 * minute-by-minute access check: the first confirmed participant who no
 * longer stands (a reader who lost project read, a withdrawn or expired
 * invitation, an expired allowance), by key, or null while every one still
 * does.
 */
export async function findParlumeAttendeeWithoutStanding(input: {
	session: { id: string; projectId: string };
	keys: string[];
}): Promise<{ key: string; name: string | null } | null> {
	const keys = [...new Set(input.keys)];
	const results = await Promise.all(
		keys.map(async (key) => ({
			key,
			...(await recheckStanding(key, input.session)),
		})),
	);
	const lost = results.find((result) => !result.stands);
	return lost ? { key: lost.key, name: lost.name } : null;
}

/** A display name fit to print: no link or address left in it, never blank. */
export function printableName(
	name: string | null,
	fallback = PARLUME_PARTICIPANT_FALLBACK_NAME,
): string {
	const words = (name ?? "")
		.split(/\s+/)
		.filter((word) => word && !isLinkOrAddress(word));
	return words.join(" ").slice(0, MAX_NAME_CHARS).trim() || fallback;
}

function isLinkOrAddress(word: string): boolean {
	const text = word.normalize("NFKC").replace(FULL_STOPS, ".");
	if (SCHEME_OR_ADDRESS.test(text)) {
		return true;
	}
	return text.split(WRAPPERS).some(isHost);
}

function isHost(part: string): boolean {
	return HOST.test(part.replace(EDGE_PUNCTUATION, ""));
}

/** A printed name fit for a link's label: no brackets to end it early. */
function linkLabelName(printed: string): string {
	return (
		printed
			.replace(/[[\]()]/g, "")
			.replace(/\s+/g, " ")
			.trim() || PARLUME_PARTICIPANT_FALLBACK_NAME
	);
}

function unconfirmedAttendeeSentence(printed: string): string {
	return `I'm leaving to protect this project's information: I could not confirm that ${printed} can see this project in Fabric. I answer only when everyone in the meeting can.`;
}

/**
 * What Parlume says in the meeting chat before it leaves because it cannot
 * answer in front of everyone there. One plain paragraph. When Fabric made a
 * link to allow the participant for this meeting, the paragraph ends with it.
 */
export function parlumeDepartureNotice(
	cause:
		| { kind: "channel" }
		| { kind: "attendee"; name: string | null }
		| { kind: "allowable"; name: string | null; allowUrl: string },
): string {
	switch (cause.kind) {
		case "channel":
			return "I'm leaving to protect this project's information: this meeting's chat belongs to a Teams channel, and I cannot check that everyone who reads it can see this project in Fabric.";
		case "attendee":
			return unconfirmedAttendeeSentence(printableName(cause.name));
		case "allowable": {
			const printed = printableName(cause.name);
			return `${unconfirmedAttendeeSentence(printed)} A Fabric Editor or Admin of this project who is in this meeting can allow ${printed} for this meeting only: [Allow ${linkLabelName(printed)}](${cause.allowUrl})`;
		}
		default: {
			const unreachable: never = cause;
			return unreachable;
		}
	}
}
