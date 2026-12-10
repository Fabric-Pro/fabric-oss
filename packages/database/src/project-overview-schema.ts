/**
 * Shapes of the JSON columns of the Overview refresh tables (Fizzy #2188) —
 * CLIENT-SAFE: zod and the shared vocabulary only.
 *
 * Every writer parses a value through its schema before storing it, and every
 * reader parses what it loads, so a value the vocabulary does not name never
 * reaches a renderer. An evidence reference of an unknown kind is rejected
 * rather than kept: each kind is resolved for a viewer through that source's
 * own access check, and an unknown kind has no safe resolution.
 *
 * Objects strip unknown keys instead of rejecting them, so a row written by a
 * newer build still parses in an older one during a rollout.
 */

import {
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_EVIDENCE_KINDS,
	OVERVIEW_FLAG_TYPES,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_INSUFFICIENT_CONTEXT_REASONS,
	OVERVIEW_SECTIONS,
	type OverviewConflictSubject,
	type OverviewRecommendationKind,
} from "@repo/utils/project-overview";
import { z } from "zod";

// ---------------------------------------------------------------------------
// Evidence (`ProjectOverviewItem.evidence`, `ProjectOverviewRecommendation.evidence`)
// ---------------------------------------------------------------------------

/**
 * One source a recommendation or item rests on. A rejected or kept
 * recommendation may return only when a new proposal cites a source whose
 * content changed after the decision. `sourceVersion`, when both the decided
 * row and the new proposal carry it for a source, is what tells: a row write
 * that left the content alone moves `sourceUpdatedAt` but not the version.
 * Otherwise `sourceUpdatedAt`, the source's best content timestamp, is
 * compared with the decision time.
 */
export const overviewEvidenceReferenceSchema = z.object({
	kind: z.enum(OVERVIEW_EVIDENCE_KINDS),
	sourceId: z.string().min(1),
	/** What the source is called when the viewer may open it. */
	label: z.string(),
	/** ISO 8601 date-time with an offset. */
	sourceUpdatedAt: z.iso.datetime({ offset: true }),
	/**
	 * A hash of exactly what the model was shown for the source: equal for
	 * unchanged content. Absent on references written before it existed.
	 */
	sourceVersion: z.string().min(1).optional(),
});
export type OverviewEvidenceReference = z.infer<
	typeof overviewEvidenceReferenceSchema
>;

export const overviewEvidenceSchema = z.array(overviewEvidenceReferenceSchema);
export type OverviewEvidence = z.infer<typeof overviewEvidenceSchema>;

// ---------------------------------------------------------------------------
// Source categories (`ProjectOverviewRefreshRun.sourceCategories`, a text[])
// ---------------------------------------------------------------------------

/**
 * The kinds of source a run read. A category is an evidence kind: it is also
 * what a viewer who cannot open a piece of evidence is shown in its place.
 */
export const overviewSourceCategoriesSchema = z.array(
	z.enum(OVERVIEW_EVIDENCE_KINDS),
);
export type OverviewSourceCategories = z.infer<
	typeof overviewSourceCategoriesSchema
>;

// ---------------------------------------------------------------------------
// Section outcomes (`ProjectOverviewRefreshRun.sectionOutcomes`)
// ---------------------------------------------------------------------------

/**
 * How a run ended for one section. Only Insufficient Context carries reasons,
 * and it always carries at least one: each reason has a setup destination.
 */
export const overviewSectionOutcomeEntrySchema = z.discriminatedUnion(
	"outcome",
	[
		z.object({ outcome: z.literal("DETERMINED") }),
		z.object({
			outcome: z.literal("INSUFFICIENT_CONTEXT"),
			reasons: z
				.array(z.enum(OVERVIEW_INSUFFICIENT_CONTEXT_REASONS))
				.min(1),
		}),
		z.object({ outcome: z.literal("BRIEF_TOO_THIN") }),
		z.object({ outcome: z.literal("NOT_ATTEMPTED") }),
		z.object({ outcome: z.literal("CONTEXT_PROCESSING") }),
	],
);
export type OverviewSectionOutcomeEntry = z.infer<
	typeof overviewSectionOutcomeEntrySchema
>;

