/**
 * Synthetic Overview reads for the Fizzy #2188 portal tests. Every value is
 * made up; nothing here mirrors a real project.
 */

import type { OverviewRecommendationView } from "@repo/api/modules/projects/lib/overview/view-schema";
import type {
	OverviewDisplayState,
	OverviewItemSection,
} from "@repo/utils/project-overview";
import type { OverviewItemView, OverviewView } from "../useProjectOverview";

export const PROJECT_ID = "project-example-1";

export function makeItem(
	section: OverviewItemSection,
	label: string,
	overrides: Partial<OverviewItemView> = {},
): OverviewItemView {
	return {
		itemId: `item-${section}-${label}`.replace(/\s+/g, "-"),
		address: { section, label, ordinal: 0 },
		label,
		position: 0,
		classification: "NONE",
		horizon: section === "goals" ? "UNSPECIFIED" : null,
		origin: "EXISTING_FIELD",
		revision: 1,
		displayState: "NOT_CLASSIFIED" as OverviewDisplayState,
		pendingFlags: [],
		...overrides,
	};
}

const emptySection = () => ({ items: [], recommendedAdditions: [] });

export function makeView(overrides: Partial<OverviewView> = {}): OverviewView {
	return {
		projectId: PROJECT_ID,
		brief: { text: "A synthetic brief for the example project." },
		sections: {
			goals: emptySection(),
			featureSnapshot: emptySection(),
			techStack: emptySection(),
			projectTypes: emptySection(),
		},
		refreshMode: { mode: "DO_BOTH", isDefault: true, canChange: true },
		canDecide: true,
		lastCompletedRun: null,
		activeRun: null,
		failedRun: null,
		sectionOutcomes: null,
		undecidedCount: 0,
		aiProviderAvailable: true,
		recommendations: {
			access: "decider",
			undecided: [],
			superseded: [],
			outdated: [],
		},
		...overrides,
	};
}

export const COMPLETED_RUN = {
	id: "run-completed",
	status: "COMPLETED" as const,
	trigger: "MANUAL" as const,
	mode: "DO_BOTH" as const,
	modeOverridden: false,
	startedAt: new Date("2026-12-01T10:00:00.000Z"),
	completedAt: new Date("2026-12-01T10:05:00.000Z"),
	errorCode: null,
};

export function makeProject(
	overrides: Partial<{
		documents: Array<{ status: string; isActive?: boolean }>;
	}> = {},
) {
	return {
		id: PROJECT_ID,
		description: "A synthetic brief for the example project.",
		projectTypes: ["web"],
		techStack: ["TypeScript"],
		features: ["Search"],
		goals: "Ship the example.",
		documents: [],
		...overrides,
	};
}

/** An undecided Tech Stack addition; override any field. */
export function makeRecommendation(
	overrides: Partial<OverviewRecommendationView> = {},
): OverviewRecommendationView {
	return {
		id: "rec-1",
		section: "techStack",
		kind: "ADD_ITEM",
		status: "PENDING",
		statusReason: null,
		targetItemId: null,
		targetLabel: null,
		baseRevision: null,
		proposedValue: {
			kind: "ADD_ITEM",
			item: { label: "PostgreSQL", classification: "TO_BE" },
		},
		flagDetail: null,
		rationale: "The example roadmap plans a relational store.",
		confidence: 0.8,
		evidence: [],
		createdAt: new Date("2026-12-01T10:05:00.000Z"),
		updatedAt: new Date("2026-12-01T10:05:00.000Z"),
		...overrides,
	};
}

/** A Stale or Conflicting flag on a Tech Stack item; override any field. */
export function makeFlag(
	flagDetail: NonNullable<OverviewRecommendationView["flagDetail"]>,
	overrides: Partial<OverviewRecommendationView> = {},
): OverviewRecommendationView {
	return makeRecommendation({
		id: "flag-1",
		kind: "FLAG_ITEM",
		targetItemId: "item-techStack-Redis",
		targetLabel: "Redis",
		baseRevision: 1,
		proposedValue: null,
		flagDetail,
		...overrides,
	});
}

/** A decider's read after a completed refresh, with these recommendations. */
export function makeDeciderView(
	recommendations: Partial<{
		undecided: OverviewRecommendationView[];
		superseded: OverviewRecommendationView[];
		outdated: OverviewRecommendationView[];
	}> = {},
	overrides: Partial<OverviewView> = {},
): OverviewView {
	const undecided = recommendations.undecided ?? [];
	return makeView({
		lastCompletedRun: COMPLETED_RUN,
		undecidedCount: undecided.length,
		recommendations: {
			access: "decider",
			undecided,
			superseded: recommendations.superseded ?? [],
			outdated: recommendations.outdated ?? [],
		},
		...overrides,
	});
}

/**
 * A recommendation as a reviewer receives it when it cites a source they may
 * not open: its text withheld, the restricted source shown by kind alone.
 */
export function makeWithheld(
	overrides: Partial<OverviewRecommendationView> = {},
): OverviewRecommendationView {
	return makeRecommendation({
		id: "rec-withheld",
		statusReason: null,
		targetLabel: null,
		proposedValue: null,
		flagDetail: null,
		rationale: null,
		evidence: [{ kind: "TRANSCRIPT", access: "restricted" }],
		...overrides,
	});
}
