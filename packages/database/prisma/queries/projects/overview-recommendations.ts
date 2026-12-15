/**
 * Deciding Overview recommendations (Fizzy #2188): accept (as proposed or
 * edited), reject, keep a flag, or remove a flagged item.
 *
 * One call decides a list of explicit ids in ONE transaction under the
 * project row lock, after sync. Each id gets a typed outcome; a refusal is an
 * outcome, never a thrown error, so the valid ids of the same call still
 * apply and the OUTDATED marks a refusal writes still commit.
 *
 * Accept is a compare-and-set:
 *
 *  - the recommendation moves PENDING → DECIDED by a conditional update on
 *    `status = PENDING`, project and organization, and only that update's
 *    count says it was this call that decided it;
 *  - before it, the base it was generated from must still hold: the target
 *    item's revision, the canonical description hash for the Brief, or "no
 *    item with this normalized label" for an addition. A moved base marks the
 *    recommendation OUTDATED and nothing else is written.
 *
 * Every value an accept writes as As Is passes the As Is rule (see
 * `landClassification`), a text flag's new label on an As Is item included.
 *
 * The item writes reuse the in-transaction helpers of `overview-items.ts`.
 * Each touched section's legacy column is rewritten ONCE, at the end, from
 * the items as they stand after every decision of the call. Every write
 * filters on, and every insert carries, the organization read from the
 * locked project row, never the caller's session one.
 *
 * Suppression. A REJECT or KEEP decision suppresses its identity key in later
 * refreshes (see `completeOverviewRefreshRun`), so KEEP and REJECT never touch
 * the item, its revision included: a flag's key names the revision.
 */

import {
	isOverviewItemSection,
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_EDIT_BOUNDS,
	OVERVIEW_ITEM_SECTIONS,
	OVERVIEW_RECOMMENDATION_KINDS,
	OVERVIEW_SECTIONS,
	type OverviewClassification,
	type OverviewDecision,
	type OverviewGoalHorizon,
	type OverviewItemSection,
	type OverviewRecommendationKind,
	type OverviewSection,
	oneOf,
	overviewLabelKey,
} from "@repo/utils/project-overview";
import {
	asIsEvidenceFor,
	overviewDescriptionHash,
	overviewEvidenceKey,
} from "../../../src/project-overview-rules";
import {
	type OverviewEvidence,
	type OverviewFlagDetail,
	type OverviewProposedValue,
	overviewEvidenceSchema,
	overviewFlagDetailSchema,
	parseOverviewProposedValue,
} from "../../../src/project-overview-schema";
import { projectGoals } from "../../../src/project-overview-sync";
import type { Prisma } from "../../client";
import {
	checkOverviewItemLabel,
	type OverviewItemInvalidReason,
	type OverviewItemRecord,
	type OverviewLockedWrite,
	type OverviewScope,
	type OverviewWriteOptions,
	type OverviewWriteUnavailable,
	outdatePendingOverviewRecommendations,
	readOverviewItems,
	repositionOverviewItems,
	sectionItems,
	withOverviewProjectLock,
	writeOverviewSectionColumn,
} from "./overview-items";
import { isOverviewTransientError } from "./overview-refresh-runs";

/** The most ids one decide call carries: one value with the portal (Fizzy #2188). */
export { OVERVIEW_DECISION_MAX_IDS } from "@repo/utils/project-overview";

/** `statusReason` written when a decision finds the base moved. */
const OUTDATED = {
	ITEM_CHANGED: "ITEM_CHANGED",
	ITEM_REMOVED: "ITEM_REMOVED",
	BRIEF_CHANGED: "BRIEF_CHANGED",
	ITEM_EXISTS: "ITEM_ALREADY_EXISTS",
} as const;

type OverviewOutdatedReason = (typeof OUTDATED)[keyof typeof OUTDATED];

const {
	goalsColumnLength: GOALS_COLUMN_MAX_LENGTH,
	listEntries: LIST_MAX_ENTRIES,
} = OVERVIEW_ITEM_EDIT_BOUNDS;

/**
 * The value a reviewer put in place of the proposed one, by what it edits:
 *
 *  - `text`: an addition's label, the label of an update that proposes one
 *    item, a text flag's resolution, or the Brief's text;
 *  - `labels`: the labels of an update, one per proposed item, in order;
 *  - `classification`: a classification flag's resolution;
 *  - `horizon`: a horizon flag's resolution.
 */
export type OverviewEditedValue =
	| { field: "text"; value: string }
	| { field: "labels"; value: string[] }
	| { field: "classification"; value: OverviewClassification }
	| { field: "horizon"; value: OverviewGoalHorizon };

export interface OverviewDecisionRequest {
	recommendationId: string;
	decision: OverviewDecision;
	/** Accept only. */
	editedValue?: OverviewEditedValue;
	/**
	 * Accept only: store an As Is proposal, or an As Is item's text a flag
	 * replaces, as As Is even when no qualifying evidence source remains.
	 * The reviewer's explicit confirmation.
	 */
	confirmAsCurrent?: boolean;
}

