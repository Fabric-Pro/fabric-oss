/**
 * Overview items: sync with the legacy `Project` columns and hand writes
 * (Fizzy #2188).
 *
 * Every write here runs in one transaction that first takes the project row
 * lock at no-key-update strength, reads the four columns and the items, runs
 * the pure sync planner (`src/project-overview-sync.ts`) and applies it, and
 * only then acts. The lock is what lets the planner's read of the columns and
 * the write that follows it stand: `projects.update`, project creation, draft
 * saves and the repository import still write the columns directly.
 *
 * Tenancy. The tenant client rejects `$transaction`, so the path is
 * `withRLSContext` over the base client, and every query below filters on
 * BOTH the project and the organization read from the LOCKED project row.
 * Every insert takes that organization, never the caller's session one: a
 * guest's session organization is not the project's, and row security is
 * bypassed for the worker (and, on some deployments, for the app role), so
 * the policy's organization check does not protect these writers.
 *
 * Nothing but database statements runs while the lock is held: no Temporal,
 * model or network call. The lock wait and the transaction are both bounded,
 * and a lock that cannot be taken in time is a typed `busy` outcome.
 *
 * A refusal (`not_found`, `refused`, `invalid`) rolls the whole transaction
 * back, sync included, so a refused command changes nothing.
 */

import { logger } from "@repo/logs";
import {
	isOverviewItemSection,
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_EDIT_BOUNDS,
	OVERVIEW_SECTION_COLUMNS,
	type OverviewClassification,
	type OverviewGoalHorizon,
	type OverviewItemSection,
} from "@repo/utils/project-overview";
import {
	compareByPosition,
	goalsCanonicallyEqual,
	isEmptyOverviewSyncPlan,
	type OverviewProjectableItem,
	type OverviewSyncColumns,
	planOverviewSync,
	projectFeatures,
	projectGoals,
	projectProjectTypes,
	projectTechStack,
} from "../../../src/project-overview-sync";
import { withRLSContext } from "../../../src/tenant-db";
import { db, Prisma } from "../../client";
import {
	isLockNotAvailableError,
	type ProjectRowLockClient,
	setLockTimeout,
} from "../project-row-lock";

/** How long a write waits for the project row lock before it is `busy`. */
const OVERVIEW_LOCK_TIMEOUT_MS = 5_000;

/**
 * The whole transaction, and the wait for a pooled connection to open it.
 * Longer than the lock wait, so a held lock surfaces as `busy` (55P03) rather
 * than as a transaction timeout.
 */
const OVERVIEW_TRANSACTION_TIMEOUT_MS = 10_000;
const OVERVIEW_TRANSACTION_MAX_WAIT_MS = 10_000;

/**
 * Rows per `createMany` when sync materializes a section. Draft-era arrays are
 * unbounded, and one statement carries nine bind parameters per row.
 */
const CREATE_BATCH_SIZE = 1_000;

const {
	goalsColumnLength: GOALS_COLUMN_MAX_LENGTH,
	listLabelLength: LIST_LABEL_MAX_LENGTH,
	listEntries: LIST_MAX_ENTRIES,
} = OVERVIEW_ITEM_EDIT_BOUNDS;

/**
 * `statusReason` written when a write outdates a PENDING recommendation on an
 * item. Plain strings, like the column.
 */
export const OVERVIEW_OUTDATED_BY_COLUMN_WRITE = "ITEM_REMOVED_BY_COLUMN_WRITE";
const OUTDATED_BY_ITEM_CHANGE = "ITEM_CHANGED";
const OUTDATED_BY_ITEM_REMOVAL = "ITEM_REMOVED";

const ITEM_SELECT = {
	id: true,
	section: true,
	label: true,
	classification: true,
	horizon: true,
	origin: true,
	position: true,
	revision: true,
	confidence: true,
	rationale: true,
	evidence: true,
	sourceRecommendationId: true,
	createdAt: true,
	updatedAt: true,
} as const satisfies Prisma.ProjectOverviewItemSelect;

