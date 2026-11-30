import { Button } from "@ui/components/button";
import type { ProposalInboxGroup } from "./useProposalInboxGroups";

/**
 * A group heading's count: every proposal of the group on the server, so it
 * adds up to the badge. An answered search shows the matches loaded so far,
 * with "+" while more can be loaded.
 */
export function groupCountLabel(
	group: ProposalInboxGroup<unknown>,
	countMatches: boolean,
): string {
	if (!countMatches) {
		return String(group.total);
	}
	return group.hasMore ? `${group.rows.length}+` : String(group.rows.length);
}

/** Loads the group's next page; absent once every row is loaded. */
export function ProposalGroupLoadMore({
	group,
	label,
}: {
	group: ProposalInboxGroup<unknown>;
	/** What the group lists, for the button's accessible name. */
	label: string;
}) {
	if (!group.hasMore) {
		return null;
	}
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			className="w-full"
			loading={group.isLoadingMore}
			onClick={group.loadMore}
			aria-label={`Load more ${label}`}
		>
			Load more
		</Button>
	);
}
