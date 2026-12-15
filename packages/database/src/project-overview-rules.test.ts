import type { OverviewItemSection } from "@repo/utils/project-overview";
import { describe, expect, it } from "vitest";
import {
	asIsEvidenceFor,
	canonicalOverviewDescription,
	OVERVIEW_BRIEF_TOO_THIN_CHARS,
	OVERVIEW_REFRESH_CAPS,
	type OverviewRawAddition,
	type OverviewRawVerdict,
	type OverviewRefreshItem,
	type OverviewSectionPlan,
	type OverviewSourceAvailability,
	overviewDescriptionHash,
	overviewIdentityKey,
	planOverviewSection,
	validateOverviewBriefProposal,
	validateOverviewSectionOutput,
} from "./project-overview-rules";
import type { OverviewEvidence } from "./project-overview-schema";

// Fizzy #2188 — the pure rules of an Overview refresh: what each mode may
// produce, what counts as As Is evidence, the identity of a recommendation
// across refreshes, and validation of what a model returned. Synthetic data.

const AT = "2026-11-01T10:00:00.000Z";

function ref(
	kind: OverviewEvidence[number]["kind"],
	sourceId: string,
): OverviewEvidence[number] {
	return {
		kind,
		sourceId,
		label: `${kind} ${sourceId}`,
		sourceUpdatedAt: AT,
	};
}

const AVAILABLE: OverviewSourceAvailability = {
	codebaseState: "available",
	codeWorkInFlight: false,
	documentWorkInFlight: false,
	hasDocumentSources: true,
};

function plan(
	overrides: Partial<OverviewSectionPlan> = {},
): OverviewSectionPlan {
	return {
		outcome: { outcome: "DETERMINED" },
		determine: true,
		recommendToBe: true,
		absenceFlagsAllowed: true,
		...overrides,
	};
}

function item(
	id: string,
	label: string,
	overrides: Partial<OverviewRefreshItem> = {},
): OverviewRefreshItem {
	return {
		id,
		section: "techStack",
		label,
		classification: "NONE",
		horizon: null,
		revision: 1,
		origin: "EXISTING_FIELD",
		...overrides,
	};
}

function addition(
	label: string,
	overrides: Partial<OverviewRawAddition> = {},
): OverviewRawAddition {
	return {
		label,
		classification: "TO_BE",
		horizon: null,
		rationale: "Because the sources say so.",
		confidence: 0.7,
		evidence: [],
		...overrides,
	};
}

function verdict(
	itemId: string,
	overrides: Partial<OverviewRawVerdict> = {},
): OverviewRawVerdict {
	return {
		itemId,
		action: "NO_CHANGE",
		conflictSubject: null,
		labels: [],
		classification: null,
		horizon: null,
		rationale: "Still accurate.",
		confidence: 0.6,
		evidence: [],
		...overrides,
	};
}

function validate(
	section: OverviewItemSection,
	input: {
		plan?: OverviewSectionPlan;
		items?: OverviewRefreshItem[];
		additions?: OverviewRawAddition[];
		verdicts?: OverviewRawVerdict[];
	},
) {
	return validateOverviewSectionOutput({
		section,
		plan: input.plan ?? plan(),
		items: input.items ?? [],
		additions: input.additions ?? [],
		verdicts: input.verdicts ?? [],
	});
}