/** Why one decision was refused; the recommendation stays as it was. */
export type OverviewDecisionInvalidReason =
	| OverviewItemInvalidReason
	/** No such recommendation on this project (or not one the caller sees). */
	| "not_found"
	/** The id appears more than once in the call. */
	| "duplicate_id"
	/** This decision does not apply to this kind of recommendation. */
	| "decision_not_applicable"
	/** The edited value does not fit this recommendation or decision. */
	| "edit_not_applicable"
	/** Accepting a flag needs a suggested or an edited value. */
	| "flag_needs_resolution"
	/** An edited addition's label is already an item of the section. */
	| "duplicate_label"
	| "empty_brief"
	| "brief_too_long"
	/**
	 * The recommendation cites evidence the decider may not open, so its text
	 * is withheld from them: they may reject it or keep a flag, never apply or
	 * remove what they cannot read.
	 */
	| "evidence_restricted"
	/** The stored recommendation does not parse; it cannot be decided. */
	| "unreadable_recommendation";

/** The typed result of one id. Never an HTTP error: the caller maps it. */
export type OverviewDecisionResult = { recommendationId: string } & (
	| {
			outcome: "APPLIED";
			section: OverviewSection;
			/** The item the accept created or changed; null for the Brief. */
			itemId: string | null;
			/** What the item landed as, after the As Is rule; null for the Brief. */
			classification: OverviewClassification | null;
			/** The reviewer's confirmation decided an As Is classification. */
			confirmedAsCurrent: boolean;
			edited: boolean;
	  }
	| { outcome: "REJECTED"; section: OverviewSection }
	| { outcome: "KEPT"; section: OverviewSection }
	| { outcome: "REMOVED"; section: OverviewSection; itemId: string }
	| { outcome: "OUTDATED"; statusReason: string | null }
	| { outcome: "SUPERSEDED"; statusReason: string | null }
	| {
			outcome: "ALREADY_DECIDED";
			decision: string | null;
			decidedAt: Date | null;
			decidedBy: { id: string; name: string } | null;
	  }
	| { outcome: "INVALID"; reason: OverviewDecisionInvalidReason }
);

export type DecideOverviewRecommendationsResult =
	| {
			status: "ok";
			/** The organization read from the locked project row. */
			organizationId: string;
			/** One per requested id, in request order. */
			results: OverviewDecisionResult[];
			/** The sections whose legacy column this call rewrote. */
			columnsWritten: OverviewItemSection[];
			/** Whether `Project.description` was written. */
			briefWritten: boolean;
	  }
	| OverviewWriteUnavailable;

export interface DecideOverviewRecommendationsInput {
	projectId: string;
	/** The person deciding. */
	decidedById: string;
	decisions: readonly OverviewDecisionRequest[];
	/**
	 * The Brief's bound: what `projects.update` accepts for `description`.
	 * The API owns that bound and passes it in.
	 */
	briefMaxLength: number;
	/**
	 * For each evidence list, whether it cites a source the decider may not
	 * open. Called under the project lock with the locked transaction, so the
	 * verdict reflects the sources as they are when the decision is written,
	 * and its reads use that transaction's connection, never another one from
	 * the pool. A missing or non-`false` answer counts as withheld. The API
	 * owns the permission rules and passes them in; every transport must.
	 */
	citesWithheldEvidence: (
		tx: Prisma.TransactionClient,
		evidence: ReadonlyArray<OverviewEvidence>,
	) => Promise<readonly boolean[]>;
	/** The clock; tests pass one. */
	now?: Date;
}

const RECOMMENDATION_SELECT = {
	id: true,
	section: true,
	kind: true,
	targetItemId: true,
	baseRevision: true,
	baseDescriptionHash: true,
	proposedValue: true,
	flagDetail: true,
	rationale: true,
	confidence: true,
	evidence: true,
	status: true,
	statusReason: true,
	decision: true,
	decidedAt: true,
	decidedBy: { select: { id: true, name: true } },
} as const satisfies Prisma.ProjectOverviewRecommendationSelect;

type RecommendationRow = Prisma.ProjectOverviewRecommendationGetPayload<{
	select: typeof RECOMMENDATION_SELECT;
}>;

interface ParsedRow {
	row: RecommendationRow;
	section: OverviewSection;
	kind: OverviewRecommendationKind;
	proposedValue: OverviewProposedValue | null;
	flagDetail: OverviewFlagDetail | null;
	evidence: OverviewEvidence;
}

function parseRow(row: RecommendationRow): ParsedRow | null {
	const section = oneOf(OVERVIEW_SECTIONS, row.section);
	const kind = oneOf(OVERVIEW_RECOMMENDATION_KINDS, row.kind);
	if (!section || !kind) {
		return null;
	}
	try {
		const proposedValue = parseOverviewProposedValue(
			kind,
			row.proposedValue,
		);
		const flagDetail =
			kind === "FLAG_ITEM"
				? overviewFlagDetailSchema.parse(row.flagDetail)
				: null;
		const evidence =
			row.evidence === null
				? []
				: overviewEvidenceSchema.parse(row.evidence);
		if ((kind === "REPLACE_BRIEF") !== (section === "brief")) {
			return null;
		}
		return { row, section, kind, proposedValue, flagDetail, evidence };
	} catch {
		return null;
	}
}

