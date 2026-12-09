import { describe, expect, it } from "vitest";
import {
	overviewEvidenceReferenceSchema,
	overviewEvidenceSchema,
	overviewFlagDetailSchema,
	overviewProposedValueSchema,
	overviewSectionOutcomesSchema,
	overviewSourceCategoriesSchema,
	parseOverviewProposedValue,
} from "../src/project-overview-schema";

const reference = {
	kind: "CONTEXT_SOURCE",
	sourceId: "example-context-1",
	label: "Example requirements.pdf",
	sourceUpdatedAt: "2026-11-30T09:15:00.000Z",
} as const;

/** A JSON column stores and returns plain JSON; round-trip through it. */
function throughJson(value: unknown): unknown {
	return JSON.parse(JSON.stringify(value));
}

describe("Overview refresh JSON column shapes", () => {
	it.each([
		["evidence", overviewEvidenceSchema, [reference]],
		[
			"evidence with an offset time",
			overviewEvidenceSchema,
			[
				{
					...reference,
					kind: "CODE_FILE",
					sourceUpdatedAt: "2026-11-30T11:15:00+02:00",
				},
			],
		],
		[
			"source categories",
			overviewSourceCategoriesSchema,
			["CONTEXT_SOURCE", "CODE_MANIFEST", "PM_RECORD"],
		],
		[
			"section outcomes",
			overviewSectionOutcomesSchema,
			{
				brief: { outcome: "BRIEF_TOO_THIN" },
				goals: { outcome: "DETERMINED" },
				featureSnapshot: {
					outcome: "INSUFFICIENT_CONTEXT",
					reasons: ["no-documents"],
				},
				techStack: { outcome: "CONTEXT_PROCESSING" },
				projectTypes: { outcome: "NOT_ATTEMPTED" },
			},
		],
		[
			"an addition",
			overviewProposedValueSchema,
			{
				kind: "ADD_ITEM",
				item: { label: "PostgreSQL", classification: "AS_IS" },
				alternatives: [
					{ value: "MySQL", sourceCategories: ["CODE_MANIFEST"] },
				],
			},
		],
		[
			"an update that splits a goal",
			overviewProposedValueSchema,
			{
				kind: "UPDATE_ITEM",
				items: [
					{
						label: "Ship the pilot",
						classification: "TO_BE",
						horizon: "SHORT_TERM",
					},
					{
						label: "Reach ten customers",
						classification: "NONE",
						horizon: "LONG_TERM",
					},
				],
			},
		],
		[
			"a Brief replacement",
			overviewProposedValueSchema,
			{ kind: "REPLACE_BRIEF", text: "An example project brief." },
		],
		[
			"a text flag with a suggestion",
			overviewFlagDetailSchema,
			{
				flagType: "STALE",
				conflictSubject: "TEXT",
				suggestedValue: "React 19",
			},
		],
		[
			"a classification conflict with alternatives",
			overviewFlagDetailSchema,
			{
				flagType: "CONFLICTING",
				conflictSubject: "CLASSIFICATION",
				alternatives: [
					{ value: "AS_IS", sourceCategories: ["CODE_FILE"] },
					{ value: "TO_BE", sourceCategories: ["ROADMAP_ITEM"] },
				],
			},
		],
		[
			"a horizon flag",
			overviewFlagDetailSchema,
			{
				flagType: "CONFLICTING",
				conflictSubject: "HORIZON",
				suggestedValue: "MILESTONE",
			},
		],
	] as const)("%s round-trips", (_name, schema, value) => {
		const stored = throughJson(schema.parse(value));
		expect(schema.parse(stored)).toEqual(value);
	});

	it("rejects an evidence reference of an unknown kind", () => {
		expect(
			overviewEvidenceReferenceSchema.safeParse({
				...reference,
				kind: "WEB_PAGE",
			}).success,
		).toBe(false);
		expect(
			overviewEvidenceSchema.safeParse([
				reference,
				{ ...reference, kind: "context_source" },
			]).success,
		).toBe(false);
		expect(
			overviewSourceCategoriesSchema.safeParse(["WEB_PAGE"]).success,
		).toBe(false);
	});

	it("requires the source's last-changed time as an ISO date-time", () => {
		const { sourceUpdatedAt: _omitted, ...withoutTime } = reference;
		expect(
			overviewEvidenceReferenceSchema.safeParse(withoutTime).success,
		).toBe(false);
		expect(
			overviewEvidenceReferenceSchema.safeParse({
				...reference,
				sourceUpdatedAt: "last Tuesday",
			}).success,
		).toBe(false);
	});

	it("requires every section's outcome, and reasons for insufficient context", () => {
		expect(
			overviewSectionOutcomesSchema.safeParse({
				goals: { outcome: "DETERMINED" },
			}).success,
		).toBe(false);
		const all = {
			brief: { outcome: "DETERMINED" },
			goals: { outcome: "DETERMINED" },
			featureSnapshot: { outcome: "DETERMINED" },
			techStack: { outcome: "DETERMINED" },
			projectTypes: { outcome: "DETERMINED" },
		};
		expect(overviewSectionOutcomesSchema.safeParse(all).success).toBe(true);
		expect(
			overviewSectionOutcomesSchema.safeParse({
				...all,
				techStack: { outcome: "INSUFFICIENT_CONTEXT", reasons: [] },
			}).success,
		).toBe(false);
	});

	it("types a flag's suggested value by what is in conflict", () => {
		expect(
			overviewFlagDetailSchema.safeParse({
				flagType: "STALE",
				conflictSubject: "CLASSIFICATION",
				suggestedValue: "React 19",
			}).success,
		).toBe(false);
	});

	it("parses a proposed value only for the kind of its recommendation", () => {
		const addition = {
			kind: "ADD_ITEM",
			item: { label: "Rust", classification: "TO_BE" },
		};
		expect(parseOverviewProposedValue("ADD_ITEM", addition)).toEqual(
			addition,
		);
		expect(() =>
			parseOverviewProposedValue("UPDATE_ITEM", addition),
		).toThrow(/ADD_ITEM/);
		expect(parseOverviewProposedValue("FLAG_ITEM", null)).toBeNull();
		expect(() =>
			parseOverviewProposedValue("FLAG_ITEM", addition),
		).toThrow();
	});
});