/** An Overview item as the commands return it. */
export type OverviewItemRecord = Prisma.ProjectOverviewItemGetPayload<{
	select: typeof ITEM_SELECT;
}>;

/** Why the Overview refuses to write to a project. */
export type OverviewProjectRefusal =
	| "trashed"
	| "not_active"
	/** A legacy personal project: Overview rows need an organization. */
	| "no_organization";

/** The outcome of taking the Overview's project row lock. */
export type OverviewProjectLock =
	| {
			status: "locked";
			organizationId: string;
			/** The four legacy columns, as the locked row holds them. */
			columns: OverviewSyncColumns;
	  }
	| { status: "not_found" }
	| { status: "refused"; reason: OverviewProjectRefusal };

/** The outcomes every Overview write can end in before it acts. */
export type OverviewWriteUnavailable =
	| { status: "busy" }
	| { status: "not_found"; target: "project" }
	| { status: "refused"; reason: OverviewProjectRefusal };

export interface OverviewWriteOptions {
	/** The lock wait; the default suits requests. Tests shorten it. */
	lockTimeoutMs?: number;
}

/** What a write runs with once the lock is held and sync has run. */
export interface OverviewLockedWrite {
	tx: Prisma.TransactionClient;
	projectId: string;
	/** The organization read from the locked project row. */
	organizationId: string;
	/**
	 * The four legacy columns, read with the lock. Sync never writes them, and
	 * a write rewrites at most one section's column, last.
	 */
	columns: OverviewSyncColumns;
	/** Every item of the project after sync, by section then position. */
	items: OverviewItemRecord[];
}

/**
 * Lock the project row for an Overview write and return the organization and
 * the four legacy columns the LOCKED row carries (Fizzy #2188).
 *
 * Call inside an open transaction after bounding the wait with
 * `lock_timeout`; a wait past it raises 55P03. No-key-update strength, so
 * inserts of the project's other child rows, whose foreign keys take a
 * key-share lock on this row, are not blocked. A project that is missing,
 * trashed, not ACTIVE or has no organization is refused here: an Overview
 * command never writes to it.
 */
export async function lockOverviewProject(
	tx: ProjectRowLockClient,
	projectId: string,
): Promise<OverviewProjectLock> {
	const rows =
		(await tx.$queryRaw`SELECT "organizationId", "status"::text AS "status", "deletedAt", "goals", "techStack", "features", "projectTypes" FROM "project" WHERE "id" = ${projectId} FOR NO KEY UPDATE`) as Array<
			{
				organizationId: string | null;
				status: string;
				deletedAt: Date | null;
			} & OverviewSyncColumns
		>;
	const project = rows?.[0];
	if (!project) {
		return { status: "not_found" };
	}
	if (project.deletedAt !== null) {
		return { status: "refused", reason: "trashed" };
	}
	if (project.status !== "ACTIVE") {
		return { status: "refused", reason: "not_active" };
	}
	if (!project.organizationId) {
		return { status: "refused", reason: "no_organization" };
	}
	return {
		status: "locked",
		organizationId: project.organizationId,
		columns: {
			goals: project.goals,
			techStack: project.techStack,
			features: project.features,
			projectTypes: project.projectTypes,
		},
	};
}

/** Carries a refusal out of the transaction so the transaction rolls back. */
class OverviewWriteRollback<T> extends Error {
	constructor(readonly result: T) {
		super("overview write refused");
	}
}

/**
 * Run an Overview write under the project row lock, after sync
 * (Fizzy #2188).
 *
 * Opens the transaction, bounds the lock wait, locks the project, syncs its
 * items with the four legacy columns, then calls `write`. A result whose
 * `status` is not `"ok"` rolls everything back, sync included, and is
 * returned as is. A lock that cannot be taken in time returns `busy` and
 * changes nothing. `write` must issue only database statements through `tx`,
 * each filtered on `projectId` and `organizationId`, and must insert with
 * that `organizationId`.
 */