/** How a closed recommendation reads to the caller. */
function closedOutcome(row: RecommendationRow): OverviewDecisionResult | null {
	switch (row.status) {
		case "DECIDED":
			return {
				recommendationId: row.id,
				outcome: "ALREADY_DECIDED",
				decision: row.decision,
				decidedAt: row.decidedAt,
				decidedBy: row.decidedBy
					? { id: row.decidedBy.id, name: row.decidedBy.name }
					: null,
			};
		case "OUTDATED":
			return {
				recommendationId: row.id,
				outcome: "OUTDATED",
				statusReason: row.statusReason,
			};
		case "SUPERSEDED":
			return {
				recommendationId: row.id,
				outcome: "SUPERSEDED",
				statusReason: row.statusReason,
			};
		default:
			return null;
	}
}

// ---------------------------------------------------------------------------
// The As Is rule at accept
// ---------------------------------------------------------------------------

/** Which table backs each evidence kind that can support As Is. */
const CONTEXT_KINDS = new Set(["CONTEXT_SOURCE", "TRANSCRIPT", "CODE_FILE"]);
const STORY_KINDS = new Set(["ROADMAP_ITEM", "PM_RECORD"]);
const ANALYSIS_KINDS = new Set(["CODE_MANIFEST"]);

/**
 * The evidence sources that still exist for this project, among those the
 * recommendations cite as As Is evidence. One query per backing table.
 */
async function liveAsIsSources(
	tx: Prisma.TransactionClient,
	projectId: string,
	rows: readonly ParsedRow[],
): Promise<Set<string>> {
	const contextIds = new Set<string>();
	const storyIds = new Set<string>();
	const analysisIds = new Set<string>();
	for (const parsed of rows) {
		for (const reference of asIsEvidenceFor(
			parsed.section,
			parsed.evidence,
		)) {
			if (CONTEXT_KINDS.has(reference.kind)) {
				contextIds.add(reference.sourceId);
			} else if (STORY_KINDS.has(reference.kind)) {
				storyIds.add(reference.sourceId);
			} else if (ANALYSIS_KINDS.has(reference.kind)) {
				analysisIds.add(reference.sourceId);
			}
		}
	}
	const [contexts, stories, analyses] = await Promise.all([
		contextIds.size > 0
			? tx.projectContext.findMany({
					where: { id: { in: [...contextIds] }, projectId },
					select: { id: true },
				})
			: [],
		storyIds.size > 0
			? tx.userStory.findMany({
					where: { id: { in: [...storyIds] }, projectId },
					select: { id: true },
				})
			: [],
		analysisIds.size > 0
			? tx.atlasAnalysis.findMany({
					where: { id: { in: [...analysisIds] }, projectId },
					select: { id: true },
				})
			: [],
	]);
	const live = new Set<string>();
	const existing = {
		context: new Set(contexts.map((row) => row.id)),
		story: new Set(stories.map((row) => row.id)),
		analysis: new Set(analyses.map((row) => row.id)),
	};
	for (const parsed of rows) {
		for (const reference of parsed.evidence) {
			const exists = CONTEXT_KINDS.has(reference.kind)
				? existing.context.has(reference.sourceId)
				: STORY_KINDS.has(reference.kind)
					? existing.story.has(reference.sourceId)
					: ANALYSIS_KINDS.has(reference.kind)
						? existing.analysis.has(reference.sourceId)
						: false;
			if (exists) {
				live.add(overviewEvidenceKey(reference));
			}
		}
	}
	return live;
}

/**
 * What an accepted value lands as. An As Is proposal stays As Is only with
 * a qualifying evidence source that still exists, or with the reviewer's
 * explicit confirmation; otherwise it lands as To Be. A text flag accepted
 * on an As Is item goes through the same rule: its new text is a new value.
 */
function landClassification(
	proposed: OverviewClassification,
	parsed: ParsedRow,
	confirmAsCurrent: boolean,
	live: ReadonlySet<string>,
): { classification: OverviewClassification; confirmedAsCurrent: boolean } {
	if (proposed !== "AS_IS") {
		return { classification: proposed, confirmedAsCurrent: false };
	}
	if (confirmAsCurrent) {
		return { classification: "AS_IS", confirmedAsCurrent: true };
	}
	const supported = asIsEvidenceFor(parsed.section, parsed.evidence).some(
		(reference) => live.has(overviewEvidenceKey(reference)),
	);
	return {
		classification: supported ? "AS_IS" : "TO_BE",
		confirmedAsCurrent: false,
	};
}

// ---------------------------------------------------------------------------
// The call
// ---------------------------------------------------------------------------

type Invalid = { invalid: OverviewDecisionInvalidReason };

function invalid(reason: OverviewDecisionInvalidReason): Invalid {
	return { invalid: reason };
}

