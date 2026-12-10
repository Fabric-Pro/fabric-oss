/**
 * The rules of an Overview refresh (Fizzy #2188) — PURE, shared by the refresh
 * engine that produces recommendations and by the commands that store and
 * decide them.
 *
 * - What each refresh mode may produce per section, from verified source
 *   availability: the model never decides a section outcome.
 * - What counts as As Is evidence.
 * - The identity of a recommendation across refreshes, keyed on its target
 *   and never on its wording.
 * - Validation and per-section caps of what a model returned, and the
 *   explicit verdict per evaluated item a later refresh compares with.
 * - The canonical form and hash of the Brief (`Project.description`).
 *
 * Also the frozen result contract of a refresh: it crosses the Temporal
 * boundary through workflow history, so every value is JSON-safe and bounded
 * by the caps below.
 */

import { createHash } from "node:crypto";
import {
	OVERVIEW_ITEM_EDIT_BOUNDS,
	type OverviewClassification,
	type OverviewConflictSubject,
	type OverviewFlagType,
	type OverviewGoalHorizon,
	type OverviewInsufficientContextReason,
	type OverviewItemOrigin,
	type OverviewItemSection,
	type OverviewRecommendationKind,
	type OverviewRefreshMode,
	type OverviewSection,
	overviewLabelKey,
} from "@repo/utils/project-overview";
import type {
	OverviewEvidence,
	OverviewEvidenceReference,
	OverviewFlagDetail,
	OverviewItemValue,
	OverviewProposedValue,
	OverviewSectionOutcomeEntry,
	OverviewSectionOutcomes,
	OverviewSourceCategories,
} from "./project-overview-schema";

// ---------------------------------------------------------------------------
// Fixed vocabularies and limits
// ---------------------------------------------------------------------------

/**
 * The project types a project may carry: the stored `value`s of the portal's
 * `PROJECT_TYPES` in `apps/web/modules/saas/projects/lib/project-constants.ts`.
 * The portal's list carries icons and colours and cannot be imported here, so
 * the values are repeated; a type the portal does not offer is dropped.
 */
export const OVERVIEW_PROJECT_TYPES = [
	"web",
	"mobile",
	"api",
	"saas",
	"ecommerce",
	"other",
] as const;

/**
 * A Brief shorter than this, with no other context, is too thin to recommend
 * To Be items from. The same threshold the capability gate and the roadmap
 * recommendations use for grounding (`MIN_GROUNDING_DESCRIPTION_LENGTH`).
 */
export const OVERVIEW_BRIEF_TOO_THIN_CHARS = 250;

/**
 * Bounds of what one refresh may produce. They keep the result small enough
 * to travel through workflow history and keep a review readable.
 */
export const OVERVIEW_REFRESH_CAPS = {
	/** Additions kept per section, after validation and dedupe. */
	additionsPerSection: 25,
	/** Existing items shown to the model per section, so each gets a verdict. */
	evaluatedItemsPerSection: 60,
	/** One list entry, as a hand edit allows. */
	listLabelLength: OVERVIEW_ITEM_EDIT_BOUNDS.listLabelLength,
	/** One goal: a goal is a sentence or two, not the whole column. */
	goalLabelLength: 1_000,
	/** Items one update may split a goal into. */
	itemsPerUpdate: 5,
	rationaleLength: 800,
	evidencePerRecommendation: 6,
	/** The Brief, as `projects.update` bounds `description`. */
	briefLength: OVERVIEW_ITEM_EDIT_BOUNDS.goalsColumnLength,
} as const;

/** Codebase states, as `deriveCodebaseState` reports them. */
export type OverviewCodebaseState =
	| "available"
	| "not-connected"
	| "code-search-disabled"
	| "credentials-expired"
	| "repo-unreachable"
	| "not-indexed"
	| "indexing-failed";

/** The codebase states that mean a source is verifiably absent. */
const CODEBASE_INSUFFICIENT_REASONS: ReadonlySet<OverviewCodebaseState> =
	new Set([
		"not-connected",
		"code-search-disabled",
		"credentials-expired",
		"repo-unreachable",
		"indexing-failed",
	]);

/** Sections whose determination may read code. */
const SECTIONS_USING_CODE: ReadonlySet<OverviewSection> = new Set([
	"featureSnapshot",
	"techStack",
	"projectTypes",
]);

