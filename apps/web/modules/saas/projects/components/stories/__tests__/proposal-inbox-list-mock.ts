/**
 * Serves a test's proposal rows as the paged list procedure answers one
 * inbox group: only the rows of the requested statuses, only those the
 * search matches, 50 to a page, with the group's total.
 */

/** The server's page size when the caller names none. */
const PAGE_SIZE = 50;

type FixtureRow = {
	status: string;
	summary: string;
	items?: readonly { title: string; identifier: string | null }[];
};

export type ProposalInboxListInput = {
	status?: readonly string[];
	query?: string;
	cursor?: string;
};

function matches(row: FixtureRow, needle: string): boolean {
	const contains = (text: string | null) =>
		!!text && text.toLocaleLowerCase().includes(needle);
	return (
		contains(row.summary) ||
		(row.items ?? []).some(
			(item) => contains(item.title) || contains(item.identifier),
		)
	);
}

export function serveProposalInboxPage<Row extends FixtureRow>(
	rows: readonly Row[] | null | undefined,
	{ status, query, cursor }: ProposalInboxListInput,
) {
	const inGroup = (rows ?? []).filter(
		(row) => !status || status.includes(row.status),
	);
	const needle = query?.trim().toLocaleLowerCase() ?? "";
	const matched = needle
		? inGroup.filter((row) => matches(row, needle))
		: inGroup;
	const start = cursor ? Number(cursor) : 0;
	const end = start + PAGE_SIZE;
	return {
		proposals: matched.slice(start, end),
		nextCursor: end < matched.length ? String(end) : null,
		total: inGroup.length,
	};
}