function invalidResult(
	recommendationId: string,
	reason: OverviewDecisionInvalidReason,
): OverviewDecisionResult {
	return { recommendationId, outcome: "INVALID", reason };
}

/** The working state of one call, updated as each decision applies. */
interface WorkingState {
	items: OverviewItemRecord[];
	description: string | null;
	touched: Set<OverviewItemSection>;
	briefWritten: boolean;
}

/** The bound a section's items must stay within after a write. */
function checkSectionBound(
	section: OverviewItemSection,
	after: ReadonlyArray<{ section: string; label: string; position: number }>,
): OverviewDecisionInvalidReason | null {
	if (section === "goals") {
		return projectGoals(after).length > GOALS_COLUMN_MAX_LENGTH
			? "goals_too_long"
			: null;
	}
	return after.length > LIST_MAX_ENTRIES ? "too_many_entries" : null;
}

/**
 * Decide Overview recommendations by explicit id (Fizzy #2188). See the
 * module doc. Returns one outcome per requested id, in request order, or a
 * project-level refusal (`busy`, `not_found`, `refused`) that changed
 * nothing.
 */
export async function decideOverviewRecommendations(
	input: DecideOverviewRecommendationsInput,
	options?: OverviewWriteOptions,
): Promise<DecideOverviewRecommendationsResult> {
	const now = input.now ?? new Date();
	try {
		return await withOverviewProjectLock(
			input.projectId,
			(locked) => decideLocked(locked, input, now),
			options,
		);
	} catch (error) {
		if (isOverviewTransientError(error)) {
			return { status: "busy" };
		}
		throw error;
	}
}

async function decideLocked(
	locked: OverviewLockedWrite,
	input: DecideOverviewRecommendationsInput,
	now: Date,
): Promise<Extract<DecideOverviewRecommendationsResult, { status: "ok" }>> {
	const { tx, projectId, organizationId } = locked;
	const scope: OverviewScope = { projectId, organizationId };
	const ids = [
		...new Set(input.decisions.map((entry) => entry.recommendationId)),
	];
	const rows = await tx.projectOverviewRecommendation.findMany({
		where: { id: { in: ids }, projectId, organizationId },
		select: RECOMMENDATION_SELECT,
	});
	const byId = new Map(rows.map((row) => [row.id, row]));
	const parsedById = new Map<string, ParsedRow>();
	for (const row of rows) {
		const parsed = row.status === "PENDING" ? parseRow(row) : null;
		if (parsed) {
			parsedById.set(row.id, parsed);
		}
	}
	const live = await liveAsIsSources(tx, projectId, [...parsedById.values()]);
	// The read's withholding rule, asked under the lock: fail closed on any
	// answer that is not exactly `false`.
	const pending = [...parsedById.values()];
	const flags =
		pending.length > 0
			? await input.citesWithheldEvidence(
					tx,
					pending.map((parsed) => parsed.evidence),
				)
			: [];
	const withheld = new Set(
		pending.flatMap((parsed, index) =>
			flags[index] === false ? [] : [parsed.row.id],
		),
	);
	const project = await tx.project.findFirstOrThrow({
		where: { id: projectId, organizationId },
		select: { description: true },
	});
	const state: WorkingState = {
		items: [...locked.items],
		description: project.description,
		touched: new Set(),
		briefWritten: false,
	};

	/**
	 * THE compare-and-set: PENDING → DECIDED, on this project and
	 * organization. Its count is the only proof that this call decided it.
	 */
	const claim = async (
		row: RecommendationRow,
		decision: OverviewDecision,
		edited: boolean,
	): Promise<boolean> => {
		const claimed = await tx.projectOverviewRecommendation.updateMany({
			where: { id: row.id, projectId, organizationId, status: "PENDING" },
			data: {
				status: "DECIDED",
				decision,
				decidedAt: now,
				decidedById: input.decidedById,
				decisionActorType: "PERSON",
				edited,
			},
		});
		return claimed.count === 1;
	};

	/** A recommendation that someone else closed first, as it now reads. */
	const reread = async (id: string): Promise<OverviewDecisionResult> => {
		const row = await tx.projectOverviewRecommendation.findFirst({
			where: { id, projectId, organizationId },
			select: RECOMMENDATION_SELECT,
		});
		return (row && closedOutcome(row)) ?? invalidResult(id, "not_found");
	};

	const outdate = async (
		row: RecommendationRow,
		statusReason: OverviewOutdatedReason,
	): Promise<OverviewDecisionResult> => {
		const marked = await tx.projectOverviewRecommendation.updateMany({
			where: { id: row.id, projectId, organizationId, status: "PENDING" },
			data: { status: "OUTDATED", statusReason },
		});
		if (marked.count !== 1) {
			return reread(row.id);
		}
		return { recommendationId: row.id, outcome: "OUTDATED", statusReason };
	};

	const results: OverviewDecisionResult[] = [];
	const seen = new Set<string>();
	for (const request of input.decisions) {
		const id = request.recommendationId;
		if (seen.has(id)) {
			results.push(invalidResult(id, "duplicate_id"));
			continue;
		}
		seen.add(id);
		const row = byId.get(id);
		if (!row) {
			results.push(invalidResult(id, "not_found"));
			continue;
		}
		const closed = closedOutcome(row);
		if (closed) {
			results.push(closed);
			continue;
		}
		const parsed = parsedById.get(id);
		if (!parsed) {
			results.push(invalidResult(id, "unreadable_recommendation"));
			continue;
		}
		results.push(
			await decideOne({
				tx,
				scope,
				state,
				parsed,
				request,
				live,
				withheld: withheld.has(id),
				briefMaxLength: input.briefMaxLength,
				claim,
				outdate,
				reread,
			}),
		);
	}

	// Each touched section's column, once, from the items as they now stand.
	const columnsWritten: OverviewItemSection[] = [];
	for (const section of OVERVIEW_ITEM_SECTIONS) {
		if (!state.touched.has(section)) {
			continue;
		}
		const written = await writeOverviewSectionColumn(
			tx,
			scope,
			locked.columns,
			section,
			sectionItems(state.items, section),
		);
		if (written) {
			columnsWritten.push(section);
		}
	}

	return {
		status: "ok",
		organizationId,
		results,
		columnsWritten,
		briefWritten: state.briefWritten,
	};
}

