import { db, Prisma } from "../client";
import type {
	AgentConversation,
	AgentConversationStatus,
	AgentConversationVisibility,
} from "../generated/client";
import {
	ConversationNotFoundError,
	withConversationTurnResults,
} from "./agent-conversations";
import { sharedOrchestratorTextMatches } from "./shared-orchestrator-history-search";

/**
 * Who may read a Fabric Agent session. The owner always can; every member of
 * the organization can when the owner set the session to ORGANIZATION. Only
 * the owner writes, and every writer in `agent-conversations.ts` still filters
 * on `userId`. The organization is required: there is no personal scope.
 */

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 100;
const MAX_SEARCH_LENGTH = 100;

export type AgentConversationListScope = "mine" | "shared";

export interface AgentConversationOwner {
	id: string;
	name: string;
}

export type AgentConversationForViewer = AgentConversation & {
	isOwn: boolean;
	owner: AgentConversationOwner;
};

export type AgentConversationListForViewer = Pick<
	AgentConversationForViewer,
	| "id"
	| "agentId"
	| "userId"
	| "title"
	| "pinned"
	| "status"
	| "visibility"
	| "createdAt"
	| "updatedAt"
	| "metadata"
	| "messages"
	| "isOwn"
	| "owner"
>;

export class AgentConversationCursorError extends Error {
	constructor() {
		super("The cursor is not valid");
		this.name = "AgentConversationCursorError";
	}
}

interface ListCursor {
	pinned: boolean;
	updatedAt: Date;
	id: string;
}

function assertOrganization(
	organizationId: unknown,
): asserts organizationId is string {
	if (typeof organizationId !== "string" || organizationId.length === 0) {
		throw new ConversationNotFoundError();
	}
}

function encodeCursor(row: ListCursor): string {
	return Buffer.from(
		JSON.stringify({
			p: row.pinned,
			u: row.updatedAt.toISOString(),
			i: row.id,
		}),
	).toString("base64url");
}

function decodeCursor(cursor: string): ListCursor {
	try {
		const parsed: unknown = JSON.parse(
			Buffer.from(cursor, "base64url").toString("utf8"),
		);
		if (
			parsed &&
			typeof parsed === "object" &&
			"p" in parsed &&
			"u" in parsed &&
			"i" in parsed &&
			typeof parsed.p === "boolean" &&
			typeof parsed.u === "string" &&
			typeof parsed.i === "string"
		) {
			const updatedAt = new Date(parsed.u);
			if (!Number.isNaN(updatedAt.getTime())) {
				return { pinned: parsed.p, updatedAt, id: parsed.i };
			}
		}
	} catch {
		// falls through to the error below
	}
	throw new AgentConversationCursorError();
}

/**
 * The rows after a cursor in the list order: pinned first (own list only),
 * then newest, then id.
 */