/** Sections whose determination may read documents, records and transcripts. */
const SECTIONS_USING_DOCUMENTS: ReadonlySet<OverviewSection> = new Set([
	"brief",
	"goals",
	"featureSnapshot",
	"projectTypes",
]);

// ---------------------------------------------------------------------------
// The section plan: what a refresh may do for one section
// ---------------------------------------------------------------------------

/** Verified source availability, read fresh at the start of a refresh. */
export interface OverviewSourceAvailability {
	codebaseState: OverviewCodebaseState;
	/** A repository is being indexed right now. */
	codeWorkInFlight: boolean;
	/** A supplied source is still being extracted or crawled. */
	documentWorkInFlight: boolean;
	/**
	 * The project has supplied sources to read goals and features from:
	 * files, transcripts, links, connected chats or PM records.
	 */
	hasDocumentSources: boolean;
}

export interface OverviewSectionPlan {
	outcome: OverviewSectionOutcomeEntry;
	/** As Is determinations and flags may be produced. */
	determine: boolean;
	/** To Be additions may be produced. */
	recommendToBe: boolean;
	/**
	 * A Stale flag may rest on the absence of something from code: only when
	 * the codebase is readable and nothing is being indexed. Otherwise a flag
	 * needs evidence of its own.
	 */
	absenceFlagsAllowed: boolean;
}

export interface PlanOverviewSectionInput {
	mode: OverviewRefreshMode;
	section: OverviewSection;
	availability: OverviewSourceAvailability;
	/** Length of the canonical Brief. */
	briefChars: number;
	/** Anything to ground a recommendation besides the Brief itself. */
	hasContextBeyondBrief: boolean;
}

const NOT_ATTEMPTED: OverviewSectionPlan = {
	outcome: { outcome: "NOT_ATTEMPTED" },
	determine: false,
	recommendToBe: false,
	absenceFlagsAllowed: false,
};

/**
 * What a refresh in `mode` may produce for `section`, and the section's
 * outcome. Computed from verified availability only.
 *
 * - Determine from Context: As Is and flags. A section whose sources are
 *   verifiably absent is Insufficient Context with the reasons; one whose
 *   sources are still being processed is Context Processing.
 * - Recommend To Be: To Be additions only, never Insufficient Context. A Brief
 *   under the threshold with nothing else to read is Brief Too Thin. The Brief
 *   itself is never rewritten.
 * - Do Both: both. The outcome is the determination's; To Be additions are
 *   still produced in a section whose determination lacked a source.
 */
export function planOverviewSection(
	input: PlanOverviewSectionInput,
): OverviewSectionPlan {
	const { mode, section } = input;
	const determineMode = mode !== "RECOMMEND_TO_BE";
	const toBeMode = mode !== "DETERMINE_FROM_CONTEXT" && section !== "brief";

	if (!determineMode && !toBeMode) {
		return NOT_ATTEMPTED;
	}

	const briefTooThin =
		input.briefChars < OVERVIEW_BRIEF_TOO_THIN_CHARS &&
		!input.hasContextBeyondBrief;
	const recommendToBe = toBeMode && !briefTooThin;

	if (!determineMode) {
		return {
			outcome: briefTooThin
				? { outcome: "BRIEF_TOO_THIN" }
				: { outcome: "DETERMINED" },
			determine: false,
			recommendToBe,
			absenceFlagsAllowed: false,
		};
	}

	const determination = planDetermination(section, input.availability);
	return { ...determination, recommendToBe };
}

