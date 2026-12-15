/**
 * The vocabulary of the Project Overview refresh (Fizzy #2188) — CLIENT-SAFE.
 *
 * Deliberately free of imports: the portal renders these values, the API and
 * the worker write them, and the database stores them as plain strings typed
 * by the unions below rather than as Prisma enums, so a value a later change
 * adds needs no enum migration. One list per vocabulary, here, is what keeps
 * the writer, the zod schema that validates a stored value and the reader that
 * renders it from drifting apart.
 *
 * Stored values are UPPER_SNAKE, as `ProjectImportRun` stores its statuses.
 * Two exceptions, each for a reason: sections use the camelCase of the
 * `Project` fields they describe, and insufficient-context reasons reuse the
 * kebab-case codebase states they are derived from.
 */

/**
 * The parts of the Overview a refresh may recommend changes to. The Brief is
 * `Project.description` and is replaced whole; the other four hold items.
 */
export const OVERVIEW_SECTIONS = [
	"brief",
	"goals",
	"featureSnapshot",
	"techStack",
	"projectTypes",
] as const;

export type OverviewSection = (typeof OVERVIEW_SECTIONS)[number];

/** The sections whose content is a list of Overview items. */
export const OVERVIEW_ITEM_SECTIONS = [
	"goals",
	"featureSnapshot",
	"techStack",
	"projectTypes",
] as const satisfies readonly OverviewSection[];

export type OverviewItemSection = (typeof OVERVIEW_ITEM_SECTIONS)[number];

/** The member of `values` equal to `value`, or null when there is none. */
export function oneOf<T extends string>(
	values: readonly T[],
	value: string | null | undefined,
): T | null {
	return values.find((candidate) => candidate === value) ?? null;
}

export function isOverviewSection(value: string): value is OverviewSection {
	return (OVERVIEW_SECTIONS as readonly string[]).includes(value);
}

export function isOverviewItemSection(
	value: string,
): value is OverviewItemSection {
	return (OVERVIEW_ITEM_SECTIONS as readonly string[]).includes(value);
}

/**
 * The legacy `Project` column each item section projects into. The Feature
 * Snapshot is stored in `features`, which is why this map exists at all.
 */
export const OVERVIEW_SECTION_COLUMNS = {
	goals: "goals",
	featureSnapshot: "features",
	techStack: "techStack",
	projectTypes: "projectTypes",
} as const satisfies Record<OverviewItemSection, string>;

/**
 * Bounds of a hand edit of an item, equal to what `projects.update` accepts for
 * the same columns (the API's `INPUT_BOUNDS`: goals is one `description`, each
 * list a `labelArray()` of `name`-long entries, at most `idArray` of them). An
 * API test pins the equality. Sync never applies them: stored data always
 * materializes.
 */
export const OVERVIEW_ITEM_EDIT_BOUNDS = {
	goalsColumnLength: 10_000,
	listLabelLength: 500,
	listEntries: 500,
} as const;

/**
 * What an item is known to be. The displayed state is derived from this plus
 * undecided recommendations, so a flagged item keeps its accepted
 * classification underneath the flag.
 */
export const OVERVIEW_CLASSIFICATIONS = ["NONE", "AS_IS", "TO_BE"] as const;

export type OverviewClassification = (typeof OVERVIEW_CLASSIFICATIONS)[number];

/**
 * Goal horizons, in the order goals are grouped for display. A goal's horizon
 * is independent of its classification. Unspecified is last.
 */
export const OVERVIEW_GOAL_HORIZONS = [
	"CURRENT",
	"SHORT_TERM",
	"LONG_TERM",
	"MILESTONE",
	"UNSPECIFIED",
] as const;

export type OverviewGoalHorizon = (typeof OVERVIEW_GOAL_HORIZONS)[number];

/** What a refresh is asked to do. */
export const OVERVIEW_REFRESH_MODES = [
	"DETERMINE_FROM_CONTEXT",
	"RECOMMEND_TO_BE",
	"DO_BOTH",
] as const;

export type OverviewRefreshMode = (typeof OVERVIEW_REFRESH_MODES)[number];

/** The mode of a project that never chose one. */
export const DEFAULT_OVERVIEW_REFRESH_MODE: OverviewRefreshMode = "DO_BOTH";

/**
 * The mode a refresh uses: the stored one, or Do Both when the project has no
 * settings row or no mode in it. Parsing an untyped stored string into the
 * union is the schema's job, not this function's.
 */
export function resolveOverviewRefreshMode(
	mode: OverviewRefreshMode | null | undefined,
): OverviewRefreshMode {
	return mode ?? DEFAULT_OVERVIEW_REFRESH_MODE;
}

/** Where an item came from. */
export const OVERVIEW_ITEM_ORIGINS = [
	/** Added or last edited by hand. */
	"PERSON",
	/** Created or changed by accepting an Overview recommendation. */
	"RECOMMENDATION",
	/** Materialized from an entry already in a legacy `Project` column. */
	"EXISTING_FIELD",
] as const;