function afterCursor(
	cursor: ListCursor,
	scope: AgentConversationListScope,
): Prisma.AgentConversationWhereInput {
	const olderThanCursor: Prisma.AgentConversationWhereInput = {
		OR: [
			{ updatedAt: { lt: cursor.updatedAt } },
			{ updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
		],
	};
	if (scope === "shared") {
		return olderThanCursor;
	}
	return cursor.pinned
		? { OR: [{ pinned: false }, { pinned: true, ...olderThanCursor }] }
		: { pinned: false, ...olderThanCursor };
}

interface ListFilter {
	userId: string;
	organizationId: string;
	/** One agent's sessions; every agent's when left out. */
	agentId?: string;
	scope: AgentConversationListScope;
	search?: string;
	includeMessageContent?: boolean;
	status?: AgentConversationStatus;
}

/** Which sessions a list is over, before any paging. */
function listFilter({
	userId,
	organizationId,
	agentId,
	scope,
	search,
	status,
}: ListFilter): Prisma.AgentConversationWhereInput {
	const term = search?.trim().slice(0, MAX_SEARCH_LENGTH);
	return {
		organizationId,
		...(agentId ? { agentId } : {}),
		...(scope === "mine" ? { userId } : { visibility: "ORGANIZATION" }),
		...(status ? { status } : {}),
		...(term ? { title: { contains: term, mode: "insensitive" } } : {}),
	};
}

function messageSearchFilter(filter: ListFilter): Prisma.Sql | undefined {
	const { userId, organizationId, agentId, scope, status } = filter;
	const term = filter.search?.trim().slice(0, MAX_SEARCH_LENGTH);
	if (!filter.includeMessageContent || !term) {
		return undefined;
	}

	const visibility =
		scope === "mine"
			? Prisma.sql`c."userId" = ${userId}`
			: Prisma.sql`c.visibility = 'ORGANIZATION'`;
	const agent = agentId
		? Prisma.sql`AND c."agentId" = ${agentId}`
		: Prisma.empty;
	const state = status
		? Prisma.sql`AND c.status = ${status}::"AgentConversationStatus"`
		: Prisma.empty;

	// Search the transcript text, without matching tool data or reasoning.
	// Orchestrator can also recover an owner's question and reply from a turn
	// the browser did not save. A teammate's transcript omits that turn metadata.
	return Prisma.sql`
		c."organizationId" = ${organizationId} AND ${visibility}
		${agent} ${state}
		AND (
			strpos(lower(c.title), lower(${term})) > 0
			OR CASE
				WHEN c."userId" <> ${userId} AND c.metadata->>'mode' = 'orchestrator'
				THEN ${sharedOrchestratorTextMatches(term)}
				ELSE EXISTS (
					SELECT 1
					FROM jsonb_array_elements(
						CASE WHEN jsonb_typeof(c.messages) = 'array'
							THEN c.messages ELSE '[]'::jsonb END
					) AS message(value)
					WHERE message.value->>'role' IN ('user', 'assistant')
						AND jsonb_typeof(message.value->'id') = 'string'
						AND jsonb_typeof(message.value->'timestamp') = 'string'
						AND jsonb_typeof(message.value->'content') = 'string'
						AND strpos(lower(message.value->>'content'), lower(${term})) > 0
				)
			END
			OR (
				c."userId" = ${userId} AND c.metadata->>'mode' = 'orchestrator'
				AND EXISTS (
					SELECT 1
					FROM conversation_turn AS turn
					WHERE turn."conversationId" = c.id
						AND turn."organizationId" = c."organizationId"
						AND turn."userId" = c."userId"
						AND turn."executionId" IS NOT NULL
						AND (
							strpos(lower(turn."questionText"), lower(${term})) > 0
							OR (
								turn."terminalAt" IS NOT NULL
								AND turn.status IN ('COMPLETED', 'FAILED', 'LIMITED', 'CANCELLED')
								AND strpos(lower(turn."responseText"), lower(${term})) > 0
							)
						)
				)
			)
		)
	`;
}

function searchConversations(
	where: Prisma.Sql,
	scope: AgentConversationListScope,
	after: ListCursor | undefined,
	skip: number | undefined,
	take: number,
) {
	const own = scope === "mine";
	const pinnedOrder = own ? Prisma.sql`c.pinned DESC,` : Prisma.empty;
	const cursorPinned = own ? Prisma.sql`c.pinned,` : Prisma.empty;
	const cursorValue =
		own && after ? Prisma.sql`${after.pinned},` : Prisma.empty;
	const cursorFilter = after
		? Prisma.sql`AND (${cursorPinned} c."updatedAt", c.id)
			< (${cursorValue} ${after.updatedAt}, ${after.id})`
		: Prisma.empty;

	return db.$queryRaw<
		Array<
			Omit<AgentConversationListForViewer, "isOwn" | "owner"> & {
				user: AgentConversationOwner;
			}
		>
	>`
		SELECT c.id, c."agentId", c."userId", c.title, c.pinned,
			c.status::text, c.visibility::text, c."createdAt", c."updatedAt",
			c.metadata, c.messages, jsonb_build_object('id', u.id, 'name', u.name) AS "user"
		FROM agent_conversation AS c
		JOIN "user" AS u ON u.id = c."userId"
		WHERE ${where} ${cursorFilter}
		ORDER BY ${pinnedOrder} c."updatedAt" DESC, c.id DESC
		LIMIT ${take} OFFSET ${skip ?? 0}
	`;
}

/**
 * A page of the sessions the viewer can list: their own ("mine"), or every
 * session in the organization set to ORGANIZATION ("shared"), their own
 * included. Search can also include message text. The own list keeps pinned
 * sessions first; the shared list ignores pins, which belong to each owner. With an
 * `agentId` the list is that agent's; without one it spans every agent in the
 * organization (still the viewer's own, or the shared ones, so another
 * member's private sessions never appear).
 *
 * Pages are by cursor. `offset` is only for the public route's older clients
 * and is ignored when a cursor is given.
 */
export async function listAgentConversationsForViewer({
	cursor,
	limit,
	offset,
	...filter
}: ListFilter & {
	cursor?: string;
	limit: number;
	offset?: number;
}): Promise<{ items: AgentConversationListForViewer[]; nextCursor?: string }> {
	const { userId, organizationId, scope } = filter;
	assertOrganization(organizationId);
	const take = Math.min(
		Math.max(Math.trunc(limit) || DEFAULT_LIST_LIMIT, 1),
		MAX_LIST_LIMIT,
	);
	const after = cursor ? decodeCursor(cursor) : undefined;
	const skip = !after && offset ? Math.max(Math.trunc(offset), 0) : undefined;

	const messageFilter = messageSearchFilter(filter);
	const rows = messageFilter
		? await searchConversations(messageFilter, scope, after, skip, take + 1)
		: await db.agentConversation.findMany({
				where: {
					...listFilter(filter),
					...(after ? afterCursor(after, scope) : {}),
				},
				select: {
					id: true,
					agentId: true,
					userId: true,
					title: true,
					pinned: true,
					status: true,
					visibility: true,
					createdAt: true,
					updatedAt: true,
					metadata: true,
					messages: true,
					user: { select: { id: true, name: true } },
				},
				orderBy:
					scope === "mine"
						? [
								{ pinned: "desc" },
								{ updatedAt: "desc" },
								{ id: "desc" },
							]
						: [{ updatedAt: "desc" }, { id: "desc" }],
				...(skip ? { skip } : {}),
				take: take + 1,
			});

	const page = rows.slice(0, take);
	const last = page.at(-1);
	return {
		items: page.map(({ user, ...conversation }) => ({
			...conversation,
			isOwn: conversation.userId === userId,
			owner: user,
		})),
		...(rows.length > take && last
			? { nextCursor: encodeCursor(last) }
			: {}),
	};
}

/** How many sessions a list is over, with the same filter as the list itself. */
export async function countAgentConversationsForViewer(
	filter: ListFilter,
): Promise<number> {
	assertOrganization(filter.organizationId);
	const messageFilter = messageSearchFilter(filter);
	if (messageFilter) {
		const [result] = await db.$queryRaw<[{ count: bigint }]>`
			SELECT count(*) AS count
			FROM agent_conversation AS c
			WHERE ${messageFilter}
		`;
		return Number(result.count);
	}
	return db.agentConversation.count({ where: listFilter(filter) });
}

/**
 * A session the viewer may read: their own, or one its owner shared with the
 * organization. Null for anything else, including another organization's.
 */
export async function getAgentConversationForViewer({
	id,
	userId,
	organizationId,
}: {
	id: string;
	userId: string;
	organizationId: string;
}): Promise<AgentConversationForViewer | null> {
	assertOrganization(organizationId);
	const row = await db.agentConversation.findFirst({
		where: agentConversationViewerWhere({ id, userId, organizationId }),
		include: { user: { select: { id: true, name: true } } },
	});
	if (!row) {
		return null;
	}
	const { user, ...conversation } = row;
	return {
		...(await withConversationTurnResults(conversation)),
		isOwn: conversation.userId === userId,
		owner: user,
	};
}

/** The canonical owner-or-currently-shared predicate for conversation reads. */
export function agentConversationViewerWhere({
	id,
	userId,
	organizationId,
}: {
	id: string;
	userId: string;
	organizationId: string;
}) {
	assertOrganization(organizationId);
	return {
		id,
		organizationId,
		OR: [{ userId }, { visibility: "ORGANIZATION" as const }],
	};
}

/**
 * Sets who can read a session. Owner only: anyone else, and any session of
 * another organization, is "not found". Like any edit, it moves the session's
 * `updatedAt`, so a newly shared session leads the shared list.
 */
export async function setAgentConversationVisibility({
	id,
	userId,
	organizationId,
	visibility,
}: {
	id: string;
	userId: string;
	organizationId: string;
	visibility: AgentConversationVisibility;
}): Promise<AgentConversation> {
	assertOrganization(organizationId);
	const { count } = await db.agentConversation.updateMany({
		where: { id, userId, organizationId },
		data: { visibility },
	});
	if (count === 0) {
		throw new ConversationNotFoundError();
	}
	return db.agentConversation.findFirstOrThrow({
		where: { id, userId, organizationId },
	});
}