describe("Fizzy #2188 overview refresh rules: section plan by mode", () => {
	const brief = "x".repeat(OVERVIEW_BRIEF_TOO_THIN_CHARS);

	it("never determines in Recommend To Be and never reports insufficient context there", () => {
		for (const section of [
			"goals",
			"featureSnapshot",
			"techStack",
			"projectTypes",
		] as const) {
			const result = planOverviewSection({
				mode: "RECOMMEND_TO_BE",
				section,
				availability: {
					...AVAILABLE,
					codebaseState: "not-connected",
					hasDocumentSources: false,
				},
				briefChars: brief.length,
				hasContextBeyondBrief: false,
			});
			expect(result.determine).toBe(false);
			expect(result.recommendToBe).toBe(true);
			expect(result.outcome).toEqual({ outcome: "DETERMINED" });
		}
	});

	it("leaves the Brief alone in Recommend To Be", () => {
		const result = planOverviewSection({
			mode: "RECOMMEND_TO_BE",
			section: "brief",
			availability: AVAILABLE,
			briefChars: brief.length,
			hasContextBeyondBrief: true,
		});
		expect(result).toMatchObject({
			outcome: { outcome: "NOT_ATTEMPTED" },
			determine: false,
			recommendToBe: false,
		});
	});

	it("never recommends To Be in Determine from Context", () => {
		const result = planOverviewSection({
			mode: "DETERMINE_FROM_CONTEXT",
			section: "goals",
			availability: AVAILABLE,
			briefChars: brief.length,
			hasContextBeyondBrief: true,
		});
		expect(result).toMatchObject({ determine: true, recommendToBe: false });
	});

	it("reports the repository reason for Tech Stack without a repository", () => {
		const result = planOverviewSection({
			mode: "DETERMINE_FROM_CONTEXT",
			section: "techStack",
			availability: { ...AVAILABLE, codebaseState: "not-connected" },
			briefChars: brief.length,
			hasContextBeyondBrief: true,
		});
		expect(result).toEqual({
			outcome: {
				outcome: "INSUFFICIENT_CONTEXT",
				reasons: ["not-connected"],
			},
			determine: false,
			recommendToBe: false,
			absenceFlagsAllowed: false,
		});
	});

	it("still recommends To Be for Tech Stack in Do Both without a repository", () => {
		const result = planOverviewSection({
			mode: "DO_BOTH",
			section: "techStack",
			availability: {
				...AVAILABLE,
				codebaseState: "credentials-expired",
			},
			briefChars: brief.length,
			hasContextBeyondBrief: true,
		});
		expect(result).toMatchObject({
			outcome: {
				outcome: "INSUFFICIENT_CONTEXT",
				reasons: ["credentials-expired"],
			},
			determine: false,
			recommendToBe: true,
		});
	});

	it("reports still processing, with no absence flags, while code is indexing", () => {
		for (const availability of [
			{ ...AVAILABLE, codebaseState: "not-indexed" as const },
			{ ...AVAILABLE, codeWorkInFlight: true },
		]) {
			for (const section of [
				"techStack",
				"featureSnapshot",
				"projectTypes",
			] as const) {
				const result = planOverviewSection({
					mode: "DETERMINE_FROM_CONTEXT",
					section,
					availability,
					briefChars: brief.length,
					hasContextBeyondBrief: true,
				});
				expect(result, section).toMatchObject({
					outcome: { outcome: "CONTEXT_PROCESSING" },
					determine: false,
					absenceFlagsAllowed: false,
				});
			}
		}
	});

	it("reports no documents for Goals when the project has no supplied sources", () => {
		const result = planOverviewSection({
			mode: "DETERMINE_FROM_CONTEXT",
			section: "goals",
			availability: { ...AVAILABLE, hasDocumentSources: false },
			briefChars: brief.length,
			hasContextBeyondBrief: true,
		});
		expect(result.outcome).toEqual({
			outcome: "INSUFFICIENT_CONTEXT",
			reasons: ["no-documents"],
		});
	});

	it("marks a thin Brief with no other context in Recommend To Be only", () => {
		const thin = {
			section: "goals" as const,
			availability: {
				...AVAILABLE,
				codebaseState: "not-connected" as const,
				hasDocumentSources: false,
			},
			briefChars: OVERVIEW_BRIEF_TOO_THIN_CHARS - 1,
			hasContextBeyondBrief: false,
		};
		expect(
			planOverviewSection({ ...thin, mode: "RECOMMEND_TO_BE" }),
		).toMatchObject({
			outcome: { outcome: "BRIEF_TOO_THIN" },
			recommendToBe: false,
		});
		const doBoth = planOverviewSection({ ...thin, mode: "DO_BOTH" });
		expect(doBoth.outcome.outcome).not.toBe("BRIEF_TOO_THIN");
		expect(doBoth.recommendToBe).toBe(false);
		// Other context makes a short Brief enough.
		expect(
			planOverviewSection({
				...thin,
				mode: "RECOMMEND_TO_BE",
				hasContextBeyondBrief: true,
			}),
		).toMatchObject({
			outcome: { outcome: "DETERMINED" },
			recommendToBe: true,
		});
	});
});

