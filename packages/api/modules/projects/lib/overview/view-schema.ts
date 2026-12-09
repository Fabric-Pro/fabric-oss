import {
	overviewFlagDetailSchema,
	overviewProposedValueSchema,
	overviewSectionOutcomesSchema,
} from "@repo/database";
import {
	OVERVIEW_CLASSIFICATIONS,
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