export type OverviewItemOrigin = (typeof OVERVIEW_ITEM_ORIGINS)[number];

export const OVERVIEW_RECOMMENDATION_KINDS = [
	"ADD_ITEM",
	/** May replace one item with several, which is how a legacy goal is split. */
	"UPDATE_ITEM",
	/** Raises a Stale or Conflicting flag; the accepted value stays in place. */
	"FLAG_ITEM",
	"REPLACE_BRIEF",
] as const;

export type OverviewRecommendationKind =
	(typeof OVERVIEW_RECOMMENDATION_KINDS)[number];

export const OVERVIEW_FLAG_TYPES = ["STALE", "CONFLICTING"] as const;

export type OverviewFlagType = (typeof OVERVIEW_FLAG_TYPES)[number];

/** What a flag says is in conflict. */
export const OVERVIEW_CONFLICT_SUBJECTS = [
	"TEXT",
	"CLASSIFICATION",
	"HORIZON",
] as const;

export type OverviewConflictSubject =
	(typeof OVERVIEW_CONFLICT_SUBJECTS)[number];

export const OVERVIEW_RECOMMENDATION_STATUSES = [
	/** Undecided. */
	"PENDING",
	"DECIDED",
	/** Its target changed before anyone decided it. */
	"OUTDATED",
	/** A later refresh reached a different verdict for its target. */
	"SUPERSEDED",
] as const;

export type OverviewRecommendationStatus =
	(typeof OVERVIEW_RECOMMENDATION_STATUSES)[number];

/**
 * The statuses a decider sees a recommendation in on the Overview: undecided,
 * or closed by something other than a decision.
 */
export const OVERVIEW_VIEWABLE_RECOMMENDATION_STATUSES = [
	"PENDING",
	"OUTDATED",
	"SUPERSEDED",
] as const satisfies readonly OverviewRecommendationStatus[];

/** What a reviewer may decide. */
export const OVERVIEW_DECISIONS = [
	"ACCEPT",
	"REJECT",
	"KEEP",
	"REMOVE",
] as const;

export type OverviewDecision = (typeof OVERVIEW_DECISIONS)[number];

/**
 * The most recommendation ids one decide call carries: the decide procedure's
 * input schema enforces it and the portal's "Accept selected" chunking reads
 * the same value (Fizzy #2188).
 */
export const OVERVIEW_DECISION_MAX_IDS = 50;

/**
 * The typed result of deciding one recommendation. "Outdated" names a changed
 * base; Stale is an item state and is never used for this.
 */
export const OVERVIEW_DECISION_OUTCOMES = [
	"APPLIED",
	"REJECTED",
	"KEPT",
	"REMOVED",
	"OUTDATED",
	"ALREADY_DECIDED",
	"SUPERSEDED",
	"INVALID",
] as const;

export type OverviewDecisionOutcome =
	(typeof OVERVIEW_DECISION_OUTCOMES)[number];

/**
 * Who decided a recommendation. Only people decide today; the field exists so
 * automatic approval can be added without a migration.
 */
export const OVERVIEW_DECISION_ACTOR_TYPES = ["PERSON"] as const;

export type OverviewDecisionActorType =
	(typeof OVERVIEW_DECISION_ACTOR_TYPES)[number];

export const OVERVIEW_REFRESH_RUN_STATUSES = [
	"RUNNING",
	"COMPLETED",
	"FAILED",
] as const;

export type OverviewRefreshRunStatus =
	(typeof OVERVIEW_REFRESH_RUN_STATUSES)[number];

/** What started a refresh. Only Refresh now today; scheduled runs come later. */
export const OVERVIEW_REFRESH_TRIGGERS = ["MANUAL"] as const;

export type OverviewRefreshTrigger = (typeof OVERVIEW_REFRESH_TRIGGERS)[number];

/**
 * How a refresh ended for one section. Computed from verified source
 * availability and the mode, never decided by the model.
 */
export const OVERVIEW_SECTION_OUTCOMES = [
	"DETERMINED",
	/** A source the section needs is verifiably absent; carries reasons. */
	"INSUFFICIENT_CONTEXT",
	/** Recommend To Be only: the Brief is under the length threshold. */
	"BRIEF_TOO_THIN",
	/** The mode does not produce anything for this section. */
	"NOT_ATTEMPTED",
	/** Indexing or other context work is in flight; nothing is concluded. */
	"CONTEXT_PROCESSING",
] as const;

export type OverviewSectionOutcome = (typeof OVERVIEW_SECTION_OUTCOMES)[number];

/**
 * Why a section had insufficient context; each has a setup destination. The
 * first five are the codebase states of the same name in the database
 * package's context availability (`CodebaseState`), kept verbatim so mapping
 * one to the other is the identity. `not-indexed` is deliberately absent: it
 * means context is still processing, not that a source is missing.
 */
