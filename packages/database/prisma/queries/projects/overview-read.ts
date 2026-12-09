/**
 * The read side of the Project Overview (Fizzy #2188): one consistent
 * snapshot of a project's Overview, merged with its legacy columns in memory.
 *
 * WRITES NOTHING. Opening the Overview never refreshes and never syncs: the
 * merge of items and columns that every write command applies under the
 * project row lock (`overview-items.ts`) is computed here by the same pure
 * planner and kept in memory. An entry the columns hold that has no item yet
 * appears in the merged view without an id, addressable by section, exact
 * label and ordinal, and an undecided recommendation whose item the columns
 * no longer hold is reported as outdated without being stored as such. The
 * next write command persists both.
 *
 * One snapshot. The loader runs every query in ONE transaction at REPEATABLE
 * READ, so the columns, the items, the runs and the recommendations are read
 * from the same database snapshot: at the default READ COMMITTED each
 * statement would take its own, and a write committing between two of them
 * (an item command, a run completing) could pair columns from before it with
 * items from after it, which the merge would read as drift. The transaction
 * is also declared READ ONLY, so a write slipping into this path fails
 * instead of landing. No lock is taken: a read never waits for a writer.
 *
 * Tenancy. The project row is read by id and its organization becomes the
 * filter on every other query. A project with no organization (a legacy
 * personal project) has no Overview and reads as null. Who may read is the
 * caller's decision (`packages/api/modules/projects/lib/overview/commands.ts`).
 */

import {
	OVERVIEW_ITEM_SECTIONS,
	type OverviewItemSection,
} from "@repo/utils/project-overview";
import { planOverviewSync } from "../../../src/project-overview-sync";
import { withRLSContext } from "../../../src/tenant-db";
import { db, Prisma } from "../../client";
import { OVERVIEW_OUTDATED_BY_COLUMN_WRITE } from "./overview-items";

/**
 * The most superseded and the most outdated recommendations a read returns,
 * newest first. Both lists only hold what changed since the last completed
 * refresh began, so this caps a pathological project, not a normal one.
 */
const RECENTLY_CLOSED_LIMIT = 200;

const ITEM_SELECT = {
	id: true,
	section: true,
	label: true,
	classification: true,
	horizon: true,
	origin: true,
	position: true,
	revision: true,
} as const satisfies Prisma.ProjectOverviewItemSelect;

const RUN_SELECT = {
	id: true,
	trigger: true,
	mode: true,
	modeOverridden: true,
	status: true,
	startedById: true,
	leaseExpiresAt: true,
	errorCode: true,
	sectionOutcomes: true,
	sourceCategories: true,
	startedAt: true,
	completedAt: true,
} as const satisfies Prisma.ProjectOverviewRefreshRunSelect;

const RECOMMENDATION_SELECT = {
	id: true,
	section: true,
	kind: true,
	targetItemId: true,
	targetLabelSnapshot: true,
	baseRevision: true,
	proposedValue: true,
	flagDetail: true,
	rationale: true,
	confidence: true,
	evidence: true,
	status: true,
	statusReason: true,
	firstRunId: true,
	lastRunId: true,
	createdAt: true,
	updatedAt: true,
} as const satisfies Prisma.ProjectOverviewRecommendationSelect;

/** A refresh run as the read returns it. */
export type OverviewRunRecord = Prisma.ProjectOverviewRefreshRunGetPayload<{
	select: typeof RUN_SELECT;
}>;

/** A recommendation as the read returns it; JSON columns are unparsed. */
export type OverviewRecommendationRecord =
	Prisma.ProjectOverviewRecommendationGetPayload<{
		select: typeof RECOMMENDATION_SELECT;
	}>;

type OverviewReadItemRow = Prisma.ProjectOverviewItemGetPayload<{
	select: typeof ITEM_SELECT;
}>;

/** Everything the read loads, as stored. */
export interface OverviewReadRows {
	project: {
		id: string;
		organizationId: string;
		description: string | null;
		goals: string | null;
		techStack: string[];
		features: string[];
		projectTypes: string[];
		status: string;
		deletedAt: Date | null;
	};
	/** The stored mode, unparsed; null when the project never chose one. */
	refreshMode: string | null;
	items: OverviewReadItemRow[];
	runs: {
		/** The newest COMPLETED run. */
		lastCompleted: OverviewRunRecord | null;
		/** The RUNNING run whose lease has not expired. */
		active: OverviewRunRecord | null;
		/** The newest FAILED run started after the last completed one began. */
		failedSinceLastCompleted: OverviewRunRecord | null;
	};
	/** Every undecided (PENDING) recommendation. */
	pending: OverviewRecommendationRecord[];
	/**
	 * SUPERSEDED and OUTDATED recommendations closed since the last completed
	 * run began; none when no run ever completed.
	 */
	recentlyClosed: OverviewRecommendationRecord[];
}