/**
 * Every section's outcome, written once when the run completes. Exhaustive:
 * a section the mode does not produce is NOT_ATTEMPTED, never absent.
 */
export const overviewSectionOutcomesSchema = z.record(
	z.enum(OVERVIEW_SECTIONS),
	overviewSectionOutcomeEntrySchema,
);
export type OverviewSectionOutcomes = z.infer<
	typeof overviewSectionOutcomesSchema
>;

// ---------------------------------------------------------------------------
// Proposed value (`ProjectOverviewRecommendation.proposedValue`)
// ---------------------------------------------------------------------------

/** The value an item would hold. `horizon` is for goals only. */
export const overviewItemValueSchema = z.object({
	label: z.string().min(1),
	classification: z.enum(OVERVIEW_CLASSIFICATIONS),
	horizon: z.enum(OVERVIEW_GOAL_HORIZONS).optional(),
});
export type OverviewItemValue = z.infer<typeof overviewItemValueSchema>;

/**
 * An alternative value with the kinds of source that support it, offered when
 * sources disagree.
 */
function alternativesOf<T extends z.ZodType>(value: T) {
	return z
		.array(
			z.object({
				value,
				sourceCategories: z
					.array(z.enum(OVERVIEW_EVIDENCE_KINDS))
					.min(1),
			}),
		)
		.min(1);
}

/**
 * What accepting the recommendation writes, by kind. The kind repeats the
 * column's so a stored value describes itself; `parseOverviewProposedValue`
 * checks that the two agree. A flag carries no proposed value (its suggestion
 * is in the flag detail), so FLAG_ITEM has no variant.
 */
export const overviewProposedValueSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("ADD_ITEM"),
		item: overviewItemValueSchema,
		/** Other values for the addition when sources conflict. */
		alternatives: alternativesOf(z.string().min(1)).optional(),
	}),
	z.object({
		kind: z.literal("UPDATE_ITEM"),
		/** One or more items replacing the target; several split a goal. */
		items: z.array(overviewItemValueSchema).min(1),
	}),
	z.object({
		kind: z.literal("REPLACE_BRIEF"),
		text: z.string().min(1),
	}),
]);
export type OverviewProposedValue = z.infer<typeof overviewProposedValueSchema>;

/**
 * Parse a stored proposed value for a recommendation of `kind`. Throws when
 * the value does not parse or describes a different kind; a FLAG_ITEM must
 * carry none.
 */
export function parseOverviewProposedValue(
	kind: OverviewRecommendationKind,
	value: unknown,
): OverviewProposedValue | null {
	if (kind === "FLAG_ITEM") {
		if (value !== null && value !== undefined) {
			throw new Error("A flag recommendation carries no proposed value");
		}
		return null;
	}
	const parsed = overviewProposedValueSchema.parse(value);
	if (parsed.kind !== kind) {
		throw new Error(
			`Proposed value of kind ${parsed.kind} stored on a ${kind} recommendation`,
		);
	}
	return parsed;
}

// ---------------------------------------------------------------------------
// Flag detail (`ProjectOverviewRecommendation.flagDetail`)
// ---------------------------------------------------------------------------

function flagDetailFor<S extends OverviewConflictSubject, V extends z.ZodType>(
	conflictSubject: S,
	value: V,
) {
	return z.object({
		flagType: z.enum(OVERVIEW_FLAG_TYPES),
		conflictSubject: z.literal(conflictSubject),
		/** The value the flag suggests, when it suggests one. */
		suggestedValue: value.optional(),
		/** Values conflicting sources support. */
		alternatives: alternativesOf(value).optional(),
	});
}

/**
 * A Stale or Conflicting flag on an item: what is in conflict, and values
 * typed by that subject (a label, a classification or a horizon).
 */
export const overviewFlagDetailSchema = z.discriminatedUnion(
	"conflictSubject",
	[
		flagDetailFor("TEXT", z.string().min(1)),
		flagDetailFor("CLASSIFICATION", z.enum(OVERVIEW_CLASSIFICATIONS)),
		flagDetailFor("HORIZON", z.enum(OVERVIEW_GOAL_HORIZONS)),
	],
);
export type OverviewFlagDetail = z.infer<typeof overviewFlagDetailSchema>;
