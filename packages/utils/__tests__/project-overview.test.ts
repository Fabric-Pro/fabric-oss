import { describe, expect, it } from "vitest";
import {
	FEATURE_FLAG_KEYS,
	FEATURE_FLAG_REGISTRY,
	type FeatureFlagDefinition,
	ORG_SCOPABLE_FLAG_KEYS,
	resolveFlag,
} from "../lib/feature-flag-registry";
import {
	DEFAULT_OVERVIEW_REFRESH_MODE,
	OVERVIEW_GOAL_HORIZONS,
	type OverviewClassification,
	type OverviewFlagType,
	overviewLabelKey,
	resolveOverviewDisplayState,
	resolveOverviewRefreshMode,
} from "../lib/project-overview";

function item(
	classification: OverviewClassification,
	pendingFlagTypes: OverviewFlagType[] = [],
) {
	return { classification, pendingFlagTypes };
}

// Fizzy #2188. The displayed-state table, first match wins.
describe("resolveOverviewDisplayState", () => {
	it("shows Conflicting for an item with an undecided Conflicting flag", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("AS_IS", ["CONFLICTING"]),
				lastSectionOutcome: "DETERMINED",
			}),
		).toBe("CONFLICTING");
	});

	it("shows Stale for an item with an undecided Stale flag", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("TO_BE", ["STALE"]),
				lastSectionOutcome: "DETERMINED",
			}),
		).toBe("STALE");
	});

	it("lets Conflicting beat Stale in either order", () => {
		for (const flags of [
			["STALE", "CONFLICTING"],
			["CONFLICTING", "STALE"],
		] as OverviewFlagType[][]) {
			expect(
				resolveOverviewDisplayState({
					item: item("AS_IS", flags),
					lastSectionOutcome: null,
				}),
			).toBe("CONFLICTING");
		}
	});

	it("lets a flag beat insufficient context on an unclassified item", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("NONE", ["STALE"]),
				lastSectionOutcome: "INSUFFICIENT_CONTEXT",
			}),
		).toBe("STALE");
	});

	it("shows Insufficient Context for an unclassified item in an insufficient section", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("NONE"),
				lastSectionOutcome: "INSUFFICIENT_CONTEXT",
			}),
		).toBe("INSUFFICIENT_CONTEXT");
	});

	it("keeps a classified item's classification in an insufficient section", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("AS_IS"),
				lastSectionOutcome: "INSUFFICIENT_CONTEXT",
			}),
		).toBe("AS_IS");
	});

	it("never reads still processing or a too-thin Brief as Insufficient Context", () => {
		for (const lastSectionOutcome of [
			"CONTEXT_PROCESSING",
			"BRIEF_TOO_THIN",
			"NOT_ATTEMPTED",
		] as const) {
			expect(
				resolveOverviewDisplayState({
					item: item("NONE"),
					lastSectionOutcome,
				}),
			).toBe("NOT_CLASSIFIED");
		}
	});

	it("shows Recommended for an undecided addition with no item yet", () => {
		expect(
			resolveOverviewDisplayState({
				item: null,
				lastSectionOutcome: "DETERMINED",
			}),
		).toBe("RECOMMENDED");
	});

	// Do Both with no repository: Tech Stack ends insufficient for As Is while
	// Recommend To Be still adds items. Insufficient Context describes existing
	// unclassified items, so the addition stays Recommended.
	it("keeps an addition Recommended in a section that ended insufficient", () => {
		expect(
			resolveOverviewDisplayState({
				item: null,
				lastSectionOutcome: "INSUFFICIENT_CONTEXT",
			}),
		).toBe("RECOMMENDED");
	});

	it("shows As Is or To Be for a classified item", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("AS_IS"),
				lastSectionOutcome: "DETERMINED",
			}),
		).toBe("AS_IS");
		expect(
			resolveOverviewDisplayState({
				item: item("TO_BE"),
				lastSectionOutcome: null,
			}),
		).toBe("TO_BE");
	});

	it("shows Not classified for an unclassified item otherwise", () => {
		expect(
			resolveOverviewDisplayState({
				item: item("NONE"),
				lastSectionOutcome: null,
			}),
		).toBe("NOT_CLASSIFIED");
		expect(
			resolveOverviewDisplayState({
				item: item("NONE"),
				lastSectionOutcome: "DETERMINED",
			}),
		).toBe("NOT_CLASSIFIED");
	});
});

