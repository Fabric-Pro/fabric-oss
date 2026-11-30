import { ORPCError } from "@orpc/server";
import {
	countPendingBacklogProposals,
	listPendingBacklogProposalSearchText,
	listPendingBacklogProposals,
	type PendingBacklogProposalCursor,
	type PendingBacklogProposalStatus,
	REVIEW_INBOX_PROPOSAL_STATUSES,
} from "@repo/database";
import { z } from "zod";
import {
	summarizeProposalItems,
	toProposalInboxRows,
} from "./proposal-inbox-items";
import {
	normalizeProposalQuery,
	proposalMatchesQuery,
} from "./proposal-inbox-search";

/** Rows per review inbox page when the caller names no limit. */
const PROPOSAL_INBOX_PAGE_SIZE = 50;

/** Rows a search reads per step, without their source metadata. */
const SEARCH_SCAN_BATCH = 200;

/**
 * Input of the review inbox list procedures. A page holds at most `limit`
 * rows, newest first; pass the previous page's `nextCursor` for the next
 * one. `query` keeps only the rows the inbox search matches, read across
 * every row of the status set, not only one page.
 */
export const proposalInboxListInputSchema = z.object({
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
	status: z
		.array(
			z.enum([
				"PENDING",
				"APPROVED",
				"APPLYING",
				"APPLIED",
				"REJECTED",
				"FAILED",
				"SUPERSEDED",
				"BACKLOG",
			]),
		)
		.optional(),
	cursor: z.string().max(100).optional(),
	limit: z.number().int().min(1).max(100).optional(),
	// The inbox search box takes at most as many characters.
	query: z.string().max(200).optional(),
});

type PageParams = {
	projectId: string;
	status: readonly PendingBacklogProposalStatus[];
	cursor?: PendingBacklogProposalCursor;
	limit: number;
};

function encodeCursor(cursor: PendingBacklogProposalCursor): string {
	return `${cursor.createdAt.getTime()}:${cursor.id}`;
}

function decodeCursor(value: string): PendingBacklogProposalCursor {
	const match = /^(\d{1,15}):(.+)$/.exec(value);
	const createdAt = new Date(Number(match?.[1]));
	if (!match || Number.isNaN(createdAt.getTime())) {
		throw new ORPCError("BAD_REQUEST", { message: "Invalid cursor" });
	}
	return { createdAt, id: match[2] };
}

async function readInboxRows(
	params: Parameters<typeof listPendingBacklogProposals>[0],
) {
	return await toProposalInboxRows(await listPendingBacklogProposals(params));
}

type ProposalInboxRow = Awaited<ReturnType<typeof readInboxRows>>[number];

/** A page's rows, and its last row when more rows follow it. */
type Page = { rows: ProposalInboxRow[]; last?: ProposalInboxRow };

function toPage(rows: ProposalInboxRow[], limit: number): Page {
	const page = rows.slice(0, limit);
	return { rows: page, last: rows.length > limit ? page.at(-1) : undefined };
}

/**
 * The next `limit` rows the query matches. Each step reads a batch of rows
 * without their source metadata, keeps the rows whose summary or items
 * could match, and reads only those in full. The full row decides, since
 * its items leave out the ones already applied or rejected.
 */
async function searchRows(
	params: PageParams,
	needle: string,
): Promise<ProposalInboxRow[]> {
	const matches: ProposalInboxRow[] = [];
	let cursor = params.cursor;
	for (;;) {
		const batch = await listPendingBacklogProposalSearchText({
			...params,
			cursor,
			limit: SEARCH_SCAN_BATCH,
		});
		const candidateIds = batch
			.filter((row) =>
				proposalMatchesQuery(
					{
						summary: row.summary,
						items: summarizeProposalItems(row.proposal),
					},
					needle,
				),
			)
			.map((row) => row.id);
		if (candidateIds.length > 0) {
			const rows = await readInboxRows({
				projectId: params.projectId,
				status: params.status,
				ids: candidateIds,
				limit: candidateIds.length,
			});
			matches.push(
				...rows.filter((row) => proposalMatchesQuery(row, needle)),
			);
		}
		cursor = batch.at(-1);
		if (
			!cursor ||
			batch.length < SEARCH_SCAN_BATCH ||
			matches.length > params.limit
		) {
			return matches;
		}
	}
}

/**
 * One page of the review inbox, by default the review set (PENDING,
 * APPROVED, APPLYING, FAILED). `total` counts the whole status set, so for
 * the default set it equals the badge. `nextCursor` is null only on the
 * last page, so every counted row can be reached.
 */
export async function listProposalInboxPage(
	input: Omit<z.infer<typeof proposalInboxListInputSchema>, "organizationId">,
) {
	const params: PageParams = {
		projectId: input.projectId,
		status: input.status ?? REVIEW_INBOX_PROPOSAL_STATUSES,
		cursor:
			input.cursor === undefined ? undefined : decodeCursor(input.cursor),
		limit: input.limit ?? PROPOSAL_INBOX_PAGE_SIZE,
	};
	const needle = normalizeProposalQuery(input.query ?? "");
	const [rows, total] = await Promise.all([
		needle
			? searchRows(params, needle)
			: readInboxRows({ ...params, limit: params.limit + 1 }),
		countPendingBacklogProposals(params.projectId, params.status),
	]);
	const page = toPage(rows, params.limit);
	return {
		proposals: page.rows,
		nextCursor: page.last ? encodeCursor(page.last) : null,
		total,
	};
}