function planDetermination(
	section: OverviewSection,
	availability: OverviewSourceAvailability,
): Omit<OverviewSectionPlan, "recommendToBe"> {
	const usesCode = SECTIONS_USING_CODE.has(section);
	const usesDocuments = SECTIONS_USING_DOCUMENTS.has(section);
	const { codebaseState } = availability;

	const codeProcessing =
		codebaseState === "not-indexed" ||
		(codebaseState === "available" && availability.codeWorkInFlight);
	const codeReady = codebaseState === "available" && !codeProcessing;
	const documentsReady =
		availability.hasDocumentSources && !availability.documentWorkInFlight;

	if (
		(usesCode && codeProcessing) ||
		(usesDocuments && availability.documentWorkInFlight)
	) {
		return {
			outcome: { outcome: "CONTEXT_PROCESSING" },
			determine: false,
			absenceFlagsAllowed: false,
		};
	}

	// The Brief is replaced only from sources beyond itself; code counts.
	const briefCanReadCode = section === "brief" && codeReady;
	if ((usesCode && codeReady) || (usesDocuments && documentsReady)) {
		return {
			outcome: { outcome: "DETERMINED" },
			determine: true,
			absenceFlagsAllowed: usesCode && codeReady,
		};
	}
	if (briefCanReadCode) {
		return {
			outcome: { outcome: "DETERMINED" },
			determine: true,
			absenceFlagsAllowed: false,
		};
	}

	const reasons: OverviewInsufficientContextReason[] = [];
	if (usesDocuments && !availability.hasDocumentSources) {
		reasons.push("no-documents");
	}
	if (usesCode && CODEBASE_INSUFFICIENT_REASONS.has(codebaseState)) {
		reasons.push(codebaseState as OverviewInsufficientContextReason);
	}
	const [first, ...rest] = reasons;
	return {
		outcome: {
			outcome: "INSUFFICIENT_CONTEXT",
			// Never empty: a section that reaches here lacks a source it reads.
			reasons: [first ?? "no-documents", ...rest],
		},
		determine: false,
		absenceFlagsAllowed: false,
	};
}

// ---------------------------------------------------------------------------
// As Is evidence
// ---------------------------------------------------------------------------

const CODE_EVIDENCE_KINDS: ReadonlySet<OverviewEvidenceReference["kind"]> =
	new Set(["CODE_FILE", "CODE_MANIFEST"]);

/**
 * The references in `evidence` that may support an As Is classification in
 * `section`. A document Fabric generated never counts: it may restate the
 * Overview it would confirm. Tech Stack needs code. An Overview item is never
 * a source at all, so an item that came from an accepted recommendation
 * cannot confirm itself either.
 */
export function asIsEvidenceFor(
	section: OverviewSection,
	evidence: OverviewEvidence,
): OverviewEvidence {
	return evidence.filter((reference) => {
		if (reference.kind === "GENERATED_DOCUMENT") {
			return false;
		}
		return (
			section !== "techStack" || CODE_EVIDENCE_KINDS.has(reference.kind)
		);
	});
}

// ---------------------------------------------------------------------------
// The Brief's canonical form
// ---------------------------------------------------------------------------

/** Null equals empty and surrounding whitespace never counts. */
export function canonicalOverviewDescription(
	description: string | null | undefined,
): string {
	return (description ?? "").trim();
}

/** The base a Brief replacement is generated from and decided against. */
export function overviewDescriptionHash(
	description: string | null | undefined,
): string {
	return createHash("sha256")
		.update(canonicalOverviewDescription(description), "utf8")
		.digest("hex");
}

// ---------------------------------------------------------------------------
// Identity across refreshes
// ---------------------------------------------------------------------------

export type OverviewIdentityTarget =
	| { section: OverviewItemSection; kind: "ADD_ITEM"; label: string }
	| {
			section: OverviewItemSection;
			kind: "UPDATE_ITEM";
			itemId: string;
			revision: number;
	  }
	| {
			section: OverviewItemSection;
			kind: "FLAG_ITEM";
			itemId: string;
			revision: number;
			flagType: OverviewFlagType;
			conflictSubject: OverviewConflictSubject;
	  }
	| { section: "brief"; kind: "REPLACE_BRIEF"; descriptionHash: string };

/**
 * Who a recommendation is about: section, kind and target — the item with its
 * revision, the normalized label of an addition, or the Brief's description
 * hash — plus a flag's type and what it says is in conflict. The proposed
 * value is never part of it: a model words the same recommendation
 * differently on every run.
 */
export function overviewIdentityKey(target: OverviewIdentityTarget): string {
	let parts: (string | number)[];
	switch (target.kind) {
		case "ADD_ITEM":
			parts = [
				target.section,
				target.kind,
				overviewLabelKey(target.label),
			];
			break;
		case "UPDATE_ITEM":
			parts = [
				target.section,
				target.kind,
				target.itemId,
				target.revision,
			];
			break;
		case "FLAG_ITEM":
			parts = [
				target.section,
				target.kind,
				target.itemId,
				target.revision,
				target.flagType,
				target.conflictSubject,
			];
			break;
		case "REPLACE_BRIEF":
			parts = [target.section, target.kind, target.descriptionHash];
			break;
	}
	return `ovr1:${createHash("sha256").update(JSON.stringify(parts), "utf8").digest("hex")}`;
}