describe("resolveOverviewRefreshMode", () => {
	it("resolves an unset mode to Do Both", () => {
		expect(DEFAULT_OVERVIEW_REFRESH_MODE).toBe("DO_BOTH");
		expect(resolveOverviewRefreshMode(null)).toBe("DO_BOTH");
		expect(resolveOverviewRefreshMode(undefined)).toBe("DO_BOTH");
	});

	it("keeps a mode that was chosen", () => {
		expect(resolveOverviewRefreshMode("RECOMMEND_TO_BE")).toBe(
			"RECOMMEND_TO_BE",
		);
		expect(resolveOverviewRefreshMode("DETERMINE_FROM_CONTEXT")).toBe(
			"DETERMINE_FROM_CONTEXT",
		);
	});
});

describe("OVERVIEW_GOAL_HORIZONS", () => {
	it("lists Unspecified last", () => {
		expect(OVERVIEW_GOAL_HORIZONS.at(-1)).toBe("UNSPECIFIED");
	});
});

describe("overviewLabelKey", () => {
	it("gives case and surrounding-space variants one key", () => {
		const key = overviewLabelKey("React");
		expect(overviewLabelKey(" react ")).toBe(key);
		expect(overviewLabelKey("REACT")).toBe(key);
	});

	it("keeps different labels apart", () => {
		expect(overviewLabelKey("React")).not.toBe(
			overviewLabelKey("React.js"),
		);
	});

	it("collapses inner whitespace runs, non-breaking spaces included", () => {
		const nbsp = String.fromCodePoint(0xa0);
		expect(overviewLabelKey(`Next  \t${nbsp}JS`)).toBe(
			overviewLabelKey("next js"),
		);
	});

	it("folds full-width compatibility letters", () => {
		const fullWidthReact = String.fromCodePoint(
			0xff32,
			0xff45,
			0xff41,
			0xff43,
			0xff54,
		);
		expect(overviewLabelKey(fullWidthReact)).toBe(
			overviewLabelKey("React"),
		);
	});
});

describe("PROJECT_OVERVIEW_REFRESH flag", () => {
	const definition: FeatureFlagDefinition =
		FEATURE_FLAG_REGISTRY.PROJECT_OVERVIEW_REFRESH;

	it("is org-scopable and off by default", () => {
		expect(definition.orgScopable).toBe(true);
		expect(ORG_SCOPABLE_FLAG_KEYS).toContain("PROJECT_OVERVIEW_REFRESH");
		expect(definition.default).toBe(false);
		expect(definition.matureSince).toBeUndefined();
		expect(resolveFlag("PROJECT_OVERVIEW_REFRESH", {}, {}).enabled).toBe(
			false,
		);
		expect(
			resolveFlag("PROJECT_OVERVIEW_REFRESH", { org: true }, {}).enabled,
		).toBe(true);
	});

	it("uses an env var no other entry uses", () => {
		expect(definition.envVar).toBe(
			"FABRIC_FEATURE_PROJECT_OVERVIEW_REFRESH",
		);
		const sharing = FEATURE_FLAG_KEYS.filter((key) => {
			const other: FeatureFlagDefinition = FEATURE_FLAG_REGISTRY[key];
			return other.envVar === definition.envVar;
		});
		expect(sharing).toEqual(["PROJECT_OVERVIEW_REFRESH"]);
	});
});
