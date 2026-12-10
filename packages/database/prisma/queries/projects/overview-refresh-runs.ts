/**
 * Overview refresh runs (Fizzy #2188): the claim that starts one, the
 * terminal transitions that end it, and the completion that stores what it
 * produced.
 *
 * One RUNNING run per project. The claim takes the project row lock
 * (`withOverviewProjectLock`), so two starts on one project serialize and the
 * second sees the first's row; the partial unique index
 * `project_overview_refresh_run_one_running` backs that for any writer that
 * does not take the lock, and its P2002 reads as "already in progress".
 *
 * Every terminal transition is a conditional update on `status = RUNNING`,
 * so a failure handler arriving after completion, or a completion delivered
 * twice, changes nothing. Failing a run never takes the project lock: a run
 * must be able to end FAILED on a trashed project, which the lock refuses.
 *
 * Completion is ONE transaction keyed on the run, under the project lock and
 * after sync. Its first statement is the guarded RUNNING → COMPLETED update;
 * then each recommendation's base is compared with the state after sync
 * (dropped when it moved), undecided recommendations are reconciled
 * (re-proposals merge, a changed verdict supersedes, a rejected or kept
 * recommendation stays suppressed) and the rest is inserted. Recommendations
 * are invisible until that commits, so a retried or late completion never
 * surfaces partial output.
 *
 * No Temporal, model or network call runs while the lock is held: the caller
 * starts the workflow after the claim commits, and the generation runs before
 * the completion opens its transaction.
 */

import { logger } from "@repo/logs";
import {
	isOverviewItemSection,
	isOverviewSection,
	type OverviewClassification,
	type OverviewGoalHorizon,
	type OverviewRefreshMode,
	overviewLabelKey,
	resolveOverviewRefreshMode,
} from "@repo/utils/project-overview";
import {
	type OverviewItemVerdict,
	type OverviewRefreshRecommendation,
	type OverviewRefreshResult,
	type OverviewVerdictSignature,
	overviewDescriptionHash,
	overviewEvidenceKey,
} from "../../../src/project-overview-rules";
import {
	type OverviewEvidence,
	overviewEvidenceSchema,
	overviewFlagDetailSchema,
	overviewProposedValueSchema,
	overviewSectionOutcomesSchema,
	overviewSourceCategoriesSchema,
} from "../../../src/project-overview-schema";
import { withRLSContext } from "../../../src/tenant-db";
import { db, Prisma } from "../../client";
import { isLockNotAvailableError } from "../project-row-lock";
import {
	type OverviewItemRecord,
	type OverviewProjectRefusal,
	type OverviewWriteOptions,
	withOverviewProjectLock,
} from "./overview-items";
import { parseOverviewRefreshMode } from "./overview-settings";

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

/**
 * The refresh workflow's execution timeout. Every activity budget of the
 * workflow fits inside it (see the workflow's proxies).
 */
export const OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * The longest a claim may wait for its workflow to start: the gap between
 * the claim's commit and the Temporal start call.
 */
export const OVERVIEW_REFRESH_START_GAP_MS = 5 * 60 * 1000;

/**
 * A RUNNING run's lease. Longer than the workflow's execution timeout plus
 * the claim-to-start gap, so a run the next start expires never has a live
 * workflow holding its id, and a process that died between claim and start
 * frees the project at expiry.
 */
export const OVERVIEW_REFRESH_LEASE_MS =
	OVERVIEW_REFRESH_WORKFLOW_TIMEOUT_MS + OVERVIEW_REFRESH_START_GAP_MS;

// ---------------------------------------------------------------------------
// Error codes and reasons
// ---------------------------------------------------------------------------

/** Fixed failure codes a run records. Never free text. */
export const OVERVIEW_REFRESH_RUN_ERROR_CODES = [
	/** The next start found the run RUNNING past its lease. */
	"LEASE_EXPIRED",
	/** The workflow could not be started after the claim. */
	"WORKFLOW_START_FAILED",
	/** The project was trashed, archived, drafted or deleted during the run. */
	"PROJECT_UNAVAILABLE",
	/** The project's organization changed during the run. */
	"ORGANIZATION_MISMATCH",
	/** The rollout flag was off for the organization at completion. */
	"FEATURE_DISABLED",
	/** The person who started the run can no longer edit the project. */
	"STARTER_ACCESS_LOST",
	"RETRIEVAL_FAILED",
	"PROVIDER_REFUSED",
	"PROVIDER_ERROR",
	"SECTION_OUTPUT_UNUSABLE",
	/** No AI provider, a usage limit, a plan that cannot serve the model. */
	"AI_CONFIGURATION",
	/** The run took longer than its budget. */
	"TIMED_OUT",
	/** The workflow was cancelled. */
	"CANCELLED",
	/** The project stayed locked by other writes through every completion attempt. */
	"PROJECT_BUSY",
	"INTERNAL_ERROR",
] as const;