export async function withOverviewProjectLock<T extends { status: string }>(
	projectId: string,
	write: (locked: OverviewLockedWrite) => Promise<T>,
	options: OverviewWriteOptions = {},
): Promise<T | OverviewWriteUnavailable> {
	const lockTimeoutMs = options.lockTimeoutMs ?? OVERVIEW_LOCK_TIMEOUT_MS;
	try {
		const committed = await withRLSContext(
			db,
			async (tx) => {
				await setLockTimeout(tx, lockTimeoutMs);
				const lock = await lockOverviewProject(tx, projectId);
				if (lock.status === "not_found") {
					throw new OverviewWriteRollback<OverviewWriteUnavailable>({
						status: "not_found",
						target: "project",
					});
				}
				if (lock.status === "refused") {
					throw new OverviewWriteRollback<OverviewWriteUnavailable>(
						lock,
					);
				}
				const scope = {
					projectId,
					organizationId: lock.organizationId,
				};
				const synced = await syncOverviewItems(tx, scope, lock.columns);
				const result = await write({
					tx,
					...scope,
					columns: lock.columns,
					items: synced.items,
				});
				if (result.status !== "ok") {
					throw new OverviewWriteRollback(result);
				}
				return {
					result,
					organizationId: lock.organizationId,
					removals: synced.removals,
				};
			},
			{
				timeout: OVERVIEW_TRANSACTION_TIMEOUT_MS,
				maxWait: OVERVIEW_TRANSACTION_MAX_WAIT_MS,
			},
		);
		// Logged only once committed: a rolled-back sync removed nothing.
		// Not an audit event: the column write that caused it already was.
		for (const removal of committed.removals) {
			logger.warn("[project-overview] sync removed an item", {
				projectId,
				organizationId: committed.organizationId,
				...removal,
			});
		}
		return committed.result;
	} catch (error) {
		if (error instanceof OverviewWriteRollback) {
			return error.result as T | OverviewWriteUnavailable;
		}
		if (isLockNotAvailableError(error)) {
			return { status: "busy" };
		}
		throw error;
	}
}

/**
 * The project and organization of a locked write. The exported in-transaction
 * helpers below take it, so another locked write (deciding recommendations)
 * can reuse them inside its own `withOverviewProjectLock` callback. Never call
 * the public item commands from inside a locked write: each opens its own
 * lock transaction.
 */
export interface OverviewScope {
	projectId: string;
	organizationId: string;
}

/** An item sync removed, logged once the transaction commits. */
interface OverviewSyncRemoval {
	section: OverviewItemSection;
	itemId: string;
	hadPendingRecommendation: boolean;
}

export function readOverviewItems(
	tx: Prisma.TransactionClient,
	{ projectId, organizationId }: OverviewScope,
): Promise<OverviewItemRecord[]> {
	return tx.projectOverviewItem.findMany({
		where: { projectId, organizationId },
		select: ITEM_SELECT,
		orderBy: [{ section: "asc" }, { position: "asc" }, { id: "asc" }],
	});
}

/**
 * Mark the PENDING recommendations on these items OUTDATED. Must run BEFORE
 * an item is deleted: the composite target reference nulls `targetItemId` on
 * delete, after which nothing finds them.
 */
export async function outdatePendingOverviewRecommendations(
	tx: Prisma.TransactionClient,
	{ projectId, organizationId }: OverviewScope,
	itemIds: readonly string[],
	statusReason: string,
): Promise<string[]> {
	if (itemIds.length === 0) {
		return [];
	}
	const pending = await tx.projectOverviewRecommendation.findMany({
		where: {
			projectId,
			organizationId,
			status: "PENDING",
			targetItemId: { in: [...itemIds] },
		},
		select: { id: true },
	});
	const ids = pending.map((row) => row.id);
	if (ids.length > 0) {
		await tx.projectOverviewRecommendation.updateMany({
			where: {
				projectId,
				organizationId,
				status: "PENDING",
				id: { in: ids },
			},
			data: { status: "OUTDATED", statusReason },
		});
	}
	return ids;
}

