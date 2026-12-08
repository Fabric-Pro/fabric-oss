/**
 * Investigation findings as drafting context: the approve-time drafting
 * prompt reads them, so the work item asks for the found work, not for the
 * investigation again.
 */

import {
	formatInvestigationForDrafting,
	type ProposalInvestigation,
} from "@repo/agent-types";

export { formatInvestigationForDrafting };

/** Drafting context per proposal change index, from a stored investigation. */
export function investigationDraftingContext(
	investigation: ProposalInvestigation | null,
): Map<number, string> {
	const byIndex = new Map<number, string>();
	if (!investigation || investigation.status !== "done") {
		return byIndex;
	}
	for (const change of investigation.changes) {
		byIndex.set(
			change.ref.index,
			formatInvestigationForDrafting(investigation, change),
		);
	}
	return byIndex;
}

/**
 * One proposal item's findings and score as the work item created from it
 * keeps them (`UserStory.preInvestigation`, the item at index 0), so a later
 * pre-investigation of the work item starts from what is already known.
 * Null when the item has neither.
 */
export function investigationForItem(
	investigation: ProposalInvestigation | null,
	index: number,
): ProposalInvestigation | null {
	if (!investigation || investigation.status === "running") {
		return null;
	}
	const change = investigation.changes.find((c) => c.ref.index === index);
	const assessment = investigation.assessments?.find(
		(a) => a.ref.index === index,
	);
	if (!change && !assessment) {
		return null;
	}
	return {
		status: change ? "done" : investigation.status,
		checkedAt: investigation.checkedAt,
		snapshots: investigation.snapshots,
		changes: change
			? [{ ...change, ref: { ...change.ref, index: 0 } }]
			: [],
		...(assessment
			? {
					assessments: [
						{ ...assessment, ref: { ...assessment.ref, index: 0 } },
					],
				}
			: {}),
		...(investigation.threshold !== undefined
			? { threshold: investigation.threshold }
			: {}),
	};
}