// ---------------------------------------------------------------------------
// The result contract
// ---------------------------------------------------------------------------

/** An existing item as a refresh reads it. */
export interface OverviewRefreshItem {
	id: string;
	section: OverviewItemSection;
	label: string;
	classification: OverviewClassification;
	horizon: OverviewGoalHorizon | null;
	revision: number;
	origin: OverviewItemOrigin;
}

/** What a recommendation was generated from; compared again at completion. */
export type OverviewRecommendationBase =
	| { kind: "ITEM_REVISION"; itemId: string; revision: number }
	| { kind: "DESCRIPTION_HASH"; descriptionHash: string }
	/** An addition: no accepted item had this normalized label. */
	| { kind: "NO_ITEM_WITH_LABEL"; labelKey: string };

export interface OverviewRefreshRecommendation {
	section: OverviewSection;
	kind: OverviewRecommendationKind;
	/** The item an update or flag is about; null for an addition or the Brief. */
	targetItemId: string | null;
	targetLabelSnapshot: string | null;
	base: OverviewRecommendationBase;
	/** `overviewProposedValueSchema`; null for a flag. */
	proposedValue: OverviewProposedValue | null;
	/** `overviewFlagDetailSchema`; flags only. */
	flagDetail: OverviewFlagDetail | null;
	rationale: string;
	/** In [0, 1]. */
	confidence: number;
	/** `overviewEvidenceSchema`; every reference carries `sourceUpdatedAt`. */
	evidence: OverviewEvidence;
	identityKey: string;
}

export type OverviewVerdictKind = "NO_CHANGE" | "UPDATE_ITEM" | "FLAG_ITEM";

/**
 * What a verdict concluded, in the terms two verdicts are compared in. A later
 * refresh supersedes an undecided recommendation only when its signature for
 * the same item differs.
 */
export interface OverviewVerdictSignature {
	kind: OverviewVerdictKind;
	flagType: OverviewFlagType | null;
	conflictSubject: OverviewConflictSubject | null;
	classification: OverviewClassification | null;
	horizon: OverviewGoalHorizon | null;
	/** `overviewLabelKey` of each proposed label, joined; never the wording. */
	labelKey: string | null;
}

/** The explicit verdict a refresh reached for one existing item. */
export interface OverviewItemVerdict {
	section: OverviewItemSection;
	itemId: string;
	/** The item revision the verdict was reached on. */
	revision: number;
	signature: OverviewVerdictSignature;
	/** A stable string of `signature`, for equality. */
	signatureKey: string;
}

/** What one refresh produced. JSON-safe and bounded by the caps. */
export interface OverviewRefreshResult {
	/** Every section; valid against `overviewSectionOutcomesSchema`. */
	sectionOutcomes: OverviewSectionOutcomes;
	/** Valid against `overviewSourceCategoriesSchema`. */
	sourceCategories: OverviewSourceCategories;
	recommendations: OverviewRefreshRecommendation[];
	/** At most one per item. */
	verdicts: OverviewItemVerdict[];
}

// ---------------------------------------------------------------------------
// Validation of a section's model output
// ---------------------------------------------------------------------------

/** One addition a model proposed, its source ids already resolved. */
export interface OverviewRawAddition {
	label: string;
	classification: "AS_IS" | "TO_BE";
	horizon: OverviewGoalHorizon | null;
	rationale: string;
	confidence: number;
	evidence: OverviewEvidence;
}

/** One verdict a model returned for an existing item. */
export interface OverviewRawVerdict {
	/** The item's id; an id the section does not hold is dropped. */
	itemId: string;
	action: "NO_CHANGE" | "UPDATE" | "FLAG_STALE" | "FLAG_CONFLICTING";
	/** Flags only. */
	conflictSubject: OverviewConflictSubject | null;
	/** An update's new labels; a text flag's suggestion in the first. */
	labels: string[];
	/** Null keeps the item's. */
	classification: OverviewClassification | null;
	/** Goals only; null keeps the item's. */
	horizon: OverviewGoalHorizon | null;
	rationale: string;
	confidence: number;
	evidence: OverviewEvidence;
}