/**
 * Apply the sync plan for one project inside the locked transaction and
 * return the items as they stand after it. Never writes a `Project` column,
 * so a second sync finds no drift.
 */
async function syncOverviewItems(
	tx: Prisma.TransactionClient,
	scope: OverviewScope,
	columns: OverviewSyncColumns,
): Promise<{
	items: OverviewItemRecord[];
	removals: OverviewSyncRemoval[];
}> {
	const { projectId, organizationId } = scope;
	const items = await readOverviewItems(tx, scope);
	const pending = await tx.projectOverviewRecommendation.findMany({
		where: {
			projectId,
			organizationId,
			status: "PENDING",
			targetItemId: { not: null },
		},
		select: { targetItemId: true },
	});
	const plan = planOverviewSync({
		columns,
		items,
		pendingRecommendationItemIds: pending.flatMap((row) =>
			row.targetItemId ? [row.targetItemId] : [],
		),
	});

	if (plan.deletes.length > 0) {
		await outdatePendingOverviewRecommendations(
			tx,
			scope,
			plan.outdatedRecommendationItemIds,
			OVERVIEW_OUTDATED_BY_COLUMN_WRITE,
		);
		await tx.projectOverviewItem.deleteMany({
			where: {
				projectId,
				organizationId,
				id: { in: plan.deletes.map((removal) => removal.id) },
			},
		});
	}

	if (plan.repositions.length > 0) {
		await repositionOverviewItems(
			tx,
			scope,
			plan.repositions.map((move) => ({
				id: move.id,
				position: move.toPosition,
			})),
		);
	}

	for (
		let start = 0;
		start < plan.creates.length;
		start += CREATE_BATCH_SIZE
	) {
		await tx.projectOverviewItem.createMany({
			data: plan.creates
				.slice(start, start + CREATE_BATCH_SIZE)
				.map((create) => ({
					projectId,
					organizationId,
					section: create.section,
					label: create.label,
					classification: create.classification,
					horizon: create.horizon,
					origin: create.origin,
					position: create.position,
				})),
		});
	}

	return {
		items: isEmptyOverviewSyncPlan(plan)
			? items
			: await readOverviewItems(tx, scope),
		removals: plan.deletes.map((removal) => ({
			section: removal.section,
			itemId: removal.id,
			hadPendingRecommendation: removal.hadPendingRecommendation,
		})),
	};
}

/** One statement for any number of moves; positions never bump a revision. */
export async function repositionOverviewItems(
	tx: Prisma.TransactionClient,
	{ projectId, organizationId }: OverviewScope,
	moves: ReadonlyArray<{ id: string; position: number }>,
): Promise<void> {
	if (moves.length === 0) {
		return;
	}
	const ids = moves.map((move) => move.id);
	const positions = moves.map((move) => move.position);
	await tx.$executeRaw`UPDATE "project_overview_item" AS item SET "position" = moved."position" FROM unnest(${ids}::text[], ${positions}::int[]) AS moved("id", "position") WHERE item."id" = moved."id" AND item."projectId" = ${projectId} AND item."organizationId" = ${organizationId}`;
}

// ---------------------------------------------------------------------------
// Item commands
// ---------------------------------------------------------------------------

/**
 * An item to act on: a persisted one by id, or an entry that may not be
 * persisted yet by its section, exact label and ordinal (how many entries
 * with that exact label precede it in the section), resolved after sync.
 */
export type OverviewItemRef =
	| { itemId: string }
	| { section: OverviewItemSection; label: string; ordinal: number };

/** Why the item path refused a value. */
export type OverviewItemInvalidReason =
	/** Empty or whitespace only. */
	| "empty_label"
	/** A list entry over the per-entry bound. */
	| "label_too_long"
	/** The list would hold more entries than its bound. */
	| "too_many_entries"
	/** The goals column the write would produce is over its bound. */
	| "goals_too_long"
	/** A horizon given for, or set on, an item that is not a goal. */
	| "horizon_not_applicable"
	| "unknown_classification"
	| "unknown_horizon";