interface DecideOneArgs {
	tx: Prisma.TransactionClient;
	scope: OverviewScope;
	state: WorkingState;
	parsed: ParsedRow;
	request: OverviewDecisionRequest;
	live: ReadonlySet<string>;
	/** It cites evidence the decider may not open. */
	withheld: boolean;
	briefMaxLength: number;
	claim: (
		row: RecommendationRow,
		decision: OverviewDecision,
		edited: boolean,
	) => Promise<boolean>;
	outdate: (
		row: RecommendationRow,
		statusReason: OverviewOutdatedReason,
	) => Promise<OverviewDecisionResult>;
	reread: (id: string) => Promise<OverviewDecisionResult>;
}

/** What an accept works with: the decide arguments and the refusal of its id. */
interface AcceptArgs extends DecideOneArgs {
	refuse: (reason: OverviewDecisionInvalidReason) => OverviewDecisionResult;
}

/** Which decisions apply to which kind. */
function decisionApplies(
	decision: OverviewDecision,
	kind: OverviewRecommendationKind,
): boolean {
	switch (decision) {
		case "ACCEPT":
		case "REJECT":
			return true;
		case "KEEP":
			return kind === "FLAG_ITEM";
		case "REMOVE":
			return kind === "FLAG_ITEM" || kind === "UPDATE_ITEM";
		default:
			return false;
	}
}

/**
 * The base check: does the state the recommendation was generated from still
 * hold? Returns the OUTDATED reason when it does not.
 */
function movedBase(
	parsed: ParsedRow,
	state: WorkingState,
): OverviewOutdatedReason | null {
	const { row } = parsed;
	switch (parsed.kind) {
		case "UPDATE_ITEM":
		case "FLAG_ITEM": {
			const target = row.targetItemId
				? state.items.find((item) => item.id === row.targetItemId)
				: undefined;
			if (!target || target.section !== parsed.section) {
				return OUTDATED.ITEM_REMOVED;
			}
			return target.revision === row.baseRevision
				? null
				: OUTDATED.ITEM_CHANGED;
		}
		case "REPLACE_BRIEF":
			return overviewDescriptionHash(state.description) ===
				row.baseDescriptionHash
				? null
				: OUTDATED.BRIEF_CHANGED;
		case "ADD_ITEM": {
			if (
				parsed.proposedValue?.kind !== "ADD_ITEM" ||
				!isOverviewItemSection(parsed.section)
			) {
				return OUTDATED.ITEM_EXISTS;
			}
			const key = overviewLabelKey(parsed.proposedValue.item.label);
			return sectionItems(state.items, parsed.section).some(
				(item) => overviewLabelKey(item.label) === key,
			)
				? OUTDATED.ITEM_EXISTS
				: null;
		}
		default:
			return OUTDATED.ITEM_CHANGED;
	}
}

function targetOf(parsed: ParsedRow, state: WorkingState): OverviewItemRecord {
	const target = state.items.find(
		(item) => item.id === parsed.row.targetItemId,
	);
	if (!target) {
		// The base check ran first and found it.
		throw new Error("Overview decide: the target item vanished");
	}
	return target;
}