export type OverviewRefreshRunErrorCode =
	(typeof OVERVIEW_REFRESH_RUN_ERROR_CODES)[number];

/**
 * `statusReason` of an undecided recommendation a later run reached another
 * verdict on.
 */
export const OVERVIEW_SUPERSEDED_BY_NEW_VERDICT = "SUPERSEDED_BY_NEW_VERDICT";

/** Decisions that suppress the same recommendation in later runs. */
const SUPPRESSING_DECISIONS = ["REJECT", "KEEP"] as const;

// ---------------------------------------------------------------------------
// Transient errors
// ---------------------------------------------------------------------------

const TRANSIENT_CODES = new Set([
	/** Prisma: the interactive transaction timed out or was closed. */
	"P2028",
	/** Postgres: deadlock detected. */
	"40P01",
	/** Postgres: serialization failure. */
	"40001",
]);

/**
 * A lock wait, a transaction timeout or a deadlock: the work changed nothing
 * and can be tried again. The code arrives on the error, its `meta`, or the
 * driver adapter's cause, as `isLockNotAvailableError` reads 55P03.
 */
export function isOverviewTransientError(error: unknown): boolean {
	if (isLockNotAvailableError(error)) {
		return true;
	}
	if (!error || typeof error !== "object") {
		return false;
	}
	const candidate = error as {
		code?: unknown;
		message?: unknown;
		meta?: {
			code?: unknown;
			driverAdapterError?: { cause?: { code?: unknown } };
		};
	};
	const codes = [
		candidate.code,
		candidate.meta?.code,
		candidate.meta?.driverAdapterError?.cause?.code,
	];
	if (
		codes.some(
			(code) => typeof code === "string" && TRANSIENT_CODES.has(code),
		)
	) {
		return true;
	}
	return (
		typeof candidate.message === "string" &&
		/\b40P01\b|deadlock detected|Transaction already closed|expired transaction/i.test(
			candidate.message,
		)
	);
}