/** The result of an item command. Never an HTTP error: the caller maps it. */
export type OverviewItemCommandResult =
	| {
			status: "ok";
			section: OverviewItemSection;
			itemId: string;
			/** The item after the write; null when the command removed it. */
			item: OverviewItemRecord | null;
			/** False for a no-op, such as setting the value the item has. */
			changed: boolean;
			/** Whether the section's legacy column was rewritten. */
			columnWritten: boolean;
			/** PENDING recommendations on the item this write outdated. */
			outdatedRecommendationIds: string[];
	  }
	| OverviewWriteUnavailable
	| OverviewItemRefusal;

type OverviewItemOk = Extract<OverviewItemCommandResult, { status: "ok" }>;

/** Why an item command refused, after the lock and sync. */
export type OverviewItemRefusal =
	| { status: "not_found"; target: "item" }
	/** The item changed since the caller read it: `revision` is its current one. */
	| { status: "conflict"; target: "item"; revision: number }
	| { status: "invalid"; reason: OverviewItemInvalidReason };

function resolveItem(
	items: readonly OverviewItemRecord[],
	ref: OverviewItemRef,
): OverviewItemRecord | null {
	if ("itemId" in ref) {
		return items.find((item) => item.id === ref.itemId) ?? null;
	}
	if (!Number.isInteger(ref.ordinal) || ref.ordinal < 0) {
		return null;
	}
	const matches = items
		.filter(
			(item) => item.section === ref.section && item.label === ref.label,
		)
		.sort(compareByPosition);
	return matches[ref.ordinal] ?? null;
}

function sectionOf(item: OverviewItemRecord): OverviewItemSection {
	if (!isOverviewItemSection(item.section)) {
		throw new Error(`Overview item in unknown section ${item.section}`);
	}
	return item.section;
}

/** Trim a label and apply the per-entry bound of its section. */
export function checkOverviewItemLabel(
	section: OverviewItemSection,
	raw: string,
):
	| { label: string }
	| { status: "invalid"; reason: OverviewItemInvalidReason } {
	const label = raw.trim();
	if (label.length === 0) {
		return { status: "invalid", reason: "empty_label" };
	}
	if (section !== "goals" && label.length > LIST_LABEL_MAX_LENGTH) {
		return { status: "invalid", reason: "label_too_long" };
	}
	return { label };
}

function projectList(
	section: Exclude<OverviewItemSection, "goals">,
	items: readonly OverviewProjectableItem[],
): string[] {
	switch (section) {
		case "techStack":
			return projectTechStack(items);
		case "featureSnapshot":
			return projectFeatures(items);
		case "projectTypes":
			return projectProjectTypes(items);
	}
}

/**
 * Rewrite ONLY this section's column from the items, and only when the
 * projection differs from what the column holds (`current`, as read with the
 * lock): exactly for a list, canonically for goals, so a write that leaves the
 * goal text alone keeps the column's bytes. Returns whether it wrote.
 */
export async function writeOverviewSectionColumn(
	tx: Prisma.TransactionClient,
	{ projectId, organizationId }: OverviewScope,
	current: OverviewSyncColumns,
	section: OverviewItemSection,
	items: readonly OverviewProjectableItem[],
): Promise<boolean> {
	let data: Prisma.ProjectUpdateManyMutationInput;
	if (section === "goals") {
		const goals = projectGoals(items);
		if (goalsCanonicallyEqual(current.goals, goals)) {
			return false;
		}
		data = { goals };
	} else {
		const column = OVERVIEW_SECTION_COLUMNS[section];
		const list = projectList(section, items);
		if (sameList(current[column], list)) {
			return false;
		}
		data = { [column]: list };
	}
	const written = await tx.project.updateMany({
		where: { id: projectId, organizationId },
		data,
	});
	if (written.count !== 1) {
		throw new Error(
			"Overview write: the locked project row was not updated",
		);
	}
	return true;
}

