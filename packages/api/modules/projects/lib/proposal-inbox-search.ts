/**
 * Proposal Inbox search: which rows a reviewer's query keeps.
 *
 * A row matches when its summary, or the title or identifier of any of its
 * items, contains the query, ignoring case. The query is literal text: it is
 * never compiled into a regular expression, so `(`, `*` or `[` match
 * themselves and matching stays linear in the row's text.
 */

export type SearchableProposal = {
	summary: string;
	items?: readonly { title: string; identifier: string | null }[];
};

/** The comparable form of a query; empty when nothing is being searched. */
export function normalizeProposalQuery(query: string): string {
	return query.trim().toLocaleLowerCase();
}

function contains(text: string | null | undefined, needle: string): boolean {
	return !!text && text.toLocaleLowerCase().includes(needle);
}

/** Whether a row matches an already-normalized, non-empty query. */
export function proposalMatchesQuery(
	proposal: SearchableProposal,
	needle: string,
): boolean {
	return (
		contains(proposal.summary, needle) ||
		(proposal.items ?? []).some(
			(item) =>
				contains(item.title, needle) ||
				contains(item.identifier, needle),
		)
	);
}