type OverviewDropReason =
	| "UNKNOWN_ITEM"
	| "LABEL_INVALID"
	| "PROJECT_TYPE_NOT_IN_LIST"
	| "AS_IS_WITHOUT_EVIDENCE"
	| "NOT_ALLOWED_IN_MODE"
	| "FLAG_WITHOUT_EVIDENCE"
	| "FLAG_INVALID"
	| "DUPLICATES_EXISTING_ITEM"
	| "DUPLICATE"
	| "OVER_CAP";

export interface ValidateOverviewSectionInput {
	section: OverviewItemSection;
	plan: OverviewSectionPlan;
	/** The section's existing items the model was shown. */
	items: OverviewRefreshItem[];
	additions: OverviewRawAddition[];
	verdicts: OverviewRawVerdict[];
}

export interface ValidatedOverviewSection {
	recommendations: OverviewRefreshRecommendation[];
	verdicts: OverviewItemVerdict[];
	/** Count per reason, for logs. Never content. */
	dropped: Partial<Record<OverviewDropReason, number>>;
}

function labelLimit(section: OverviewItemSection): number {
	return section === "goals"
		? OVERVIEW_REFRESH_CAPS.goalLabelLength
		: OVERVIEW_REFRESH_CAPS.listLabelLength;
}

/** A label's bytes as stored: trimmed, non-empty, within the bound. */
function cleanLabel(section: OverviewItemSection, raw: string): string | null {
	const label = raw.trim();
	if (label.length === 0 || label.length > labelLimit(section)) {
		return null;
	}
	return label;
}

function isProjectType(label: string): boolean {
	return (OVERVIEW_PROJECT_TYPES as readonly string[]).includes(label);
}

function cleanRationale(raw: string): string {
	return raw.trim().slice(0, OVERVIEW_REFRESH_CAPS.rationaleLength);
}

function cleanConfidence(raw: number): number {
	if (!Number.isFinite(raw)) {
		return 0.5;
	}
	return Math.min(1, Math.max(0, raw));
}

/** One evidence source, whatever revision of it a reference cites. */
export function overviewEvidenceKey(reference: {
	kind: string;
	sourceId: string;
}): string {
	return `${reference.kind}:${reference.sourceId}`;
}

function cleanEvidence(evidence: OverviewEvidence): OverviewEvidence {
	const seen = new Set<string>();
	const kept: OverviewEvidence = [];
	for (const reference of evidence) {
		const key = overviewEvidenceKey(reference);
		if (seen.has(key)) {
			continue;
		}
		seen.add(key);
		kept.push(reference);
		if (kept.length === OVERVIEW_REFRESH_CAPS.evidencePerRecommendation) {
			break;
		}
	}
	return kept;
}

function signatureKeyOf(signature: OverviewVerdictSignature): string {
	return JSON.stringify([
		signature.kind,
		signature.flagType,
		signature.conflictSubject,
		signature.classification,
		signature.horizon,
		signature.labelKey,
	]);
}

function verdictOf(
	section: OverviewItemSection,
	item: OverviewRefreshItem,
	signature: OverviewVerdictSignature,
): OverviewItemVerdict {
	return {
		section,
		itemId: item.id,
		revision: item.revision,
		signature,
		signatureKey: signatureKeyOf(signature),
	};
}

const NO_CHANGE_SIGNATURE: OverviewVerdictSignature = {
	kind: "NO_CHANGE",
	flagType: null,
	conflictSubject: null,
	classification: null,
	horizon: null,
	labelKey: null,
};

type CheckedVerdict =
	| {
			ok: true;
			verdict: OverviewItemVerdict;
			recommendation: OverviewRefreshRecommendation | null;
			asIs: boolean;
	  }
	| { ok: false; reason: OverviewDropReason };