function sameList(a: readonly string[] | null, b: readonly string[]): boolean {
	const left = a ?? [];
	return left.length === b.length && left.every((entry, i) => entry === b[i]);
}

/** The goals column a write would produce, against the item-path bound. */
function goalsWithinBound(items: readonly OverviewProjectableItem[]): boolean {
	return projectGoals(items).length <= GOALS_COLUMN_MAX_LENGTH;
}

/** The items of one section, in the order given. */
export function sectionItems(
	items: readonly OverviewItemRecord[],
	section: OverviewItemSection,
): OverviewItemRecord[] {
	return items.filter((item) => item.section === section);
}

/** Lock, sync, resolve the item, then run `act` on it. */
function withResolvedItem(
	projectId: string,
	ref: OverviewItemRef,
	options: OverviewWriteOptions | undefined,
	act: (
		locked: OverviewLockedWrite,
		item: OverviewItemRecord,
	) => Promise<OverviewItemOk | OverviewItemRefusal>,
): Promise<OverviewItemCommandResult> {
	return withOverviewProjectLock<OverviewItemOk | OverviewItemRefusal>(
		projectId,
		async (locked) => {
			const item = resolveItem(locked.items, ref);
			if (!item) {
				return { status: "not_found", target: "item" };
			}
			return act(locked, item);
		},
		options,
	);
}

async function readItem(
	tx: Prisma.TransactionClient,
	{ projectId, organizationId }: OverviewScope,
	id: string,
): Promise<OverviewItemRecord> {
	return tx.projectOverviewItem.findFirstOrThrow({
		where: { id, projectId, organizationId },
		select: ITEM_SELECT,
	});
}

/** The item unchanged: nothing written, nothing outdated. */
function unchangedResult(item: OverviewItemRecord): OverviewItemOk {
	return {
		status: "ok",
		section: sectionOf(item),
		itemId: item.id,
		item,
		changed: false,
		columnWritten: false,
		outdatedRecommendationIds: [],
	};
}

/**
 * A refusal when the caller read the item at another revision than it has
 * now: someone changed it since, so the write would replace a newer value.
 * Callers test it after their no-op test, so resending a change that already
 * applied stays a no-op rather than a conflict.
 */
function staleRevision(
	item: OverviewItemRecord,
	expectedRevision: number | undefined,
): OverviewItemRefusal | null {
	if (expectedRevision === undefined || expectedRevision === item.revision) {
		return null;
	}
	return { status: "conflict", target: "item", revision: item.revision };
}

/**
 * Change one item's fields (bumping its revision), outdate its PENDING
 * recommendations, and rewrite its section's column if the projection moved.
 */
async function updateItem(
	locked: OverviewLockedWrite,
	item: OverviewItemRecord,
	data: Prisma.ProjectOverviewItemUpdateManyMutationInput,
	nextLabel: string,
): Promise<OverviewItemOk> {
	const { tx, projectId, organizationId } = locked;
	const scope = { projectId, organizationId };
	const section = sectionOf(item);
	const outdatedRecommendationIds =
		await outdatePendingOverviewRecommendations(
			tx,
			scope,
			[item.id],
			OUTDATED_BY_ITEM_CHANGE,
		);
	await tx.projectOverviewItem.updateMany({
		where: { id: item.id, projectId, organizationId },
		data: { ...data, revision: { increment: 1 } },
	});
	const after = sectionItems(locked.items, section).map((entry) =>
		entry.id === item.id ? { ...entry, label: nextLabel } : entry,
	);
	const columnWritten = await writeOverviewSectionColumn(
		tx,
		scope,
		locked.columns,
		section,
		after,
	);
	return {
		status: "ok",
		section,
		itemId: item.id,
		item: await readItem(tx, scope, item.id),
		changed: true,
		columnWritten,
		outdatedRecommendationIds,
	};
}

/**
 * Add an item by hand at the end of its section and write the section's
 * column. Origin PERSON; classification NONE unless given; a goal's horizon is
 * UNSPECIFIED unless given, and no other section takes one.
 */