function isUniqueViolation(error: unknown): boolean {
	return (
		error instanceof Prisma.PrismaClientKnownRequestError &&
		error.code === "P2002"
	);
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

const RUN_SELECT = {
	id: true,
	projectId: true,
	organizationId: true,
	trigger: true,
	mode: true,
	modeOverridden: true,
	status: true,
	startedById: true,
	leaseExpiresAt: true,
	errorCode: true,
	sectionOutcomes: true,
	sourceCategories: true,
	workflowId: true,
	startedAt: true,
	completedAt: true,
} as const satisfies Prisma.ProjectOverviewRefreshRunSelect;

/** A refresh run as these queries return it; JSON columns are unparsed. */
export type OverviewRefreshRunRecord =
	Prisma.ProjectOverviewRefreshRunGetPayload<{
		select: typeof RUN_SELECT;
	}>;

// ---------------------------------------------------------------------------
// Claim
// ---------------------------------------------------------------------------

/** The result of claiming a run. Never an HTTP error: the caller maps it. */
export type OverviewRefreshClaimResult =
	| {
			status: "ok";
			run: OverviewRefreshRunRecord;
			/** A RUNNING run past its lease that this claim expired first. */
			expiredRunId: string | null;
	  }
	| {
			status: "in_progress";
			/** The active run; null when it ended between two reads or belongs to the project's previous organization. */
			runId: string | null;
			mode: OverviewRefreshMode | null;
	  }
	| { status: "busy" }
	| { status: "not_found"; target: "project" }
	| { status: "refused"; reason: OverviewProjectRefusal };

export interface ClaimOverviewRefreshRunInput {
	projectId: string;
	startedById: string;
	/** A one-time mode for this run only; the project's default otherwise. */
	mode?: OverviewRefreshMode;
	/** The Temporal workflow id the run will execute under. */
	workflowId: string;
	/** The clock; tests pass one. */
	now?: Date;
}

/**
 * Claim the project's one RUNNING refresh run (Fizzy #2188).
 *
 * Under the project row lock, after sync: expires a RUNNING run past its
 * lease (FAILED, `LEASE_EXPIRED`), refuses with the active run's id and mode
 * while one is still leased, otherwise inserts a RUNNING run snapshotting the
 * mode: the one-time `mode` when given, else the project's default. The
 * settings row is only read. `modeOverridden` is true when the run's mode
 * differs from that default. The claim commits before the caller starts the
 * workflow.
 */
export async function claimOverviewRefreshRun(
	input: ClaimOverviewRefreshRunInput,
	options?: OverviewWriteOptions,
): Promise<OverviewRefreshClaimResult> {
	const now = input.now ?? new Date();
	try {
		return await withOverviewProjectLock(
			input.projectId,
			async ({ tx, projectId, organizationId }) => {
				// By project only: the one-RUNNING index is per project, so a
				// run left by the project's previous organization must expire
				// too, or it would hold the slot forever (Fizzy #2188).
				const expired = await tx.projectOverviewRefreshRun.findFirst({
					where: {
						projectId,
						status: "RUNNING",
						leaseExpiresAt: { lte: now },
					},
					select: { id: true, organizationId: true },
				});
				if (expired) {
					await tx.projectOverviewRefreshRun.updateMany({
						where: { id: expired.id, projectId, status: "RUNNING" },
						data: {
							status: "FAILED",
							errorCode: "LEASE_EXPIRED",
							completedAt: now,
						},
					});
				}
				const active = await tx.projectOverviewRefreshRun.findFirst({
					where: { projectId, status: "RUNNING" },
					select: { id: true, mode: true, organizationId: true },
				});
				if (active) {
					// Another organization's run stays opaque to this one.
					const own = active.organizationId === organizationId;
					return {
						status: "in_progress" as const,
						runId: own ? active.id : null,
						mode: own
							? parseOverviewRefreshMode(active.mode)
							: null,
					};
				}
				const settings = await tx.projectOverviewSettings.findFirst({
					where: { projectId, organizationId },
					select: { refreshMode: true },
				});
				const defaultMode = resolveOverviewRefreshMode(
					parseOverviewRefreshMode(settings?.refreshMode),
				);
				const mode = input.mode ?? defaultMode;
				const run = await tx.projectOverviewRefreshRun.create({
					data: {
						projectId,
						organizationId,
						trigger: "MANUAL",
						mode,
						modeOverridden: mode !== defaultMode,
						status: "RUNNING",
						startedById: input.startedById,
						leaseExpiresAt: new Date(
							now.getTime() + OVERVIEW_REFRESH_LEASE_MS,
						),
						workflowId: input.workflowId,
						startedAt: now,
					},
					select: RUN_SELECT,
				});
				return {
					status: "ok" as const,
					run,
					expiredRunId:
						expired && expired.organizationId === organizationId
							? expired.id
							: null,
				};
			},
			options,
		);
	} catch (error) {
		if (isUniqueViolation(error)) {
			// Another writer holds the one RUNNING slot (a starter that did not
			// take the project lock): the same answer as an active run.
			const active = await withRLSContext(db, (tx) =>
				tx.projectOverviewRefreshRun.findFirst({
					where: { projectId: input.projectId, status: "RUNNING" },
					select: { id: true, mode: true },
				}),
			);
			return {
				status: "in_progress",
				runId: active?.id ?? null,
				mode: parseOverviewRefreshMode(active?.mode),
			};
		}
		if (isOverviewTransientError(error)) {
			return { status: "busy" };
		}
		throw error;
	}
}

// ---------------------------------------------------------------------------
// Failure
// ---------------------------------------------------------------------------

/**
 * End a run FAILED with a fixed code, only while it is still RUNNING
 * (Fizzy #2188). A failure records the code and nothing else: no
 * recommendation, item, column or earlier run changes, so the last-refreshed
 * time (the last COMPLETED run's) stays where it was. Returns whether this
 * call ended the run; false when it had already ended, which leaves a
 * COMPLETED run COMPLETED.
 *
 * Takes no project lock, so a run on a trashed project can still end. Runs
 * under the caller's row-security context, like every Overview query.
 */
export interface FailOverviewRefreshRunInput {
	runId: string;
	projectId: string;
	errorCode: OverviewRefreshRunErrorCode;
	now?: Date;
}

export async function failOverviewRefreshRun(
	input: FailOverviewRefreshRunInput,
): Promise<{ changed: boolean }> {
	const result = await withRLSContext(db, (tx) =>
		tx.projectOverviewRefreshRun.updateMany({
			where: {
				id: input.runId,
				projectId: input.projectId,
				status: "RUNNING",
			},
			data: {
				status: "FAILED",
				errorCode: input.errorCode,
				completedAt: input.now ?? new Date(),
			},
		}),
	);
	return { changed: result.count > 0 };
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/**
 * One run of a project, read through the caller-resolved organization. Null
 * when no such run belongs to that project and organization.
 */
export function readOverviewRefreshRun(input: {
	runId: string;
	projectId: string;
	organizationId: string;
}): Promise<OverviewRefreshRunRecord | null> {
	return withRLSContext(db, (tx) =>
		tx.projectOverviewRefreshRun.findFirst({
			where: {
				id: input.runId,
				projectId: input.projectId,
				organizationId: input.organizationId,
			},
			select: RUN_SELECT,
		}),
	);
}

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

/** What a completion did, for logging and tests. */
export interface OverviewRefreshCompletionCounts {
	inserted: number;
	merged: number;
	superseded: number;
	/** A rejected or kept recommendation proposed again without a newer source. */
	suppressed: number;
	/** The base moved during the run, or the value did not parse. */
	dropped: number;
}

export type OverviewRefreshCompletionResult =
	| ({ status: "completed" } & OverviewRefreshCompletionCounts)
	/** The run had already ended; nothing was written. */
	| { status: "not_running" }
	/** The run ended FAILED with this code; nothing else was written. */
	| { status: "failed"; errorCode: OverviewRefreshRunErrorCode }
	/** The project lock could not be taken, or the transaction timed out. */
	| { status: "busy" };

export interface CompleteOverviewRefreshRunInput {
	runId: string;
	projectId: string;
	/** The organization the workflow ran for; must equal the locked row's. */
	organizationId: string;
	result: OverviewRefreshResult;
	now?: Date;
}

type CompletionRollback =
	| { status: "not_running" }
	| { status: "failed"; errorCode: OverviewRefreshRunErrorCode };

/**
 * Store what a run produced and mark it COMPLETED, in one transaction keyed
 * on the run (Fizzy #2188).
 *
 * Under the project lock, after sync:
 *
 *  1. the run moves RUNNING → COMPLETED with its section outcomes and source
 *     categories, guarded on RUNNING. Nothing else happens when it had
 *     already ended, so a completion delivered twice writes each
 *     recommendation once.
 *  2. the locked row's organization must be the workflow's; otherwise the
 *     transaction rolls back and the run ends FAILED.
 *  3. each recommendation's base is compared with the state after sync: an
 *     item that is gone or whose revision moved, a Brief whose description
 *     hash moved, or an addition whose normalized label is now an item drops
 *     it. A dropped recommendation is never stored as undecided.
 *  4. an undecided recommendation on an item this run reached a verdict on,
 *     at the item's current revision, is superseded when the verdicts differ
 *     in kind, flag, classification, horizon or label; never because this
 *     run's output does not mention it.
 *  5. a recommendation whose identity key matches an undecided one merges
 *     into it: the existing row keeps its content, gains the new evidence
 *     references and records this run as the last that produced it.
 *  6. a key a person rejected or kept stays suppressed unless the new
 *     proposal cites a source changed after that decision (a moved revision
 *     or description hash is already a different key).
 *  7. the rest is inserted with the organization of the locked row.
 *
 * A trashed or inactive project, or one that is gone, ends the run FAILED
 * with `PROJECT_UNAVAILABLE` and writes nothing else.
 */
export async function completeOverviewRefreshRun(
	input: CompleteOverviewRefreshRunInput,
	options?: OverviewWriteOptions,
): Promise<OverviewRefreshCompletionResult> {
	const now = input.now ?? new Date();
	const sectionOutcomes = overviewSectionOutcomesSchema.parse(
		input.result.sectionOutcomes,
	);
	const sourceCategories = overviewSourceCategoriesSchema.parse(
		input.result.sourceCategories,
	);

	let outcome:
		| ({ status: "ok" } & OverviewRefreshCompletionCounts)
		| CompletionRollback
		| { status: "busy" }
		| { status: "not_found"; target: "project" }
		| { status: "refused"; reason: OverviewProjectRefusal };
	try {
		outcome = await withOverviewProjectLock<
			| ({ status: "ok" } & OverviewRefreshCompletionCounts)
			| CompletionRollback
		>(
			input.projectId,
			async (locked) => {
				const { tx, projectId, organizationId } = locked;
				if (organizationId !== input.organizationId) {
					return {
						status: "failed",
						errorCode: "ORGANIZATION_MISMATCH",
					};
				}
				const completed = await tx.projectOverviewRefreshRun.updateMany(
					{
						where: {
							id: input.runId,
							projectId,
							organizationId,
							status: "RUNNING",
						},
						data: {
							status: "COMPLETED",
							sectionOutcomes,
							sourceCategories,
							completedAt: now,
							errorCode: null,
						},
					},
				);
				if (completed.count !== 1) {
					return { status: "not_running" };
				}
				const project = await tx.project.findFirstOrThrow({
					where: { id: projectId, organizationId },
					select: { description: true },
				});
				const counts = await storeRecommendations({
					tx,
					projectId,
					organizationId,
					runId: input.runId,
					items: locked.items,
					descriptionHash: overviewDescriptionHash(
						project.description,
					),
					recommendations: input.result.recommendations,
					verdicts: input.result.verdicts,
				});
				return { status: "ok", ...counts };
			},
			options,
		);
	} catch (error) {
		if (isOverviewTransientError(error)) {
			return { status: "busy" };
		}
		throw error;
	}

	switch (outcome.status) {
		case "ok": {
			const { status: _status, ...counts } = outcome;
			logger.info("[project-overview] refresh run completed", {
				runId: input.runId,
				projectId: input.projectId,
				organizationId: input.organizationId,
				...counts,
			});
			return { status: "completed", ...counts };
		}
		case "busy":
		case "not_running":
			return outcome;
		case "failed":
			await failOverviewRefreshRun({
				runId: input.runId,
				projectId: input.projectId,
				errorCode: outcome.errorCode,
				now,
			});
			return outcome;
		case "not_found":
		case "refused":
			await failOverviewRefreshRun({
				runId: input.runId,
				projectId: input.projectId,
				errorCode: "PROJECT_UNAVAILABLE",
				now,
			});
			return { status: "failed", errorCode: "PROJECT_UNAVAILABLE" };
		default: {
			const unreachable: never = outcome;
			return unreachable;
		}
	}
}

// ---------------------------------------------------------------------------
// Reconciliation (inside the completion transaction)
// ---------------------------------------------------------------------------

const EXISTING_SELECT = {
	id: true,
	section: true,
	kind: true,
	targetItemId: true,
	identityKey: true,
	status: true,
	decision: true,
	decidedAt: true,
	proposedValue: true,
	flagDetail: true,
	evidence: true,
} as const satisfies Prisma.ProjectOverviewRecommendationSelect;

type ExistingRecommendation = Prisma.ProjectOverviewRecommendationGetPayload<{
	select: typeof EXISTING_SELECT;
}>;

/** Whether the state after sync still holds the recommendation's base. */
function baseHolds(
	recommendation: OverviewRefreshRecommendation,
	itemsById: ReadonlyMap<string, OverviewItemRecord>,
	labelKeysBySection: ReadonlyMap<string, ReadonlySet<string>>,
	descriptionHash: string,
): boolean {
	const { base } = recommendation;
	switch (base.kind) {
		case "ITEM_REVISION": {
			const item = itemsById.get(base.itemId);
			return (
				item !== undefined &&
				item.revision === base.revision &&
				item.section === recommendation.section &&
				recommendation.targetItemId === base.itemId
			);
		}
		case "DESCRIPTION_HASH":
			return (
				recommendation.section === "brief" &&
				base.descriptionHash === descriptionHash
			);
		case "NO_ITEM_WITH_LABEL":
			return !(
				labelKeysBySection
					.get(recommendation.section)
					?.has(base.labelKey) ?? false
			);
		default: {
			const unreachable: never = base;
			return unreachable;
		}
	}
}

/** Whether the value the recommendation carries is one the read can render. */
function parses(recommendation: OverviewRefreshRecommendation): boolean {
	if (!isOverviewSection(recommendation.section)) {
		return false;
	}
	if (!overviewEvidenceSchema.safeParse(recommendation.evidence).success) {
		return false;
	}
	if (recommendation.kind === "FLAG_ITEM") {
		return (
			recommendation.proposedValue === null &&
			overviewFlagDetailSchema.safeParse(recommendation.flagDetail)
				.success
		);
	}
	const value = overviewProposedValueSchema.safeParse(
		recommendation.proposedValue,
	);
	return value.success && value.data.kind === recommendation.kind;
}

/**
 * The verdict an undecided item recommendation stands for, derived from its
 * stored value exactly as the refresh rules derive a verdict's signature.
 * Null for an addition, the Brief, or a row that does not parse.
 */
export function overviewRecommendationSignature(row: {
	section: string;
	kind: string;
	proposedValue: unknown;
	flagDetail: unknown;
}): OverviewVerdictSignature | null {
	if (row.kind === "UPDATE_ITEM") {
		const parsed = overviewProposedValueSchema.safeParse(row.proposedValue);
		if (!parsed.success || parsed.data.kind !== "UPDATE_ITEM") {
			return null;
		}
		const first = parsed.data.items[0];
		if (!first) {
			return null;
		}
		return {
			kind: "UPDATE_ITEM",
			flagType: null,
			conflictSubject: null,
			classification: first.classification,
			horizon: first.horizon ?? null,
			labelKey: parsed.data.items
				.map((value) => overviewLabelKey(value.label))
				.join("\n"),
		};
	}
	if (row.kind === "FLAG_ITEM") {
		const parsed = overviewFlagDetailSchema.safeParse(row.flagDetail);
		if (!parsed.success) {
			return null;
		}
		const detail = parsed.data;
		const suggested =
			"suggestedValue" in detail &&
			typeof detail.suggestedValue === "string"
				? detail.suggestedValue
				: null;
		return {
			kind: "FLAG_ITEM",
			flagType: detail.flagType,
			conflictSubject: detail.conflictSubject,
			classification:
				detail.conflictSubject === "CLASSIFICATION"
					? (suggested as OverviewClassification | null)
					: null,
			horizon:
				detail.conflictSubject === "HORIZON"
					? (suggested as OverviewGoalHorizon | null)
					: null,
			labelKey:
				detail.conflictSubject === "TEXT" && suggested !== null
					? overviewLabelKey(suggested)
					: null,
		};
	}
	return null;
}

function sameSignature(
	a: OverviewVerdictSignature,
	b: OverviewVerdictSignature,
): boolean {
	return (
		a.kind === b.kind &&
		a.flagType === b.flagType &&
		a.conflictSubject === b.conflictSubject &&
		a.classification === b.classification &&
		a.horizon === b.horizon &&
		a.labelKey === b.labelKey
	);
}

/**
 * The stored evidence plus the new references, one per source; a source
 * cited again keeps its newest `sourceUpdatedAt`, and the content version this
 * run saw, so a later decision is compared with what was last shown. Null
 * when nothing changed.
 */
function mergeEvidence(
	stored: unknown,
	incoming: OverviewEvidence,
): OverviewEvidence | null {
	const parsed = overviewEvidenceSchema.safeParse(stored ?? []);
	const merged: OverviewEvidence = parsed.success ? [...parsed.data] : [];
	const index = new Map(
		merged.map((reference, position) => [
			overviewEvidenceKey(reference),
			position,
		]),
	);
	let changed = !parsed.success;
	for (const reference of incoming) {
		const at = index.get(overviewEvidenceKey(reference));
		if (at === undefined) {
			index.set(overviewEvidenceKey(reference), merged.length);
			merged.push(reference);
			changed = true;
			continue;
		}
		const current = merged[at];
		if (
			current &&
			(Date.parse(reference.sourceUpdatedAt) >
				Date.parse(current.sourceUpdatedAt) ||
				(reference.sourceVersion !== undefined &&
					reference.sourceVersion !== current.sourceVersion))
		) {
			merged[at] = reference;
			changed = true;
		}
	}
	return changed ? merged : null;
}

/** The latest decision on an identity key, with the evidence it was made on. */
interface LastDecision {
	decidedAt: Date;
	evidence: ReadonlyMap<string, OverviewEvidence[number]>;
}

/**
 * Whether the proposal cites a source whose content changed since the
 * decision. A source the decided row also cited changed when both references
 * carry a `sourceVersion` and they differ: a row write that left the content
 * alone moves its time but not its version. Without a version on either side,
 * and for a source the decided row did not cite, the source's time is
 * compared with the decision time.
 */
function citesSourceChangedSince(
	evidence: OverviewEvidence,
	decision: LastDecision,
): boolean {
	return evidence.some((reference) => {
		const decided = decision.evidence.get(overviewEvidenceKey(reference));
		if (decided?.sourceVersion && reference.sourceVersion) {
			return decided.sourceVersion !== reference.sourceVersion;
		}
		return (
			Date.parse(reference.sourceUpdatedAt) > decision.decidedAt.getTime()
		);
	});
}

async function storeRecommendations(args: {
	tx: Prisma.TransactionClient;
	projectId: string;
	organizationId: string;
	runId: string;
	items: readonly OverviewItemRecord[];
	descriptionHash: string;
	recommendations: readonly OverviewRefreshRecommendation[];
	verdicts: readonly OverviewItemVerdict[];
}): Promise<OverviewRefreshCompletionCounts> {
	const { tx, projectId, organizationId, runId } = args;
	const counts: OverviewRefreshCompletionCounts = {
		inserted: 0,
		merged: 0,
		superseded: 0,
		suppressed: 0,
		dropped: 0,
	};

	const itemsById = new Map(args.items.map((item) => [item.id, item]));
	const labelKeysBySection = new Map<string, Set<string>>();
	for (const item of args.items) {
		const keys = labelKeysBySection.get(item.section) ?? new Set<string>();
		keys.add(overviewLabelKey(item.label));
		labelKeysBySection.set(item.section, keys);
	}

	// 3. Bases, and one recommendation per identity key and per target.
	const candidates: OverviewRefreshRecommendation[] = [];
	const seenKeys = new Set<string>();
	const seenTargets = new Set<string>();
	for (const recommendation of args.recommendations) {
		if (
			!parses(recommendation) ||
			!baseHolds(
				recommendation,
				itemsById,
				labelKeysBySection,
				args.descriptionHash,
			) ||
			seenKeys.has(recommendation.identityKey) ||
			(recommendation.targetItemId !== null &&
				seenTargets.has(recommendation.targetItemId))
		) {
			counts.dropped += 1;
			continue;
		}
		seenKeys.add(recommendation.identityKey);
		if (recommendation.targetItemId !== null) {
			seenTargets.add(recommendation.targetItemId);
		}
		candidates.push(recommendation);
	}

	const existing: ExistingRecommendation[] =
		await tx.projectOverviewRecommendation.findMany({
			where: {
				projectId,
				organizationId,
				OR: [
					{ status: "PENDING" },
					{
						status: "DECIDED",
						decision: { in: [...SUPPRESSING_DECISIONS] },
						identityKey: {
							in: candidates.map(
								(candidate) => candidate.identityKey,
							),
						},
					},
				],
			},
			select: EXISTING_SELECT,
		});
	const pending = existing.filter((row) => row.status === "PENDING");

	// 4. Supersede on a different verdict for the same item, at its current
	// revision. Before any insert: a reworded update keeps its identity key.
	const supersededIds: string[] = [];
	for (const verdict of args.verdicts) {
		const item = itemsById.get(verdict.itemId);
		if (!item || item.revision !== verdict.revision) {
			continue;
		}
		for (const row of pending) {
			if (row.targetItemId !== verdict.itemId) {
				continue;
			}
			const signature = overviewRecommendationSignature(row);
			if (signature && sameSignature(signature, verdict.signature)) {
				continue;
			}
			supersededIds.push(row.id);
		}
	}
	if (supersededIds.length > 0) {
		const result = await tx.projectOverviewRecommendation.updateMany({
			where: {
				projectId,
				organizationId,
				status: "PENDING",
				id: { in: supersededIds },
			},
			data: {
				status: "SUPERSEDED",
				statusReason: OVERVIEW_SUPERSEDED_BY_NEW_VERDICT,
				lastRunId: runId,
			},
		});
		counts.superseded = result.count;
	}
	const superseded = new Set(supersededIds);
	const stillPending = pending.filter((row) => !superseded.has(row.id));
	const pendingByKey = new Map(
		stillPending.map((row) => [row.identityKey, row]),
	);
	const pendingTargets = new Set(
		stillPending.flatMap((row) =>
			row.targetItemId ? [row.targetItemId] : [],
		),
	);
	const lastDecision = new Map<string, LastDecision>();
	for (const row of existing) {
		if (row.status !== "DECIDED" || !row.decidedAt) {
			continue;
		}
		const previous = lastDecision.get(row.identityKey);
		if (!previous || row.decidedAt > previous.decidedAt) {
			const decidedEvidence = overviewEvidenceSchema.safeParse(
				row.evidence ?? [],
			);
			lastDecision.set(row.identityKey, {
				decidedAt: row.decidedAt,
				evidence: new Map(
					(decidedEvidence.success ? decidedEvidence.data : []).map(
						(reference) => [
							overviewEvidenceKey(reference),
							reference,
						],
					),
				),
			});
		}
	}

	const inserts: Prisma.ProjectOverviewRecommendationCreateManyInput[] = [];
	// Merged rows whose evidence is unchanged: one batched `lastRunId` update.
	const touchedOnlyIds: string[] = [];
	for (const recommendation of candidates) {
		// 5. Merge into the undecided row with the same key.
		const same = pendingByKey.get(recommendation.identityKey);
		if (same) {
			const evidence = mergeEvidence(
				same.evidence,
				recommendation.evidence,
			);
			if (evidence) {
				await tx.projectOverviewRecommendation.updateMany({
					where: {
						id: same.id,
						projectId,
						organizationId,
						status: "PENDING",
					},
					data: { lastRunId: runId, evidence },
				});
			} else {
				touchedOnlyIds.push(same.id);
			}
			counts.merged += 1;
			continue;
		}
		// 6. A rejected or kept key returns only on changed source content.
		const decision = lastDecision.get(recommendation.identityKey);
		if (
			decision &&
			!citesSourceChangedSince(recommendation.evidence, decision)
		) {
			counts.suppressed += 1;
			continue;
		}
		// An item keeps at most one undecided recommendation. Its verdict, when
		// this run reached one, superseded any other above; without one the
		// existing recommendation stands.
		if (
			recommendation.targetItemId !== null &&
			pendingTargets.has(recommendation.targetItemId)
		) {
			counts.dropped += 1;
			continue;
		}
		const baseRevision =
			recommendation.base.kind === "ITEM_REVISION"
				? recommendation.base.revision
				: null;
		const baseDescriptionHash =
			recommendation.base.kind === "DESCRIPTION_HASH"
				? recommendation.base.descriptionHash
				: null;
		inserts.push({
			projectId,
			organizationId,
			section: recommendation.section,
			kind: recommendation.kind,
			// Scalar target: the composite reference is not a Prisma relation.
			targetItemId:
				recommendation.targetItemId !== null &&
				isOverviewItemSection(recommendation.section)
					? recommendation.targetItemId
					: null,
			targetLabelSnapshot: recommendation.targetLabelSnapshot,
			baseRevision,
			baseDescriptionHash,
			proposedValue: recommendation.proposedValue ?? Prisma.DbNull,
			flagDetail: recommendation.flagDetail ?? Prisma.DbNull,
			rationale: recommendation.rationale,
			confidence: recommendation.confidence,
			evidence: recommendation.evidence,
			identityKey: recommendation.identityKey,
			firstRunId: runId,
			lastRunId: runId,
			status: "PENDING",
		});
	}
	if (touchedOnlyIds.length > 0) {
		await tx.projectOverviewRecommendation.updateMany({
			where: {
				id: { in: touchedOnlyIds },
				projectId,
				organizationId,
				status: "PENDING",
			},
			data: { lastRunId: runId },
		});
	}
	if (inserts.length > 0) {
		const created = await tx.projectOverviewRecommendation.createMany({
			data: inserts,
		});
		counts.inserted = created.count;
	}
	return counts;
}