export interface OverviewReadOptions {
	/** The clock a run's lease is judged against. Tests pin it. */
	now?: Date;
}

/**
 * Load a project's Overview rows in one read-only REPEATABLE READ snapshot.
 * Null when the project does not exist or has no organization. Never writes.
 */
export async function loadProjectOverviewRows(
	projectId: string,
	options: OverviewReadOptions = {},
): Promise<OverviewReadRows | null> {
	const now = options.now ?? new Date();
	return withRLSContext(
		db,
		async (tx) => {
			await tx.$executeRaw`SET TRANSACTION READ ONLY`;
			const project = await tx.project.findUnique({
				where: { id: projectId },
				select: {
					id: true,
					organizationId: true,
					description: true,
					goals: true,
					techStack: true,
					features: true,
					projectTypes: true,
					status: true,
					deletedAt: true,
				},
			});
			if (!project?.organizationId) {
				return null;
			}
			const organizationId = project.organizationId;
			const scope = { projectId, organizationId };

			const settings = await tx.projectOverviewSettings.findFirst({
				where: scope,
				select: { refreshMode: true },
			});
			const items = await tx.projectOverviewItem.findMany({
				where: scope,
				select: ITEM_SELECT,
				orderBy: [
					{ section: "asc" },
					{ position: "asc" },
					{ id: "asc" },
				],
			});
			const lastCompleted = await tx.projectOverviewRefreshRun.findFirst({
				where: { ...scope, status: "COMPLETED" },
				select: RUN_SELECT,
				orderBy: [{ completedAt: "desc" }, { startedAt: "desc" }],
			});
			const active = await tx.projectOverviewRefreshRun.findFirst({
				where: {
					...scope,
					status: "RUNNING",
					leaseExpiresAt: { gt: now },
				},
				select: RUN_SELECT,
				orderBy: { startedAt: "desc" },
			});
			const failedSinceLastCompleted =
				await tx.projectOverviewRefreshRun.findFirst({
					where: {
						...scope,
						status: "FAILED",
						...(lastCompleted
							? { startedAt: { gt: lastCompleted.startedAt } }
							: {}),
					},
					select: RUN_SELECT,
					orderBy: { startedAt: "desc" },
				});
			const pending = await tx.projectOverviewRecommendation.findMany({
				where: { ...scope, status: "PENDING" },
				select: RECOMMENDATION_SELECT,
				orderBy: [{ createdAt: "asc" }, { id: "asc" }],
			});
			// A supersede is written by the completing transaction of the run
			// that supersedes, and only one run runs at a time, so a row
			// superseded at or after the last completed run's start was
			// superseded by that run. Outdated rows use the same window, so a
			// recommendation outdated while that run was in flight is still
			// shown.
			const recentlyClosed = lastCompleted
				? await tx.projectOverviewRecommendation.findMany({
						where: {
							...scope,
							status: { in: ["SUPERSEDED", "OUTDATED"] },
							updatedAt: { gte: lastCompleted.startedAt },
						},
						select: RECOMMENDATION_SELECT,
						orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
						take: RECENTLY_CLOSED_LIMIT * 2,
					})
				: [];

			return {
				project: { ...project, organizationId },
				refreshMode: settings?.refreshMode ?? null,
				items,
				runs: { lastCompleted, active, failedSinceLastCompleted },
				pending,
				recentlyClosed,
			};
		},
		{ isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
	);
}

/** One entry of an item section in the merged view, in display order. */
export interface OverviewReadEntry {
	/** Null for a column entry that has no item yet. */
	itemId: string | null;
	section: OverviewItemSection;
	label: string;
	/**
	 * How many entries with this exact label precede this one in the section.
	 * With `section` and `label` it addresses the entry whether or not it is
	 * persisted.
	 */
	ordinal: number;
	position: number;
	/** OverviewClassification; NONE for an entry with no item yet. */
	classification: string;
	/** OverviewGoalHorizon for goals; null in every other section. */
	horizon: string | null;
	/** OverviewItemOrigin; EXISTING_FIELD for an entry with no item yet. */
	origin: string;
	/** Null for an entry with no item yet. */
	revision: number | null;
}

/** An outdated recommendation, stored as such or only outdated by this read. */
export type OverviewOutdatedRecommendation = OverviewRecommendationRecord & {
	/**
	 * True when the row is still PENDING in the database and this read found
	 * that the columns no longer hold its item. The next write stores it.
	 */
	outdatedOnRead: boolean;
};

/** The Overview as a read sees it, merged with the columns in memory. */
export interface OverviewReadSnapshot {
	projectId: string;
	organizationId: string;
	description: string | null;
	status: string;
	deletedAt: Date | null;
	refreshMode: string | null;
	sections: Record<OverviewItemSection, OverviewReadEntry[]>;
	runs: OverviewReadRows["runs"];
	/** Undecided, after drift: what a reviewer can still decide. */
	pending: OverviewRecommendationRecord[];
	/** Superseded by the last completed run, newest first. */
	superseded: OverviewRecommendationRecord[];
	/** Outdated since the last completed run began, or by drift on this read. */
	outdated: OverviewOutdatedRecommendation[];
}

/**
 * Merge the loaded rows with the legacy columns, in memory, exactly as the
 * next write's sync would (Fizzy #2188). PURE.
 */
export function buildProjectOverviewSnapshot(
	rows: OverviewReadRows,
): OverviewReadSnapshot {
	const { project } = rows;
	const plan = planOverviewSync({
		columns: {
			goals: project.goals,
			techStack: project.techStack,
			features: project.features,
			projectTypes: project.projectTypes,
		},
		items: rows.items,
		pendingRecommendationItemIds: rows.pending.flatMap((recommendation) =>
			recommendation.targetItemId ? [recommendation.targetItemId] : [],
		),
	});

	const originById = new Map(
		rows.items.map((item) => [item.id, item.origin]),
	);
	const sections = {} as Record<OverviewItemSection, OverviewReadEntry[]>;
	for (const section of OVERVIEW_ITEM_SECTIONS) {
		const seen = new Map<string, number>();
		sections[section] = plan.view[section].map((entry) => {
			const ordinal = seen.get(entry.label) ?? 0;
			seen.set(entry.label, ordinal + 1);
			if (entry.kind === "existing") {
				return {
					itemId: entry.id,
					section,
					label: entry.label,
					ordinal,
					position: entry.position,
					classification: entry.classification,
					horizon: entry.horizon,
					origin: originById.get(entry.id) ?? "EXISTING_FIELD",
					revision: entry.revision,
				};
			}
			return {
				itemId: null,
				section,
				label: entry.label,
				ordinal,
				position: entry.position,
				classification: entry.classification,
				horizon: entry.horizon,
				origin: "EXISTING_FIELD",
				revision: null,
			};
		});
	}

	// What the next sync would outdate: undecided recommendations on items
	// the columns no longer hold.
	const removedByDrift = new Set(plan.outdatedRecommendationItemIds);
	const pending: OverviewRecommendationRecord[] = [];
	const outdatedOnRead: OverviewOutdatedRecommendation[] = [];
	for (const recommendation of rows.pending) {
		if (
			recommendation.targetItemId &&
			removedByDrift.has(recommendation.targetItemId)
		) {
			outdatedOnRead.push({
				...recommendation,
				status: "OUTDATED",
				statusReason: OVERVIEW_OUTDATED_BY_COLUMN_WRITE,
				outdatedOnRead: true,
			});
		} else {
			pending.push(recommendation);
		}
	}

	const superseded = rows.recentlyClosed
		.filter((recommendation) => recommendation.status === "SUPERSEDED")
		.slice(0, RECENTLY_CLOSED_LIMIT);
	const outdatedStored = rows.recentlyClosed
		.filter((recommendation) => recommendation.status === "OUTDATED")
		.slice(0, RECENTLY_CLOSED_LIMIT)
		.map((recommendation) => ({
			...recommendation,
			outdatedOnRead: false,
		}));

	return {
		projectId: project.id,
		organizationId: project.organizationId,
		description: project.description,
		status: project.status,
		deletedAt: project.deletedAt,
		refreshMode: rows.refreshMode,
		sections,
		runs: rows.runs,
		pending,
		superseded,
		outdated: [...outdatedOnRead, ...outdatedStored],
	};
}

/**
 * Read a project's Overview: one snapshot, merged in memory (Fizzy #2188).
 * Null when the project does not exist or has no organization. Never writes.
 */
export async function readProjectOverview(
	projectId: string,
	options: OverviewReadOptions = {},
): Promise<OverviewReadSnapshot | null> {
	const rows = await loadProjectOverviewRows(projectId, options);
	return rows ? buildProjectOverviewSnapshot(rows) : null;
}
