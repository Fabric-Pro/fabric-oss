import {
	overviewFlagDetailSchema,
	overviewProposedValueSchema,
	overviewSectionOutcomesSchema,
} from "@repo/database";
import {
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_DECISIONS,
	OVERVIEW_DISPLAY_STATES,
	OVERVIEW_EVIDENCE_KINDS,
	OVERVIEW_FLAG_TYPES,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_ORIGINS,
	OVERVIEW_ITEM_SECTIONS,
	OVERVIEW_RECOMMENDATION_KINDS,
	OVERVIEW_REFRESH_MODES,
	OVERVIEW_REFRESH_RUN_STATUSES,
	OVERVIEW_REFRESH_TRIGGERS,
	OVERVIEW_SECTIONS,
	OVERVIEW_VIEWABLE_RECOMMENDATION_STATUSES,
} from "@repo/utils/project-overview";
import { z } from "zod";
import { INPUT_BOUNDS } from "../../../../lib/zod-bounds";

/**
 * The wire shapes of the Project Overview (Fizzy #2188), shared by every
 * transport that adapts `commands.ts`. Objects strip unknown keys, so a field
 * a builder adds by mistake never reaches the caller.
 */

/** Where an entry is, whether or not it is persisted yet. */
const overviewItemAddressSchema = z.object({
	section: z.enum(OVERVIEW_ITEM_SECTIONS),
	/** The entry's exact text, byte for byte; may be empty in legacy data. */
	label: z.string(),
	/** How many entries with this exact label precede it in the section. */
	ordinal: z.number().int().min(0),
});

/** One item of a section, with the state it shows. */
const overviewDisplayItemSchema = z.object({
	/** Null for a column entry that has no item yet; address it instead. */
	itemId: z.string().nullable(),
	address: overviewItemAddressSchema,
	label: z.string(),
	position: z.number().int(),
	classification: z.enum(OVERVIEW_CLASSIFICATIONS),
	/** Goals only; null in every other section. */
	horizon: z.enum(OVERVIEW_GOAL_HORIZONS).nullable(),
	origin: z.enum(OVERVIEW_ITEM_ORIGINS),
	/** Null for an entry with no item yet. */
	revision: z.number().int().nullable(),
	displayState: z.enum(OVERVIEW_DISPLAY_STATES),
	/**
	 * The undecided flags on the item, by type: the badges everyone who reads
	 * the project sees. Never the flag's detail or suggestion.
	 */
	pendingFlags: z.array(z.enum(OVERVIEW_FLAG_TYPES)),
});

/** An undecided addition shown in its section, for deciders only. */
const overviewRecommendedAdditionSchema = z.object({
	recommendationId: z.string(),
	label: z.string(),
	displayState: z.literal("RECOMMENDED"),
	proposedClassification: z.enum(OVERVIEW_CLASSIFICATIONS),
	proposedHorizon: z.enum(OVERVIEW_GOAL_HORIZONS).nullable(),
});

const overviewSectionViewSchema = z.object({
	items: z.array(overviewDisplayItemSchema),
	/** Empty for a caller who cannot decide recommendations. */
	recommendedAdditions: z.array(overviewRecommendedAdditionSchema),
});

const overviewRunSummarySchema = z.object({
	id: z.string(),
	status: z.enum(OVERVIEW_REFRESH_RUN_STATUSES),
	trigger: z.enum(OVERVIEW_REFRESH_TRIGGERS),
	mode: z.enum(OVERVIEW_REFRESH_MODES),
	modeOverridden: z.boolean(),
	startedAt: z.date(),
	completedAt: z.date().nullable(),
	/** A fixed failure code on a failed run; never free text. */
	errorCode: z.string().nullable(),
});

const overviewResolvedEvidenceSchema = z.discriminatedUnion("access", [
	z.object({
		kind: z.enum(OVERVIEW_EVIDENCE_KINDS),
		access: z.literal("open"),
		sourceId: z.string(),
		label: z.string(),
		sourceUpdatedAt: z.string(),
		/** A context source's or transcript's own type, which picks its page. */
		contextType: z.string().optional(),
	}),
	z.object({
		kind: z.enum(OVERVIEW_EVIDENCE_KINDS),
		access: z.literal("restricted"),
	}),
	z.object({
		kind: z.enum(OVERVIEW_EVIDENCE_KINDS),
		access: z.literal("unavailable"),
	}),
]);