export const OVERVIEW_INSUFFICIENT_CONTEXT_REASONS = [
	"not-connected",
	"code-search-disabled",
	"credentials-expired",
	"repo-unreachable",
	"indexing-failed",
	/** The project has no supplied documents to read goals or features from. */
	"no-documents",
] as const;

export type OverviewInsufficientContextReason =
	(typeof OVERVIEW_INSUFFICIENT_CONTEXT_REASONS)[number];

/**
 * The kind of source an evidence reference points at. Each kind is resolved
 * for a viewer through that source's own access check, so an unknown kind has
 * no safe resolution and is rejected when stored.
 */
export const OVERVIEW_EVIDENCE_KINDS = [
	/** A document a person supplied as project context (upload, link). */
	"CONTEXT_SOURCE",
	/**
	 * A document Fabric generated. Never evidence for As Is: it may itself
	 * restate the Overview it would be confirming.
	 */
	"GENERATED_DOCUMENT",
	"ROADMAP_ITEM",
	/** A record synced from the project's project-management tool. */
	"PM_RECORD",
	"TRANSCRIPT",
	"CODE_FILE",
	/** The stack detected from the repository's manifests (Atlas). */
	"CODE_MANIFEST",
] as const;

export type OverviewEvidenceKind = (typeof OVERVIEW_EVIDENCE_KINDS)[number];

/**
 * Whether evidence of `kind` may support an As Is classification in `section`
 * (Fizzy #2188). A document Fabric generated never counts: it may restate the
 * Overview it would confirm. Tech Stack needs code. The server's As Is rule
 * and the portal's "stores it as To Be" preview both read this one rule.
 */
export function isAsIsEvidenceKind(
	section: OverviewSection,
	kind: OverviewEvidenceKind,
): boolean {
	if (kind === "GENERATED_DOCUMENT") {
		return false;
	}
	return (
		section !== "techStack" ||
		kind === "CODE_FILE" ||
		kind === "CODE_MANIFEST"
	);
}

/** The state an Overview entry shows, always as text and not by colour alone. */
export const OVERVIEW_DISPLAY_STATES = [
	"AS_IS",
	"TO_BE",
	"RECOMMENDED",
	"CONFLICTING",
	"STALE",
	"INSUFFICIENT_CONTEXT",
	"NOT_CLASSIFIED",
] as const;

export type OverviewDisplayState = (typeof OVERVIEW_DISPLAY_STATES)[number];

export interface OverviewDisplayStateInput {
	/**
	 * The item, or null for an undecided addition that has no item yet — the
	 * only kind of entry the Overview shows without one.
	 */
	item: {
		classification: OverviewClassification;
		/** Flag types of the undecided flag recommendations on the item. */
		pendingFlagTypes: readonly OverviewFlagType[];
	} | null;
	/** The section's outcome in its last completed refresh; null if none. */
	lastSectionOutcome: OverviewSectionOutcome | null;
}

/**
 * The displayed state of one Overview entry. First match wins:
 *
 * 1. an undecided Conflicting flag on the item → Conflicting
 * 2. an undecided Stale flag on the item → Stale / Needs Review
 * 3. an unclassified item in a section whose last completed refresh ended in
 *    insufficient context → Insufficient Context
 * 4. an undecided addition with no item yet → Recommended
 * 5. a classified item → As Is or To Be
 * 6. otherwise → Not classified
 *
 * Insufficient Context applies to existing unclassified items only, so a To Be
 * addition produced in a section that also lacked a source still shows as
 * Recommended. Only the insufficient-context outcome triggers it: still
 * processing and a too-thin Brief never read as Insufficient Context.
 */
export function resolveOverviewDisplayState({
	item,
	lastSectionOutcome,
}: OverviewDisplayStateInput): OverviewDisplayState {
	if (item?.pendingFlagTypes.includes("CONFLICTING")) {
		return "CONFLICTING";
	}
	if (item?.pendingFlagTypes.includes("STALE")) {
		return "STALE";
	}
	if (
		item !== null &&
		item.classification === "NONE" &&
		lastSectionOutcome === "INSUFFICIENT_CONTEXT"
	) {
		return "INSUFFICIENT_CONTEXT";
	}
	if (item === null) {
		return "RECOMMENDED";
	}
	if (item.classification !== "NONE") {
		return item.classification;
	}
	return "NOT_CLASSIFIED";
}

/**
 * The comparison key of an item label: two labels with the same key are the
 * same item for duplicate detection and recommendation identity. A key is for
 * comparing only and is never stored as the label — stored labels keep their
 * bytes.
 *
 * NFKC rather than NFC: compatibility forms a person cannot tell apart on
 * screen (full-width letters, ligatures, non-breaking spaces) must not become
 * two items. It runs before lowercasing because NFKC can produce uppercase
 * letters. `toLowerCase()` rather than `toLocaleLowerCase()`, so the key does
 * not depend on the server's locale.
 */
export function overviewLabelKey(label: string): string {
	return label.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}