function checkVerdict(
	input: ValidateOverviewSectionInput,
	item: OverviewRefreshItem,
	raw: OverviewRawVerdict,
): CheckedVerdict {
	const { section, plan } = input;
	const rationale = cleanRationale(raw.rationale);
	const confidence = cleanConfidence(raw.confidence);
	const evidence = cleanEvidence(raw.evidence);

	if (raw.action === "NO_CHANGE") {
		return {
			ok: true,
			verdict: verdictOf(section, item, NO_CHANGE_SIGNATURE),
			recommendation: null,
			asIs: false,
		};
	}

	if (raw.action === "UPDATE") {
		if (raw.labels.length === 0) {
			return { ok: false, reason: "LABEL_INVALID" };
		}
		const maxItems =
			section === "goals" ? OVERVIEW_REFRESH_CAPS.itemsPerUpdate : 1;
		if (raw.labels.length > maxItems) {
			return { ok: false, reason: "LABEL_INVALID" };
		}
		const labels: string[] = [];
		for (const rawLabel of raw.labels) {
			const label = cleanLabel(section, rawLabel);
			if (label === null) {
				return { ok: false, reason: "LABEL_INVALID" };
			}
			if (section === "projectTypes" && !isProjectType(label)) {
				return { ok: false, reason: "PROJECT_TYPE_NOT_IN_LIST" };
			}
			labels.push(label);
		}
		const classification = raw.classification ?? item.classification;
		const horizon =
			section === "goals"
				? (raw.horizon ?? item.horizon ?? "UNSPECIFIED")
				: null;

		// Determine never moves an item to To Be; only a mode that recommends
		// To Be may.
		if (
			classification === "TO_BE" &&
			item.classification !== "TO_BE" &&
			!plan.recommendToBe
		) {
			return { ok: false, reason: "NOT_ALLOWED_IN_MODE" };
		}
		if (
			classification === "AS_IS" &&
			asIsEvidenceFor(section, evidence).length === 0
		) {
			return { ok: false, reason: "AS_IS_WITHOUT_EVIDENCE" };
		}

		const unchanged =
			labels.length === 1 &&
			labels[0] === item.label &&
			classification === item.classification &&
			horizon ===
				(section === "goals" ? (item.horizon ?? "UNSPECIFIED") : null);
		if (unchanged) {
			return {
				ok: true,
				verdict: verdictOf(section, item, NO_CHANGE_SIGNATURE),
				recommendation: null,
				asIs: false,
			};
		}

		const values: OverviewItemValue[] = labels.map((label) => ({
			label,
			classification,
			...(horizon ? { horizon } : {}),
		}));
		const signature: OverviewVerdictSignature = {
			kind: "UPDATE_ITEM",
			flagType: null,
			conflictSubject: null,
			classification,
			horizon,
			labelKey: labels.map(overviewLabelKey).join("\n"),
		};
		return {
			ok: true,
			asIs: classification === "AS_IS",
			verdict: verdictOf(section, item, signature),
			recommendation: {
				section,
				kind: "UPDATE_ITEM",
				targetItemId: item.id,
				targetLabelSnapshot: item.label,
				base: {
					kind: "ITEM_REVISION",
					itemId: item.id,
					revision: item.revision,
				},
				proposedValue: { kind: "UPDATE_ITEM", items: values },
				flagDetail: null,
				rationale,
				confidence,
				evidence,
				identityKey: overviewIdentityKey({
					section,
					kind: "UPDATE_ITEM",
					itemId: item.id,
					revision: item.revision,
				}),
			},
		};
	}

	// A flag.
	const flagType: OverviewFlagType =
		raw.action === "FLAG_STALE" ? "STALE" : "CONFLICTING";
	const subject = raw.conflictSubject;
	if (subject === null || (subject === "HORIZON" && section !== "goals")) {
		return { ok: false, reason: "FLAG_INVALID" };
	}
	if (evidence.length === 0 && !plan.absenceFlagsAllowed) {
		return { ok: false, reason: "FLAG_WITHOUT_EVIDENCE" };
	}
	let flagDetail: OverviewFlagDetail;
	let suggestion: string | null = null;
	if (subject === "TEXT") {
		const suggested = raw.labels[0]
			? cleanLabel(section, raw.labels[0])
			: null;
		if (
			suggested !== null &&
			section === "projectTypes" &&
			!isProjectType(suggested)
		) {
			return { ok: false, reason: "PROJECT_TYPE_NOT_IN_LIST" };
		}
		suggestion = suggested;
		flagDetail = {
			flagType,
			conflictSubject: "TEXT",
			...(suggested !== null ? { suggestedValue: suggested } : {}),
		};
	} else if (subject === "CLASSIFICATION") {
		const suggested = raw.classification;
		// As for an update: only a mode that recommends To Be may suggest
		// moving an item there.
		if (
			suggested === "TO_BE" &&
			item.classification !== "TO_BE" &&
			!plan.recommendToBe
		) {
			return { ok: false, reason: "NOT_ALLOWED_IN_MODE" };
		}
		if (
			suggested === "AS_IS" &&
			asIsEvidenceFor(section, evidence).length === 0
		) {
			return { ok: false, reason: "AS_IS_WITHOUT_EVIDENCE" };
		}
		suggestion = suggested;
		flagDetail = {
			flagType,
			conflictSubject: "CLASSIFICATION",
			...(suggested !== null ? { suggestedValue: suggested } : {}),
		};
	} else {
		const suggested = raw.horizon;
		suggestion = suggested;
		flagDetail = {
			flagType,
			conflictSubject: "HORIZON",
			...(suggested !== null ? { suggestedValue: suggested } : {}),
		};
	}
	const signature: OverviewVerdictSignature = {
		kind: "FLAG_ITEM",
		flagType,
		conflictSubject: subject,
		classification:
			subject === "CLASSIFICATION"
				? (suggestion as OverviewClassification | null)
				: null,
		horizon:
			subject === "HORIZON"
				? (suggestion as OverviewGoalHorizon | null)
				: null,
		labelKey:
			subject === "TEXT" && suggestion !== null
				? overviewLabelKey(suggestion)
				: null,
	};
	return {
		ok: true,
		asIs: false,
		verdict: verdictOf(section, item, signature),
		recommendation: {
			section,
			kind: "FLAG_ITEM",
			targetItemId: item.id,
			targetLabelSnapshot: item.label,
			base: {
				kind: "ITEM_REVISION",
				itemId: item.id,
				revision: item.revision,
			},
			proposedValue: null,
			flagDetail,
			rationale,
			confidence,
			evidence,
			identityKey: overviewIdentityKey({
				section,
				kind: "FLAG_ITEM",
				itemId: item.id,
				revision: item.revision,
				flagType,
				conflictSubject: subject,
			}),
		},
	};
}