async function decideOne(args: DecideOneArgs): Promise<OverviewDecisionResult> {
	const { parsed, request, claim, outdate, reread } = args;
	const { row } = parsed;
	const id = row.id;
	const refuse = (reason: OverviewDecisionInvalidReason) =>
		invalidResult(id, reason);

	if (!decisionApplies(request.decision, parsed.kind)) {
		return refuse("decision_not_applicable");
	}
	if (
		request.decision !== "ACCEPT" &&
		(request.editedValue !== undefined || request.confirmAsCurrent)
	) {
		return refuse("edit_not_applicable");
	}
	// Applying or removing what the decider cannot read would act on a hidden
	// source's content (Fizzy #2188): the portal never offers it, and no
	// other caller may either.
	if (
		args.withheld &&
		(request.decision === "ACCEPT" || request.decision === "REMOVE")
	) {
		return refuse("evidence_restricted");
	}

	// A rejection deletes nothing and needs no base: it records the decision,
	// which suppresses the same recommendation in later refreshes.
	if (request.decision === "REJECT") {
		return (await claim(row, "REJECT", false))
			? {
					recommendationId: id,
					outcome: "REJECTED",
					section: parsed.section,
				}
			: reread(id);
	}

	const moved = movedBase(parsed, args.state);
	if (moved !== null) {
		return outdate(row, moved);
	}

	switch (request.decision) {
		case "KEEP":
			// The accepted value stays exactly as it is: no item write, no
			// revision bump, no column write.
			return (await claim(row, "KEEP", false))
				? {
						recommendationId: id,
						outcome: "KEPT",
						section: parsed.section,
					}
				: reread(id);
		case "REMOVE":
			return removeTarget(args);
		case "ACCEPT":
			return accept({ ...args, refuse });
		default:
			return refuse("decision_not_applicable");
	}
}

async function removeTarget(
	args: DecideOneArgs,
): Promise<OverviewDecisionResult> {
	const { tx, scope, state, parsed, claim, reread } = args;
	const target = targetOf(parsed, state);
	const section = target.section as OverviewItemSection;
	if (!(await claim(parsed.row, "REMOVE", false))) {
		return reread(parsed.row.id);
	}
	await outdatePendingOverviewRecommendations(
		tx,
		scope,
		[target.id],
		OUTDATED.ITEM_REMOVED,
	);
	await tx.projectOverviewItem.deleteMany({
		where: {
			id: target.id,
			projectId: scope.projectId,
			organizationId: scope.organizationId,
		},
	});
	const remaining = sectionItems(state.items, section).filter(
		(entry) => entry.id !== target.id,
	);
	await repositionOverviewItems(
		tx,
		scope,
		remaining.flatMap((entry, index) =>
			entry.position === index ? [] : [{ id: entry.id, position: index }],
		),
	);
	state.items = await readOverviewItems(tx, scope);
	state.touched.add(section);
	return {
		recommendationId: parsed.row.id,
		outcome: "REMOVED",
		section: parsed.section,
		itemId: target.id,
	};
}

/** The fields an accepted recommendation copies onto its item. */
function provenance(parsed: ParsedRow) {
	return {
		origin: "RECOMMENDATION",
		rationale: parsed.row.rationale,
		confidence: parsed.row.confidence,
		evidence: parsed.evidence,
		sourceRecommendationId: parsed.row.id,
	} as const;
}

async function accept(args: AcceptArgs): Promise<OverviewDecisionResult> {
	switch (args.parsed.kind) {
		case "ADD_ITEM":
			return acceptAddition(args);
		case "UPDATE_ITEM":
			return acceptUpdate(args);
		case "FLAG_ITEM":
			return acceptFlag(args);
		case "REPLACE_BRIEF":
			return acceptBrief(args);
		default:
			return args.refuse("decision_not_applicable");
	}
}

function labelOf(
	section: OverviewItemSection,
	raw: string,
): { label: string } | Invalid {
	const checked = checkOverviewItemLabel(section, raw);
	return "status" in checked ? invalid(checked.reason) : checked;
}

async function acceptAddition(
	args: AcceptArgs,
): Promise<OverviewDecisionResult> {
	const { tx, scope, state, parsed, request, claim, reread, refuse } = args;
	const value = parsed.proposedValue;
	if (value?.kind !== "ADD_ITEM" || !isOverviewItemSection(parsed.section)) {
		return refuse("unreadable_recommendation");
	}
	const section = parsed.section;
	const edit = request.editedValue;
	if (edit !== undefined && edit.field !== "text") {
		return refuse("edit_not_applicable");
	}
	const checked = labelOf(section, edit?.value ?? value.item.label);
	if ("invalid" in checked) {
		return refuse(checked.invalid);
	}
	const existing = sectionItems(state.items, section);
	const key = overviewLabelKey(checked.label);
	if (existing.some((item) => overviewLabelKey(item.label) === key)) {
		return refuse("duplicate_label");
	}
	if (section !== "goals" && value.item.horizon !== undefined) {
		return refuse("horizon_not_applicable");
	}
	const position =
		existing.reduce((max, entry) => Math.max(max, entry.position), -1) + 1;
	const bound = checkSectionBound(section, [
		...existing,
		{ section, label: checked.label, position },
	]);
	if (bound) {
		return refuse(bound);
	}
	const landed = landClassification(
		value.item.classification,
		parsed,
		request.confirmAsCurrent === true,
		args.live,
	);
	const edited = edit !== undefined && checked.label !== value.item.label;
	if (!(await claim(parsed.row, "ACCEPT", edited))) {
		return reread(parsed.row.id);
	}
	const created = await tx.projectOverviewItem.create({
		data: {
			projectId: scope.projectId,
			organizationId: scope.organizationId,
			section,
			label: checked.label,
			classification: landed.classification,
			horizon:
				section === "goals"
					? (value.item.horizon ?? "UNSPECIFIED")
					: null,
			position,
			...provenance(parsed),
		},
		select: { id: true },
	});
	state.items = await readOverviewItems(tx, scope);
	state.touched.add(section);
	return {
		recommendationId: parsed.row.id,
		outcome: "APPLIED",
		section,
		itemId: created.id,
		classification: landed.classification,
		confirmedAsCurrent: landed.confirmedAsCurrent,
		edited,
	};
}

