import {
	type FocusTexts,
	type InboxDuplicateVerdict,
	PAIR_FOCUS_KINDS,
	type PairFocusKind,
} from "@repo/database";

export interface ProposalDuplicateRecommendation {
	action: "retain" | "merge";
	/** The recommendation is relative to the item whose match is on screen. */
	foundation: "item" | "match";
	rationale: string;
}

const DETAIL_LABELS: Record<PairFocusKind, string> = {
	scope: "a scope section",
	acceptance_criteria: "acceptance criteria",
};

/** Use only the requirement sections read for this pair's current verdict. */
export function recommendProposalDuplicate({
	linkType,
	item,
	counterpart,
	isRoadmapMatch,
}: {
	linkType: InboxDuplicateVerdict["linkType"];
	item: FocusTexts | null;
	counterpart: FocusTexts | null;
	isRoadmapMatch: boolean;
}): ProposalDuplicateRecommendation | undefined {
	// An overlap alone leaves the items' compatibility for the reviewer.
	if (linkType !== "DUPLICATE" || !item || !counterpart) {
		return undefined;
	}

	const shared = PAIR_FOCUS_KINDS.filter(
		(kind) => item[kind] && counterpart[kind],
	);
	if (shared.some((kind) => item[kind] !== counterpart[kind])) {
		return undefined;
	}

	const itemDetails = PAIR_FOCUS_KINDS.filter(
		(kind) => item[kind] && !counterpart[kind],
	);
	const matchDetails = PAIR_FOCUS_KINDS.filter(
		(kind) => counterpart[kind] && !item[kind],
	);
	const itemHasMore = itemDetails.length > 0;
	const matchHasMore = matchDetails.length > 0;

	if (itemHasMore && matchHasMore) {
		const foundation =
			isRoadmapMatch || matchDetails.includes("acceptance_criteria")
				? "match"
				: "item";
		const basis = isRoadmapMatch
			? "The existing roadmap ticket provides the foundation."
			: "The acceptance criteria give reviewers a way to check the merged work.";
		return {
			action: "merge",
			foundation,
			rationale: `This item contributes ${itemDetails.map((kind) => DETAIL_LABELS[kind]).join(" and ")}. The matched candidate contributes ${matchDetails.map((kind) => DETAIL_LABELS[kind]).join(" and ")}. ${basis}`,
		};
	}

	if (isRoadmapMatch && !itemHasMore && !matchHasMore && shared.length > 0) {
		return {
			action: "retain",
			foundation: "match",
			rationale:
				"The matched ticket is already on the roadmap, and both candidates contain the same requirement sections in this comparison.",
		};
	}

	if (itemHasMore === matchHasMore || (isRoadmapMatch && itemHasMore)) {
		return undefined;
	}
	const foundation = itemHasMore ? "item" : "match";
	const candidate = itemHasMore ? "This item" : "The matched candidate";
	const details = itemHasMore ? itemDetails : matchDetails;
	return {
		action: "retain",
		foundation,
		rationale: `${candidate} adds ${details.map((kind) => DETAIL_LABELS[kind]).join(" and ")} in the compared text.`,
	};
}