/**
 * Validate one section's model output against the section's items and plan.
 * An invalid recommendation is dropped and the rest of the section survives.
 *
 * - Verdicts are read only when the plan determines. An unknown item id, an
 *   invalid update or flag, or one the plan does not allow is dropped
 *   together with its verdict: a verdict nobody could act on must never
 *   supersede an undecided recommendation. One verdict per item survives,
 *   an As Is one first.
 * - An addition must name no existing item, keep within the label bound and,
 *   for Project Types, the fixed list. As Is needs As Is evidence and a plan
 *   that determines; To Be needs a plan that recommends To Be. When both
 *   propose the same label, As Is wins.
 */
export function validateOverviewSectionOutput(
	input: ValidateOverviewSectionInput,
): ValidatedOverviewSection {
	const { section, plan, items } = input;
	const dropped: Partial<Record<OverviewDropReason, number>> = {};
	const drop = (reason: OverviewDropReason) => {
		dropped[reason] = (dropped[reason] ?? 0) + 1;
	};

	const itemsById = new Map(items.map((item) => [item.id, item]));
	const recommendations: OverviewRefreshRecommendation[] = [];
	const verdicts: OverviewItemVerdict[] = [];

	if (plan.determine) {
		const chosen = new Map<string, Extract<CheckedVerdict, { ok: true }>>();
		for (const raw of input.verdicts) {
			const item = itemsById.get(raw.itemId);
			if (!item) {
				drop("UNKNOWN_ITEM");
				continue;
			}
			const checked = checkVerdict(input, item, raw);
			if (!checked.ok) {
				drop(checked.reason);
				continue;
			}
			const existing = chosen.get(item.id);
			if (!existing) {
				chosen.set(item.id, checked);
			} else if (checked.asIs && !existing.asIs) {
				chosen.set(item.id, checked);
				drop("DUPLICATE");
			} else {
				drop("DUPLICATE");
			}
		}
		for (const checked of chosen.values()) {
			verdicts.push(checked.verdict);
			if (checked.recommendation) {
				recommendations.push(checked.recommendation);
			}
		}
	} else {
		for (const _ of input.verdicts) {
			drop("NOT_ALLOWED_IN_MODE");
		}
	}

	const existingKeys = new Set(
		items.map((item) => overviewLabelKey(item.label)),
	);
	const additionsByKey = new Map<string, OverviewRefreshRecommendation>();
	for (const raw of input.additions) {
		const label = cleanLabel(section, raw.label);
		if (label === null) {
			drop("LABEL_INVALID");
			continue;
		}
		if (section === "projectTypes" && !isProjectType(label)) {
			drop("PROJECT_TYPE_NOT_IN_LIST");
			continue;
		}
		const labelKey = overviewLabelKey(label);
		if (existingKeys.has(labelKey)) {
			drop("DUPLICATES_EXISTING_ITEM");
			continue;
		}
		const asIs = raw.classification === "AS_IS";
		if (asIs ? !plan.determine : !plan.recommendToBe) {
			drop("NOT_ALLOWED_IN_MODE");
			continue;
		}
		const evidence = cleanEvidence(raw.evidence);
		if (asIs && asIsEvidenceFor(section, evidence).length === 0) {
			drop("AS_IS_WITHOUT_EVIDENCE");
			continue;
		}
		const previous = additionsByKey.get(labelKey);
		if (previous) {
			const previousAsIs =
				previous.proposedValue?.kind === "ADD_ITEM" &&
				previous.proposedValue.item.classification === "AS_IS";
			drop("DUPLICATE");
			if (previousAsIs || !asIs) {
				continue;
			}
		}
		const horizon =
			section === "goals" ? (raw.horizon ?? "UNSPECIFIED") : null;
		additionsByKey.set(labelKey, {
			section,
			kind: "ADD_ITEM",
			targetItemId: null,
			targetLabelSnapshot: null,
			base: { kind: "NO_ITEM_WITH_LABEL", labelKey },
			proposedValue: {
				kind: "ADD_ITEM",
				item: {
					label,
					classification: raw.classification,
					...(horizon ? { horizon } : {}),
				},
			},
			flagDetail: null,
			rationale: cleanRationale(raw.rationale),
			confidence: cleanConfidence(raw.confidence),
			evidence,
			identityKey: overviewIdentityKey({
				section,
				kind: "ADD_ITEM",
				label,
			}),
		});
	}
	const additions = [...additionsByKey.values()];
	for (const _ of additions.slice(
		OVERVIEW_REFRESH_CAPS.additionsPerSection,
	)) {
		drop("OVER_CAP");
	}
	recommendations.push(
		...additions.slice(0, OVERVIEW_REFRESH_CAPS.additionsPerSection),
	);

	return { recommendations, verdicts, dropped };
}