async function acceptUpdate(args: AcceptArgs): Promise<OverviewDecisionResult> {
	const { tx, scope, state, parsed, request, claim, reread, refuse } = args;
	const value = parsed.proposedValue;
	if (
		value?.kind !== "UPDATE_ITEM" ||
		!isOverviewItemSection(parsed.section)
	) {
		return refuse("unreadable_recommendation");
	}
	const section = parsed.section;
	const target = targetOf(parsed, state);
	const edit = request.editedValue;
	let labels = value.items.map((entry) => entry.label);
	if (edit !== undefined) {
		if (edit.field === "text" && value.items.length === 1) {
			labels = [edit.value];
		} else if (
			edit.field === "labels" &&
			edit.value.length === value.items.length
		) {
			labels = edit.value;
		} else {
			return refuse("edit_not_applicable");
		}
	}
	const replacements: Array<{
		label: string;
		classification: OverviewClassification;
		horizon: OverviewGoalHorizon | null;
	}> = [];
	let confirmedAsCurrent = false;
	for (const [index, entry] of value.items.entries()) {
		const checked = labelOf(section, labels[index] ?? entry.label);
		if ("invalid" in checked) {
			return refuse(checked.invalid);
		}
		if (section !== "goals" && entry.horizon !== undefined) {
			return refuse("horizon_not_applicable");
		}
		const landed = landClassification(
			entry.classification,
			parsed,
			request.confirmAsCurrent === true,
			args.live,
		);
		confirmedAsCurrent ||= landed.confirmedAsCurrent;
		replacements.push({
			label: checked.label,
			classification: landed.classification,
			horizon:
				section === "goals"
					? (entry.horizon ??
						(target.horizon as OverviewGoalHorizon | null) ??
						"UNSPECIFIED")
					: null,
		});
	}
	const [first, ...rest] = replacements;
	if (!first) {
		return refuse("unreadable_recommendation");
	}

	// The target keeps its place; extra items follow it, later items move on.
	const shift = rest.length;
	const before = sectionItems(state.items, section);
	const after = before.flatMap((entry) => {
		if (entry.id !== target.id) {
			return [
				{
					section,
					label: entry.label,
					position:
						entry.position > target.position
							? entry.position + shift
							: entry.position,
				},
			];
		}
		return replacements.map((replacement, index) => ({
			section,
			label: replacement.label,
			position: target.position + index,
		}));
	});
	const bound = checkSectionBound(section, after);
	if (bound) {
		return refuse(bound);
	}
	const edited =
		edit !== undefined &&
		labels.some((label, index) => label !== value.items[index]?.label);
	if (!(await claim(parsed.row, "ACCEPT", edited))) {
		return reread(parsed.row.id);
	}

	await outdatePendingOverviewRecommendations(
		tx,
		scope,
		[target.id],
		OUTDATED.ITEM_CHANGED,
	);
	if (shift > 0) {
		await repositionOverviewItems(
			tx,
			scope,
			before
				.filter((entry) => entry.position > target.position)
				.map((entry) => ({
					id: entry.id,
					position: entry.position + shift,
				})),
		);
	}
	await tx.projectOverviewItem.updateMany({
		where: {
			id: target.id,
			projectId: scope.projectId,
			organizationId: scope.organizationId,
		},
		data: {
			label: first.label,
			classification: first.classification,
			horizon: first.horizon,
			revision: { increment: 1 },
			...provenance(parsed),
		},
	});
	if (rest.length > 0) {
		await tx.projectOverviewItem.createMany({
			data: rest.map((replacement, index) => ({
				projectId: scope.projectId,
				organizationId: scope.organizationId,
				section,
				label: replacement.label,
				classification: replacement.classification,
				horizon: replacement.horizon,
				position: target.position + index + 1,
				...provenance(parsed),
			})),
		});
	}
	state.items = await readOverviewItems(tx, scope);
	state.touched.add(section);
	return {
		recommendationId: parsed.row.id,
		outcome: "APPLIED",
		section,
		itemId: target.id,
		classification: first.classification,
		confirmedAsCurrent,
		edited,
	};
}