/** A recommendation with its content, as a decider sees it. */
const overviewRecommendationViewSchema = z.object({
	id: z.string(),
	section: z.enum(OVERVIEW_SECTIONS),
	kind: z.enum(OVERVIEW_RECOMMENDATION_KINDS),
	status: z.enum(OVERVIEW_VIEWABLE_RECOMMENDATION_STATUSES),
	/** Why it was superseded or outdated; null while undecided. */
	statusReason: z.string().nullable(),
	targetItemId: z.string().nullable(),
	/** The target's label now, or when the recommendation was made. */
	targetLabel: z.string().nullable(),
	baseRevision: z.number().int().nullable(),
	proposedValue: overviewProposedValueSchema.nullable(),
	flagDetail: overviewFlagDetailSchema.nullable(),
	rationale: z.string().nullable(),
	confidence: z.number().nullable(),
	evidence: z.array(overviewResolvedEvidenceSchema),
	createdAt: z.date(),
	updatedAt: z.date(),
});

/**
 * The recommendations part of the read. A caller who cannot decide gets the
 * `count_only` branch, which has no content field at all: no proposed value,
 * rationale or evidence can reach them, whatever a builder passes.
 */
const overviewRecommendationsViewSchema = z.discriminatedUnion("access", [
	z.object({
		access: z.literal("decider"),
		undecided: z.array(overviewRecommendationViewSchema),
		superseded: z.array(overviewRecommendationViewSchema),
		outdated: z.array(overviewRecommendationViewSchema),
	}),
	z.object({ access: z.literal("count_only") }),
]);

export const overviewViewSchema = z.object({
	projectId: z.string(),
	brief: z.object({ text: z.string().nullable() }),
	sections: z.object({
		goals: overviewSectionViewSchema,
		featureSnapshot: overviewSectionViewSchema,
		techStack: overviewSectionViewSchema,
		projectTypes: overviewSectionViewSchema,
	}),
	refreshMode: z.object({
		/** The mode a refresh uses: the stored one, else Do Both. */
		mode: z.enum(OVERVIEW_REFRESH_MODES),
		/** True when the project never chose a mode. */
		isDefault: z.boolean(),
		/** Whether this caller may change it. */
		canChange: z.boolean(),
	}),
	/** Whether this caller may decide recommendations and edit items. */
	canDecide: z.boolean(),
	lastCompletedRun: overviewRunSummarySchema.nullable(),
	activeRun: overviewRunSummarySchema.nullable(),
	/** A failed attempt newer than the last completed run. */
	failedRun: overviewRunSummarySchema.nullable(),
	/** The last completed run's outcome per section, with that run's time. */
	sectionOutcomes: z
		.object({
			refreshedAt: z.date(),
			outcomes: overviewSectionOutcomesSchema,
		})
		.nullable(),
	/** Undecided recommendations; superseded and outdated ones never count. */
	undecidedCount: z.number().int().min(0),
	/** Whether the project's organization has an AI provider set up. */
	aiProviderAvailable: z.boolean(),
	recommendations: overviewRecommendationsViewSchema,
});

export type OverviewView = z.infer<typeof overviewViewSchema>;
export type OverviewDisplayItem = z.infer<typeof overviewDisplayItemSchema>;
export type OverviewRecommendationView = z.infer<
	typeof overviewRecommendationViewSchema
>;
export type OverviewRunSummary = z.infer<typeof overviewRunSummarySchema>;

/** An item as an item command returns it. */
const overviewItemResultSchema = z.object({
	itemId: z.string(),
	section: z.enum(OVERVIEW_ITEM_SECTIONS),
	label: z.string(),
	classification: z.enum(OVERVIEW_CLASSIFICATIONS),
	horizon: z.enum(OVERVIEW_GOAL_HORIZONS).nullable(),
	origin: z.enum(OVERVIEW_ITEM_ORIGINS),
	position: z.number().int(),
	revision: z.number().int(),
});

export const overviewItemCommandOutputSchema = z.object({
	/** The item after the write; null when the command removed it. */
	item: overviewItemResultSchema.nullable(),
	itemId: z.string(),
	section: z.enum(OVERVIEW_ITEM_SECTIONS),
	/** False for a no-op, such as setting the value the item has. */
	changed: z.boolean(),
	/** Undecided recommendations on the item this write outdated. */
	outdatedRecommendationIds: z.array(z.string()),
});

export type OverviewItemCommandOutput = z.infer<
	typeof overviewItemCommandOutputSchema
>;

export const overviewRefreshModeOutputSchema = z.object({
	mode: z.enum(OVERVIEW_REFRESH_MODES),
	previousMode: z.enum(OVERVIEW_REFRESH_MODES),
	changed: z.boolean(),
});

export type OverviewRefreshModeOutput = z.infer<
	typeof overviewRefreshModeOutputSchema
>;