export function addOverviewItem(
	input: {
		projectId: string;
		section: OverviewItemSection;
		label: string;
		classification?: OverviewClassification;
		horizon?: OverviewGoalHorizon;
	},
	options?: OverviewWriteOptions,
): Promise<OverviewItemCommandResult> {
	return withOverviewProjectLock<OverviewItemOk | OverviewItemRefusal>(
		input.projectId,
		async ({ tx, projectId, organizationId, columns, items }) => {
			const { section } = input;
			const checked = checkOverviewItemLabel(section, input.label);
			if ("status" in checked) {
				return checked;
			}
			const classification = input.classification ?? "NONE";
			if (!OVERVIEW_CLASSIFICATIONS.includes(classification)) {
				return { status: "invalid", reason: "unknown_classification" };
			}
			if (section !== "goals" && input.horizon !== undefined) {
				return { status: "invalid", reason: "horizon_not_applicable" };
			}
			const horizon =
				section === "goals" ? (input.horizon ?? "UNSPECIFIED") : null;
			if (horizon !== null && !OVERVIEW_GOAL_HORIZONS.includes(horizon)) {
				return { status: "invalid", reason: "unknown_horizon" };
			}

			const existing = sectionItems(items, section);
			const position =
				existing.reduce(
					(max, entry) => Math.max(max, entry.position),
					-1,
				) + 1;
			const after = [
				...existing,
				{ section, label: checked.label, position },
			];
			if (section === "goals") {
				if (!goalsWithinBound(after)) {
					return { status: "invalid", reason: "goals_too_long" };
				}
			} else if (after.length > LIST_MAX_ENTRIES) {
				return { status: "invalid", reason: "too_many_entries" };
			}

			const created = await tx.projectOverviewItem.create({
				data: {
					projectId,
					organizationId,
					section,
					label: checked.label,
					classification,
					horizon,
					origin: "PERSON",
					position,
				},
				select: ITEM_SELECT,
			});
			const columnWritten = await writeOverviewSectionColumn(
				tx,
				{ projectId, organizationId },
				columns,
				section,
				after,
			);
			return {
				status: "ok",
				section,
				itemId: created.id,
				item: created,
				changed: true,
				columnWritten,
				outdatedRecommendationIds: [],
			};
		},
		options,
	);
}

/**
 * Replace an item's text by hand. Sets origin PERSON, clears evidence,
 * confidence and rationale (they described the old text), keeps the
 * classification and horizon, bumps the revision and outdates the item's
 * PENDING recommendations. The same text is a no-op.
 *
 * With `expectedRevision`, the edit applies only to the item the caller read:
 * when another write moved its revision since, it is refused as a conflict and
 * nothing is written, so a stale edit never replaces newer text. Checked after
 * the no-op test, so resending an edit that already applied stays a no-op.
 */
export function editOverviewItemText(
	input: {
		projectId: string;
		item: OverviewItemRef;
		label: string;
		expectedRevision?: number;
	},
	options?: OverviewWriteOptions,
): Promise<OverviewItemCommandResult> {
	return withResolvedItem(
		input.projectId,
		input.item,
		options,
		async (locked, item) => {
			const section = sectionOf(item);
			const checked = checkOverviewItemLabel(section, input.label);
			if ("status" in checked) {
				return checked;
			}
			if (checked.label === item.label) {
				return unchangedResult(item);
			}
			const stale = staleRevision(item, input.expectedRevision);
			if (stale) {
				return stale;
			}
			if (section === "goals") {
				const after = sectionItems(locked.items, section).map(
					(entry) =>
						entry.id === item.id
							? { ...entry, label: checked.label }
							: entry,
				);
				if (!goalsWithinBound(after)) {
					return { status: "invalid", reason: "goals_too_long" };
				}
			}
			return updateItem(
				locked,
				item,
				{
					label: checked.label,
					origin: "PERSON",
					evidence: Prisma.DbNull,
					confidence: null,
					rationale: null,
				},
				checked.label,
			);
		},
	);
}