async function acceptFlag(args: AcceptArgs): Promise<OverviewDecisionResult> {
	const { tx, scope, state, parsed, request, claim, reread, refuse } = args;
	const detail = parsed.flagDetail;
	if (!detail || !isOverviewItemSection(parsed.section)) {
		return refuse("unreadable_recommendation");
	}
	const section = parsed.section;
	const target = targetOf(parsed, state);
	const edit = request.editedValue;
	const expectedField = {
		TEXT: "text",
		CLASSIFICATION: "classification",
		HORIZON: "horizon",
	}[detail.conflictSubject];
	if (edit !== undefined && edit.field !== expectedField) {
		return refuse("edit_not_applicable");
	}
	// A bulk accept never resolves a flag: without a suggested or an edited
	// value there is nothing to apply.
	const resolution = edit?.value ?? detail.suggestedValue;
	if (resolution === undefined || Array.isArray(resolution)) {
		return refuse("flag_needs_resolution");
	}
	const edited = edit !== undefined && edit.value !== detail.suggestedValue;

	let data: Prisma.ProjectOverviewItemUpdateManyMutationInput;
	let classification = target.classification as OverviewClassification;
	let confirmedAsCurrent = false;
	let label = target.label;
	switch (detail.conflictSubject) {
		case "TEXT": {
			const checked = labelOf(section, resolution);
			if ("invalid" in checked) {
				return refuse(checked.invalid);
			}
			label = checked.label;
			data = { label };
			// An earlier As Is confirmation was of the old text, not this one:
			// new text stays As Is only on the flag's live evidence or a fresh
			// confirmation (Fizzy #2188). The same text (a case or spacing fix)
			// and other classifications stay as they are.
			if (
				classification === "AS_IS" &&
				overviewLabelKey(label) !== overviewLabelKey(target.label)
			) {
				const landed = landClassification(
					"AS_IS",
					parsed,
					request.confirmAsCurrent === true,
					args.live,
				);
				classification = landed.classification;
				confirmedAsCurrent = landed.confirmedAsCurrent;
				data = { label, classification };
			}
			break;
		}
		case "CLASSIFICATION": {
			const proposed = resolution as OverviewClassification;
			if (!OVERVIEW_CLASSIFICATIONS.includes(proposed)) {
				return refuse("unknown_classification");
			}
			const landed = landClassification(
				proposed,
				parsed,
				request.confirmAsCurrent === true,
				args.live,
			);
			classification = landed.classification;
			confirmedAsCurrent = landed.confirmedAsCurrent;
			data = { classification };
			break;
		}
		case "HORIZON": {
			if (section !== "goals") {
				return refuse("horizon_not_applicable");
			}
			if (
				!(OVERVIEW_GOAL_HORIZONS as readonly string[]).includes(
					resolution,
				)
			) {
				return refuse("unknown_horizon");
			}
			data = { horizon: resolution };
			break;
		}
		default:
			return refuse("unreadable_recommendation");
	}
	const bound = checkSectionBound(
		section,
		sectionItems(state.items, section).map((entry) =>
			entry.id === target.id ? { ...entry, label } : entry,
		),
	);
	if (bound) {
		return refuse(bound);
	}
	if (!(await claim(parsed.row, "ACCEPT", edited))) {
		return reread(parsed.row.id);
	}
	await outdatePendingOverviewRecommendations(
		tx,
		scope,
		[target.id],
		OUTDATED.ITEM_CHANGED,
	);
	await tx.projectOverviewItem.updateMany({
		where: {
			id: target.id,
			projectId: scope.projectId,
			organizationId: scope.organizationId,
		},
		data: { ...data, revision: { increment: 1 }, ...provenance(parsed) },
	});
	state.items = await readOverviewItems(tx, scope);
	state.touched.add(section);
	return {
		recommendationId: parsed.row.id,
		outcome: "APPLIED",
		section,
		itemId: target.id,
		classification,
		confirmedAsCurrent,
		edited,
	};
}

async function acceptBrief(args: AcceptArgs): Promise<OverviewDecisionResult> {
	const { tx, scope, state, parsed, request, claim, reread, refuse } = args;
	const value = parsed.proposedValue;
	if (value?.kind !== "REPLACE_BRIEF") {
		return refuse("unreadable_recommendation");
	}
	const edit = request.editedValue;
	if (edit !== undefined && edit.field !== "text") {
		return refuse("edit_not_applicable");
	}
	if (request.confirmAsCurrent) {
		return refuse("edit_not_applicable");
	}
	const text = edit?.value ?? value.text;
	if (text.trim().length === 0) {
		return refuse("empty_brief");
	}
	if (text.length > args.briefMaxLength) {
		return refuse("brief_too_long");
	}
	const edited = edit !== undefined && text !== value.text;
	if (!(await claim(parsed.row, "ACCEPT", edited))) {
		return reread(parsed.row.id);
	}
	const written = await tx.project.updateMany({
		where: { id: scope.projectId, organizationId: scope.organizationId },
		data: { description: text },
	});
	if (written.count !== 1) {
		throw new Error(
			"Overview decide: the locked project row was not updated",
		);
	}
	state.description = text;
	state.briefWritten = true;
	return {
		recommendationId: parsed.row.id,
		outcome: "APPLIED",
		section: "brief",
		itemId: null,
		classification: null,
		confirmedAsCurrent: false,
		edited,
	};
}