/** What starting a refresh returns: the run the page then polls. */
export const overviewRefreshStartOutputSchema = z.object({
	runId: z.string(),
	status: z.literal("RUNNING"),
	mode: z.enum(OVERVIEW_REFRESH_MODES),
	/** Whether this run's mode differs from the project's default. */
	modeOverridden: z.boolean(),
	startedAt: z.date(),
});

export type OverviewRefreshStartOutput = z.infer<
	typeof overviewRefreshStartOutputSchema
>;

/**
 * One refresh run as the page polls it. Never carries recommendation content:
 * anyone who reads the project may poll it.
 */
export const overviewRefreshRunOutputSchema = overviewRunSummarySchema.extend({
	/** Per section, written when the run completes; null before. */
	sectionOutcomes: overviewSectionOutcomesSchema.nullable(),
});

export type OverviewRefreshRunOutput = z.infer<
	typeof overviewRefreshRunOutputSchema
>;

// ---------------------------------------------------------------------------
// Deciding recommendations
// ---------------------------------------------------------------------------

/** What a reviewer decides, as the wire spells it. */
const OVERVIEW_DECIDE_ACTIONS = ["accept", "reject", "keep", "remove"] as const;

/**
 * The value a reviewer put in place of the proposed one. `text` edits an
 * addition's label, a one-item update's label, a text flag's resolution or
 * the Brief; `labels` an update's labels, one per proposed item; the other
 * two resolve a classification or horizon flag. Bounded here as an abuse
 * ceiling; the per-section bounds of `projects.update` are applied by the
 * write, which answers an over-bound value with an `INVALID` outcome.
 */
const overviewEditedValueSchema = z.discriminatedUnion("field", [
	z.strictObject({
		field: z.literal("text"),
		value: z.string().max(INPUT_BOUNDS.text),
	}),
	z.strictObject({
		field: z.literal("labels"),
		value: z
			.array(z.string().max(INPUT_BOUNDS.description))
			.min(1)
			.max(INPUT_BOUNDS.idArray),
	}),
	z.strictObject({
		field: z.literal("classification"),
		value: z.enum(OVERVIEW_CLASSIFICATIONS),
	}),
	z.strictObject({
		field: z.literal("horizon"),
		value: z.enum(OVERVIEW_GOAL_HORIZONS),
	}),
]);

export const overviewDecisionInputSchema = z.strictObject({
	recommendationId: z.string().min(1).max(INPUT_BOUNDS.name),
	decision: z.enum(OVERVIEW_DECIDE_ACTIONS),
	/** Accept only. */
	editedValue: overviewEditedValueSchema.optional(),
	/** Accept only: store an As Is proposal as As Is without remaining evidence. */
	confirmAsCurrent: z.boolean().optional(),
});

export type OverviewDecisionInput = z.infer<typeof overviewDecisionInputSchema>;

const decidedSectionSchema = z.enum(OVERVIEW_SECTIONS);

/** The typed outcome of one id. A refusal is an outcome, not an HTTP error. */
const overviewDecisionResultSchema = z.discriminatedUnion("outcome", [
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("APPLIED"),
		section: decidedSectionSchema,
		/** The item created or changed; null for the Brief. */
		itemId: z.string().nullable(),
		/** What the item landed as after the As Is rule; null for the Brief. */
		classification: z.enum(OVERVIEW_CLASSIFICATIONS).nullable(),
		/** The reviewer's "confirm as current" decided an As Is classification. */
		confirmedAsCurrent: z.boolean(),
		edited: z.boolean(),
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("REJECTED"),
		section: decidedSectionSchema,
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("KEPT"),
		section: decidedSectionSchema,
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("REMOVED"),
		section: decidedSectionSchema,
		itemId: z.string(),
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("OUTDATED"),
		statusReason: z.string().nullable(),
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("SUPERSEDED"),
		statusReason: z.string().nullable(),
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("ALREADY_DECIDED"),
		decision: z.enum(OVERVIEW_DECISIONS).nullable(),
		decidedAt: z.date().nullable(),
		/** Who decided first; null once that account is deleted. */
		decidedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
	}),
	z.object({
		recommendationId: z.string(),
		outcome: z.literal("INVALID"),
		reason: z.string(),
	}),
]);

export const overviewDecideOutputSchema = z.object({
	/** One per requested id, in request order. */
	results: z.array(overviewDecisionResultSchema),
	/** The item sections whose legacy column this call rewrote. */
	columnsWritten: z.array(z.enum(OVERVIEW_ITEM_SECTIONS)),
	/** Whether the Brief (`Project.description`) was written. */
	briefWritten: z.boolean(),
});

export type OverviewDecideOutput = z.infer<typeof overviewDecideOutputSchema>;