// ---------------------------------------------------------------------------
// Validation of a Brief replacement
// ---------------------------------------------------------------------------

export interface ValidateOverviewBriefInput {
	plan: OverviewSectionPlan;
	/** The description as read when the proposal was generated. */
	description: string | null;
	text: string;
	rationale: string;
	confidence: number;
	evidence: OverviewEvidence;
}

/**
 * A Brief replacement, or null when there is none to make. It needs a plan
 * that determines, text within the bound that differs from the current Brief
 * in canonical form, and a source beyond the Brief that Fabric did not itself
 * generate.
 */
export function validateOverviewBriefProposal(
	input: ValidateOverviewBriefInput,
): OverviewRefreshRecommendation | null {
	if (!input.plan.determine) {
		return null;
	}
	const text = input.text.trim();
	if (
		text.length === 0 ||
		text.length > OVERVIEW_REFRESH_CAPS.briefLength ||
		text === canonicalOverviewDescription(input.description)
	) {
		return null;
	}
	const evidence = cleanEvidence(input.evidence);
	if (asIsEvidenceFor("brief", evidence).length === 0) {
		return null;
	}
	const descriptionHash = overviewDescriptionHash(input.description);
	return {
		section: "brief",
		kind: "REPLACE_BRIEF",
		targetItemId: null,
		targetLabelSnapshot: null,
		base: { kind: "DESCRIPTION_HASH", descriptionHash },
		proposedValue: { kind: "REPLACE_BRIEF", text },
		flagDetail: null,
		rationale: cleanRationale(input.rationale),
		confidence: cleanConfidence(input.confidence),
		evidence,
		identityKey: overviewIdentityKey({
			section: "brief",
			kind: "REPLACE_BRIEF",
			descriptionHash,
		}),
	};
}