/**
 * Set an item's classification (NONE, AS_IS or TO_BE) by hand. Bumps the
 * revision and outdates the item's PENDING recommendations; the column is
 * unchanged, because the projection includes every classification. With
 * `expectedRevision`, refused as a conflict when the item changed since the
 * caller read it, as {@link editOverviewItemText} is.
 */
export function classifyOverviewItem(
	input: {
		projectId: string;
		item: OverviewItemRef;
		classification: OverviewClassification;
		expectedRevision?: number;
	},
	options?: OverviewWriteOptions,
): Promise<OverviewItemCommandResult> {
	return withResolvedItem(
		input.projectId,
		input.item,
		options,
		async (locked, item) => {
			if (!OVERVIEW_CLASSIFICATIONS.includes(input.classification)) {
				return { status: "invalid", reason: "unknown_classification" };
			}
			if (item.classification === input.classification) {
				return unchangedResult(item);
			}
			const stale = staleRevision(item, input.expectedRevision);
			if (stale) {
				return stale;
			}
			return updateItem(
				locked,
				item,
				{ classification: input.classification },
				item.label,
			);
		},
	);
}

/**
 * Set a goal's horizon by hand. Goals only. With `expectedRevision`, refused
 * as a conflict when the goal changed since the caller read it.
 */
export function setOverviewGoalHorizon(
	input: {
		projectId: string;
		item: OverviewItemRef;
		horizon: OverviewGoalHorizon;
		expectedRevision?: number;
	},
	options?: OverviewWriteOptions,
): Promise<OverviewItemCommandResult> {
	return withResolvedItem(
		input.projectId,
		input.item,
		options,
		async (locked, item) => {
			if (item.section !== "goals") {
				return { status: "invalid", reason: "horizon_not_applicable" };
			}
			if (!OVERVIEW_GOAL_HORIZONS.includes(input.horizon)) {
				return { status: "invalid", reason: "unknown_horizon" };
			}
			if (item.horizon === input.horizon) {
				return unchangedResult(item);
			}
			const stale = staleRevision(item, input.expectedRevision);
			if (stale) {
				return stale;
			}
			return updateItem(
				locked,
				item,
				{ horizon: input.horizon },
				item.label,
			);
		},
	);
}

/**
 * Remove an item by hand: outdate its PENDING recommendations, delete it,
 * close the gap in its section's positions and rewrite the section's column.
 * Removing the last goal writes the empty goals value. With
 * `expectedRevision`, refused as a conflict, and nothing removed, when the
 * item changed since the caller read it.
 */
export function removeOverviewItem(
	input: {
		projectId: string;
		item: OverviewItemRef;
		expectedRevision?: number;
	},
	options?: OverviewWriteOptions,
): Promise<OverviewItemCommandResult> {
	return withResolvedItem(
		input.projectId,
		input.item,
		options,
		async ({ tx, projectId, organizationId, columns, items }, item) => {
			const stale = staleRevision(item, input.expectedRevision);
			if (stale) {
				return stale;
			}
			const scope = { projectId, organizationId };
			const section = sectionOf(item);
			const outdatedRecommendationIds =
				await outdatePendingOverviewRecommendations(
					tx,
					scope,
					[item.id],
					OUTDATED_BY_ITEM_REMOVAL,
				);
			await tx.projectOverviewItem.deleteMany({
				where: { id: item.id, projectId, organizationId },
			});
			const remaining = sectionItems(items, section).filter(
				(entry) => entry.id !== item.id,
			);
			await repositionOverviewItems(
				tx,
				scope,
				remaining.flatMap((entry, index) =>
					entry.position === index
						? []
						: [{ id: entry.id, position: index }],
				),
			);
			const columnWritten = await writeOverviewSectionColumn(
				tx,
				scope,
				columns,
				section,
				remaining,
			);
			return {
				status: "ok",
				section,
				itemId: item.id,
				item: null,
				changed: true,
				columnWritten,
				outdatedRecommendationIds,
			};
		},
	);
}