describe("Fizzy #2188 overview refresh rules: As Is evidence", () => {
	it("never counts a generated document", () => {
		expect(
			asIsEvidenceFor("goals", [ref("GENERATED_DOCUMENT", "d1")]),
		).toEqual([]);
		expect(
			asIsEvidenceFor("goals", [
				ref("GENERATED_DOCUMENT", "d1"),
				ref("TRANSCRIPT", "t1"),
			]),
		).toEqual([ref("TRANSCRIPT", "t1")]);
	});

	it("needs code evidence for Tech Stack", () => {
		expect(
			asIsEvidenceFor("techStack", [
				ref("CONTEXT_SOURCE", "c1"),
				ref("TRANSCRIPT", "t1"),
			]),
		).toEqual([]);
		expect(
			asIsEvidenceFor("techStack", [
				ref("CODE_MANIFEST", "a1"),
				ref("CODE_FILE", "f1"),
			]),
		).toHaveLength(2);
	});
});

describe("Fizzy #2188 overview refresh rules: identity key", () => {
	it("ignores the proposed wording and label case", () => {
		expect(
			overviewIdentityKey({
				section: "techStack",
				kind: "ADD_ITEM",
				label: "PostgreSQL",
			}),
		).toBe(
			overviewIdentityKey({
				section: "techStack",
				kind: "ADD_ITEM",
				label: "  postgresql ",
			}),
		);
	});

	it("changes with the target's revision, label, flag type and subject", () => {
		const update = {
			section: "goals" as const,
			kind: "UPDATE_ITEM" as const,
			itemId: "i1",
			revision: 1,
		};
		const flag = {
			section: "goals" as const,
			kind: "FLAG_ITEM" as const,
			itemId: "i1",
			revision: 1,
			flagType: "STALE" as const,
			conflictSubject: "TEXT" as const,
		};
		const keys = [
			overviewIdentityKey(update),
			overviewIdentityKey({ ...update, revision: 2 }),
			overviewIdentityKey({ ...update, itemId: "i2" }),
			overviewIdentityKey(flag),
			overviewIdentityKey({ ...flag, flagType: "CONFLICTING" }),
			overviewIdentityKey({ ...flag, conflictSubject: "HORIZON" }),
			overviewIdentityKey({ ...flag, revision: 2 }),
			overviewIdentityKey({
				section: "goals",
				kind: "ADD_ITEM",
				label: "Ship v2",
			}),
			overviewIdentityKey({
				section: "goals",
				kind: "ADD_ITEM",
				label: "Ship v3",
			}),
			overviewIdentityKey({
				section: "featureSnapshot",
				kind: "ADD_ITEM",
				label: "Ship v2",
			}),
		];
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("keys the Brief on the canonical description hash", () => {
		const a = overviewIdentityKey({
			section: "brief",
			kind: "REPLACE_BRIEF",
			descriptionHash: overviewDescriptionHash("  An example brief.\n"),
		});
		const b = overviewIdentityKey({
			section: "brief",
			kind: "REPLACE_BRIEF",
			descriptionHash: overviewDescriptionHash("An example brief."),
		});
		const c = overviewIdentityKey({
			section: "brief",
			kind: "REPLACE_BRIEF",
			descriptionHash: overviewDescriptionHash("Another brief."),
		});
		expect(a).toBe(b);
		expect(a).not.toBe(c);
	});

	it("treats a null description as empty", () => {
		expect(canonicalOverviewDescription(null)).toBe("");
		expect(overviewDescriptionHash(null)).toBe(
			overviewDescriptionHash("  "),
		);
	});
});

describe("Fizzy #2188 overview refresh rules: section validation", () => {
	it("drops As Is without evidence, an unknown item and a type outside the list, keeping the rest", () => {
		const items = [item("i1", "web", { section: "projectTypes" })];
		const result = validate("projectTypes", {
			items,
			additions: [
				addition("api", { classification: "AS_IS" }),
				addition("blockchain", {
					classification: "AS_IS",
					evidence: [ref("CONTEXT_SOURCE", "c1")],
				}),
				addition("saas", {
					classification: "AS_IS",
					evidence: [ref("CONTEXT_SOURCE", "c1")],
				}),
			],
			verdicts: [verdict("unknown-item"), verdict("i1")],
		});
		expect(
			result.recommendations.map((r) => [r.kind, r.proposedValue]),
		).toEqual([
			[
				"ADD_ITEM",
				{
					kind: "ADD_ITEM",
					item: { label: "saas", classification: "AS_IS" },
				},
			],
		]);
		expect(result.verdicts.map((v) => v.itemId)).toEqual(["i1"]);
		expect(result.dropped).toMatchObject({
			AS_IS_WITHOUT_EVIDENCE: 1,
			PROJECT_TYPE_NOT_IN_LIST: 1,
			UNKNOWN_ITEM: 1,
		});
	});

	it("drops an over-long label", () => {
		const result = validate("techStack", {
			additions: [
				addition("x".repeat(OVERVIEW_REFRESH_CAPS.listLabelLength + 1)),
				addition("Redis"),
			],
		});
		expect(result.recommendations).toHaveLength(1);
		expect(result.dropped.LABEL_INVALID).toBe(1);
	});

	it("keeps one As Is when both sides propose the same label", () => {
		const result = validate("techStack", {
			additions: [
				addition("Postgres"),
				addition("postgres", {
					classification: "AS_IS",
					evidence: [ref("CODE_MANIFEST", "a1")],
				}),
			],
		});
		expect(result.recommendations).toHaveLength(1);
		expect(result.recommendations[0].proposedValue).toMatchObject({
			item: { label: "postgres", classification: "AS_IS" },
		});
	});

	it("keeps the To Be when the As Is twin has no evidence", () => {
		const result = validate("techStack", {
			additions: [
				addition("Postgres", { classification: "AS_IS" }),
				addition("Postgres"),
			],
		});
		expect(result.recommendations).toHaveLength(1);
		expect(result.recommendations[0].proposedValue).toMatchObject({
			item: { classification: "TO_BE" },
		});
	});

	it("drops an addition that names an existing item", () => {
		const result = validate("techStack", {
			items: [item("i1", "React")],
			additions: [addition("react")],
		});
		expect(result.recommendations).toEqual([]);
		expect(result.dropped.DUPLICATES_EXISTING_ITEM).toBe(1);
	});

	it("drops what the plan does not allow", () => {
		const result = validate("techStack", {
			plan: plan({ determine: false }),
			items: [item("i1", "React")],
			additions: [
				addition("Vue", {
					classification: "AS_IS",
					evidence: [ref("CODE_MANIFEST", "a1")],
				}),
				addition("Svelte"),
			],
			verdicts: [
				verdict("i1", {
					action: "FLAG_STALE",
					conflictSubject: "TEXT",
				}),
			],
		});
		expect(result.recommendations.map((r) => r.proposedValue)).toEqual([
			{
				kind: "ADD_ITEM",
				item: { label: "Svelte", classification: "TO_BE" },
			},
		]);
		expect(result.verdicts).toEqual([]);

		const determineOnly = validate("techStack", {
			plan: plan({ recommendToBe: false }),
			additions: [addition("Svelte")],
		});
		expect(determineOnly.recommendations).toEqual([]);
	});

	it("drops a Classification flag suggesting To Be in Determine only, and keeps it in Do Both", () => {
		const flagToBe = verdict("i1", {
			action: "FLAG_CONFLICTING",
			conflictSubject: "CLASSIFICATION",
			classification: "TO_BE",
			evidence: [ref("CONTEXT_SOURCE", "c1")],
		});
		const items = [item("i1", "React", { classification: "AS_IS" })];

		const determineOnly = validate("techStack", {
			plan: plan({ recommendToBe: false }),
			items,
			verdicts: [flagToBe],
		});
		expect(determineOnly.recommendations).toEqual([]);
		expect(determineOnly.verdicts).toEqual([]);
		expect(determineOnly.dropped.NOT_ALLOWED_IN_MODE).toBe(1);

		const doBoth = validate("techStack", {
			plan: plan({ recommendToBe: true }),
			items,
			verdicts: [flagToBe],
		});
		expect(doBoth.recommendations).toHaveLength(1);
		expect(doBoth.recommendations[0]).toMatchObject({
			kind: "FLAG_ITEM",
			flagDetail: {
				conflictSubject: "CLASSIFICATION",
				suggestedValue: "TO_BE",
			},
		});

		// An item already To Be may be flagged with To Be in any mode.
		const alreadyToBe = validate("techStack", {
			plan: plan({ recommendToBe: false }),
			items: [item("i1", "React", { classification: "TO_BE" })],
			verdicts: [flagToBe],
		});
		expect(alreadyToBe.recommendations).toHaveLength(1);
	});

	// The refresh prompt tells a run that may not propose To Be to flag a
	// planned As Is item instead of moving it (Fizzy #2188); this is the rule
	// that drops the move if the model sends one anyway.
	it("drops an update moving an As Is item to To Be in Determine only, and keeps it in Do Both", () => {
		const moveToBe = verdict("i1", {
			action: "UPDATE",
			labels: ["Ship the mobile app"],
			classification: "TO_BE",
			horizon: "SHORT_TERM",
			evidence: [ref("CONTEXT_SOURCE", "c1")],
		});
		const items = [
			item("i1", "Ship the mobile app", {
				section: "goals",
				classification: "AS_IS",
			}),
		];

		const determineOnly = validate("goals", {
			plan: plan({ recommendToBe: false }),
			items,
			verdicts: [moveToBe],
		});
		expect(determineOnly.recommendations).toEqual([]);
		expect(determineOnly.verdicts).toEqual([]);
		expect(determineOnly.dropped.NOT_ALLOWED_IN_MODE).toBe(1);

		const doBoth = validate("goals", {
			plan: plan({ recommendToBe: true }),
			items,
			verdicts: [moveToBe],
		});
		expect(doBoth.recommendations).toHaveLength(1);
		expect(doBoth.recommendations[0]).toMatchObject({
			kind: "UPDATE_ITEM",
			proposedValue: {
				kind: "UPDATE_ITEM",
				items: [expect.objectContaining({ classification: "TO_BE" })],
			},
		});
	});

	it("drops a flag with no evidence when absence may not be read, and its verdict with it", () => {
		const result = validate("techStack", {
			plan: plan({ absenceFlagsAllowed: false }),
			items: [item("i1", "React"), item("i2", "Vue")],
			verdicts: [
				verdict("i1", {
					action: "FLAG_STALE",
					conflictSubject: "TEXT",
				}),
				verdict("i2", {
					action: "FLAG_CONFLICTING",
					conflictSubject: "TEXT",
					labels: ["Vue 3"],
					evidence: [ref("CODE_FILE", "f1")],
				}),
			],
		});
		expect(result.verdicts.map((v) => v.itemId)).toEqual(["i2"]);
		expect(result.recommendations).toHaveLength(1);
		expect(result.recommendations[0]).toMatchObject({
			kind: "FLAG_ITEM",
			targetItemId: "i2",
			targetLabelSnapshot: "Vue",
			base: { kind: "ITEM_REVISION", itemId: "i2", revision: 1 },
			proposedValue: null,
			flagDetail: {
				flagType: "CONFLICTING",
				conflictSubject: "TEXT",
				suggestedValue: "Vue 3",
			},
		});
	});

	it("keeps one verdict per item, As Is first, and signs it without wording", () => {
		const items = [
			item("i1", "Ship the mobile app", {
				section: "goals",
				classification: "TO_BE",
				horizon: "SHORT_TERM",
			}),
		];
		const result = validate("goals", {
			items,
			verdicts: [
				verdict("i1", {
					action: "UPDATE",
					labels: ["Ship the mobile app"],
					classification: "TO_BE",
					horizon: "LONG_TERM",
				}),
				verdict("i1", {
					action: "UPDATE",
					labels: ["Ship the mobile app"],
					classification: "AS_IS",
					horizon: null,
					evidence: [ref("PM_RECORD", "s1")],
				}),
			],
		});
		expect(result.verdicts).toHaveLength(1);
		expect(result.recommendations).toHaveLength(1);
		const [only] = result.verdicts;
		expect(only).toMatchObject({
			itemId: "i1",
			revision: 1,
			signature: {
				kind: "UPDATE_ITEM",
				classification: "AS_IS",
				horizon: "SHORT_TERM",
			},
		});
		// The signature compares on the label's key, so wording of the
		// rationale or case of the label never changes it.
		const again = validate("goals", {
			items,
			verdicts: [
				verdict("i1", {
					action: "UPDATE",
					labels: ["ship the MOBILE app"],
					classification: "AS_IS",
					rationale: "Different words entirely.",
					evidence: [ref("PM_RECORD", "s2")],
				}),
			],
		});
		expect(again.verdicts[0].signatureKey).toBe(only.signatureKey);
	});

	it("turns an update that changes nothing into a no-change verdict", () => {
		const result = validate("techStack", {
			items: [item("i1", "React", { classification: "AS_IS" })],
			verdicts: [
				verdict("i1", {
					action: "UPDATE",
					labels: ["React"],
					classification: "AS_IS",
					evidence: [ref("CODE_FILE", "f1")],
				}),
			],
		});
		expect(result.recommendations).toEqual([]);
		expect(result.verdicts[0].signature.kind).toBe("NO_CHANGE");
	});

	it("caps additions per section", () => {
		const result = validate("featureSnapshot", {
			additions: Array.from(
				{ length: OVERVIEW_REFRESH_CAPS.additionsPerSection + 5 },
				(_, i) => addition(`Feature ${i}`),
			),
		});
		expect(result.recommendations).toHaveLength(
			OVERVIEW_REFRESH_CAPS.additionsPerSection,
		);
	});

	it("caps evidence per recommendation and drops duplicate references", () => {
		const evidence = Array.from(
			{ length: OVERVIEW_REFRESH_CAPS.evidencePerRecommendation + 3 },
			(_, i) => ref("CONTEXT_SOURCE", `c${i}`),
		);
		const result = validate("goals", {
			additions: [
				addition("Reach 1k users", {
					evidence: [evidence[0], ...evidence],
				}),
			],
		});
		expect(result.recommendations[0].evidence).toHaveLength(
			OVERVIEW_REFRESH_CAPS.evidencePerRecommendation,
		);
	});

	it("bases an addition on the absence of its label and keys it on the label", () => {
		const result = validate("goals", {
			additions: [addition("Reach 1k users", { horizon: "LONG_TERM" })],
		});
		expect(result.recommendations[0]).toMatchObject({
			kind: "ADD_ITEM",
			targetItemId: null,
			base: { kind: "NO_ITEM_WITH_LABEL", labelKey: "reach 1k users" },
			proposedValue: {
				item: { label: "Reach 1k users", horizon: "LONG_TERM" },
			},
			identityKey: overviewIdentityKey({
				section: "goals",
				kind: "ADD_ITEM",
				label: "Reach 1k users",
			}),
		});
	});
});

describe("Fizzy #2188 overview refresh rules: Brief validation", () => {
	const determinedPlan = plan({ recommendToBe: false });

	it("needs a source beyond the brief that is not a generated document", () => {
		expect(
			validateOverviewBriefProposal({
				plan: determinedPlan,
				description: "Old brief.",
				text: "A new brief from the sources.",
				rationale: "",
				confidence: 0.5,
				evidence: [ref("GENERATED_DOCUMENT", "d1")],
			}),
		).toBeNull();
		const rec = validateOverviewBriefProposal({
			plan: determinedPlan,
			description: "Old brief.",
			text: "A new brief from the sources.",
			rationale: "Sources describe it.",
			confidence: 0.5,
			evidence: [ref("CONTEXT_SOURCE", "c1")],
		});
		expect(rec).toMatchObject({
			section: "brief",
			kind: "REPLACE_BRIEF",
			base: {
				kind: "DESCRIPTION_HASH",
				descriptionHash: overviewDescriptionHash("Old brief."),
			},
			proposedValue: {
				kind: "REPLACE_BRIEF",
				text: "A new brief from the sources.",
			},
		});
	});

	it("drops a replacement equal to the current brief", () => {
		expect(
			validateOverviewBriefProposal({
				plan: determinedPlan,
				description: "Same brief.",
				text: "  Same brief. ",
				rationale: "",
				confidence: 0.5,
				evidence: [ref("CONTEXT_SOURCE", "c1")],
			}),
		).toBeNull();
	});
});
