/**
 * Sync between Overview items and the legacy `Project` columns (Fizzy #2188).
 *
 * PURE: no database, no Prisma client. The caller reads the four columns and
 * the project's items inside the transaction that holds the project row lock,
 * runs `planOverviewSync`, and applies the operations it returns.
 *
 * The columns are a projection of the items, and the column wins on drift:
 * `projects.update`, project creation, draft saves and the repository import
 * still write the columns directly. Sync therefore matches the column's
 * entries to items, keeps a matched item's identity and state, materializes a
 * new entry as a Not classified item, and removes an unmatched item. Sync NEVER
 * writes a column, so a second sync after the operations are applied finds no
 * drift.
 *
 * Lists (`techStack`, `features`, `projectTypes`) compare as raw arrays and
 * match as a multiset of exact strings. Goals are prose and compare in a
 * canonical form (see `canonicalGoalLines`).
 */

import {
	OVERVIEW_ITEM_SECTIONS,
	type OverviewGoalHorizon,
	type OverviewItemSection,
} from "@repo/utils/project-overview";

/**
 * How goal items are joined into `Project.goals`: a blank line between goals.
 *
 * No writer splits goals today. The column is free text from one textarea
 * (and 2-4 sentences from the repository import), so a single goal may span
 * several lines, such as a lead sentence with bullets under it. A blank line
 * is therefore the only safe boundary between goals: text an outside write
 * adds is split into new goals at blank lines only, and splitting further is
 * left to a reviewed recommendation. Comparison and matching ignore blank
 * lines entirely (see `canonicalGoalLines`), so a projection joined this way
 * canonically equals the column it came from.
 */
const GOALS_PROJECTION_DELIMITER = "\n\n";

/**
 * What `Project.goals` holds with no goals: the empty string, which is what
 * `projects.update` stores when a person clears the goals field.
 */
export const EMPTY_GOALS_COLUMN_VALUE = "";

/** The four legacy columns, as Prisma returns them. */
export interface OverviewSyncColumns {
	goals: string | null;
	techStack: readonly string[] | null;
	features: readonly string[] | null;
	projectTypes: readonly string[] | null;
}

/**
 * The fields of a stored Overview item that sync reads. Vocabulary fields are
 * plain strings because the table stores them as text; an item whose section
 * is not one of the four item sections is ignored.
 */
export interface OverviewSyncItem {
	id: string;
	section: string;
	label: string;
	classification: string;
	horizon: string | null;
	position: number;
	revision: number;
}

/** A column entry that has no item yet. */
interface OverviewSyncCreate {
	section: OverviewItemSection;
	/** The entry verbatim; for goals, the new goal's text. */
	label: string;
	/**
	 * How many entries with this exact label precede this one in the section's
	 * merged view. Section, label and ordinal address an entry that is not
	 * persisted yet.
	 */
	ordinal: number;
	position: number;
	classification: "NONE";
	/** `UNSPECIFIED` for goals, null for every other section. */
	horizon: OverviewGoalHorizon | null;
	origin: "EXISTING_FIELD";
}

/** An item whose entry is gone from its column. The caller logs it. */
interface OverviewSyncDelete {
	id: string;
	section: OverviewItemSection;
	label: string;
	/** The item had an undecided recommendation, which becomes outdated. */
	hadPendingRecommendation: boolean;
}

/**
 * An item that keeps its identity at a new position. Repositioning never
 * bumps the revision, so it never outdates a recommendation.
 */
interface OverviewSyncReposition {
	id: string;
	section: OverviewItemSection;
	fromPosition: number;
	toPosition: number;
}

/** One entry of a section after the plan is applied, in position order. */
type OverviewSyncViewEntry =
	| {
			kind: "existing";
			id: string;
			section: OverviewItemSection;
			label: string;
			classification: string;
			horizon: string | null;
			position: number;
			revision: number;
	  }
	| ({ kind: "created" } & Omit<OverviewSyncCreate, "origin">);

export interface OverviewSyncPlan {
	creates: OverviewSyncCreate[];
	deletes: OverviewSyncDelete[];
	repositions: OverviewSyncReposition[];
	/** Removed items that had an undecided recommendation: mark it outdated. */
	outdatedRecommendationItemIds: string[];
	/** Each section as it reads once the operations are applied. */
	view: Record<OverviewItemSection, OverviewSyncViewEntry[]>;
}

export interface OverviewSyncInput {
	columns: OverviewSyncColumns;
	items: readonly OverviewSyncItem[];
	/** Items that currently have an undecided (PENDING) recommendation. */
	pendingRecommendationItemIds: Iterable<string>;
}

/** What a projection reads; a merged view entry without an id qualifies. */
export interface OverviewProjectableItem {
	id?: string;
	section: string;
	label: string;
	position: number;
}

const LIST_SECTION_COLUMNS = {
	featureSnapshot: "features",
	techStack: "techStack",
	projectTypes: "projectTypes",
} as const satisfies Record<
	Exclude<OverviewItemSection, "goals">,
	keyof OverviewSyncColumns
>;

function normalizeLineEndings(value: string): string {
	return value.replace(/\r\n?/g, "\n");
}

/**
 * The canonical form of a goals value: line endings normalized, every line
 * trimmed, empty lines dropped. Null, empty and whitespace-only all yield no
 * lines, which is "no goals".
 */
function canonicalGoalLines(value: string | null | undefined): string[] {
	if (!value) {
		return [];
	}
	return normalizeLineEndings(value)
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export function canonicalGoals(value: string | null | undefined): string {
	return canonicalGoalLines(value).join("\n");
}

/** Two goals values are equal when their canonical forms match. */
export function goalsCanonicallyEqual(
	a: string | null | undefined,
	b: string | null | undefined,
): boolean {
	return canonicalGoals(a) === canonicalGoals(b);
}

/** Position order within a section; equal positions fall back to the id. */
export function compareByPosition(
	a: { position: number; id?: string },
	b: { position: number; id?: string },
): number {
	if (a.position !== b.position) {
		return a.position - b.position;
	}
	const aId = a.id ?? "";
	const bId = b.id ?? "";
	return aId < bId ? -1 : aId > bId ? 1 : 0;
}

function sectionLabels(
	section: OverviewItemSection,
	items: readonly OverviewProjectableItem[],
): string[] {
	return items
		.filter((item) => item.section === section)
		.sort(compareByPosition)
		.map((item) => item.label);
}

/**
 * `Project.goals` for a set of items: every goal item, To Be included, in
 * position order. No goals project to `EMPTY_GOALS_COLUMN_VALUE`.
 */
export function projectGoals(
	items: readonly OverviewProjectableItem[],
): string {
	return sectionLabels("goals", items).join(GOALS_PROJECTION_DELIMITER);
}

/** `Project.techStack` for a set of items, To Be included. */
export function projectTechStack(
	items: readonly OverviewProjectableItem[],
): string[] {
	return sectionLabels("techStack", items);
}

/** `Project.features` (the Feature Snapshot) for a set of items, To Be included. */
export function projectFeatures(
	items: readonly OverviewProjectableItem[],
): string[] {
	return sectionLabels("featureSnapshot", items);
}

/** `Project.projectTypes` for a set of items, To Be included. */
export function projectProjectTypes(
	items: readonly OverviewProjectableItem[],
): string[] {
	return sectionLabels("projectTypes", items);
}

export function isEmptyOverviewSyncPlan(plan: OverviewSyncPlan): boolean {
	return (
		plan.creates.length === 0 &&
		plan.deletes.length === 0 &&
		plan.repositions.length === 0
	);
}

/**
 * Keep order when copies must go: classified before unclassified, then an
 * undecided recommendation before none, then position. Unclassified copies
 * without an undecided recommendation are removed first.
 */
function compareKeepPriority(
	pending: ReadonlySet<string>,
): (a: OverviewSyncItem, b: OverviewSyncItem) => number {
	return (a, b) => {
		const aClassified = a.classification !== "NONE" ? 0 : 1;
		const bClassified = b.classification !== "NONE" ? 0 : 1;
		if (aClassified !== bClassified) {
			return aClassified - bClassified;
		}
		const aPending = pending.has(a.id) ? 0 : 1;
		const bPending = pending.has(b.id) ? 0 : 1;
		if (aPending !== bPending) {
			return aPending - bPending;
		}
		return compareByPosition(a, b);
	};
}

/** A unit of a section after sync, before ordinals are assigned. */
type PlannedUnit =
	| { kind: "existing"; item: OverviewSyncItem }
	| { kind: "created"; label: string };

interface SectionPlan {
	/** In the section's new order; the index is the new position. */
	units: PlannedUnit[];
	removed: OverviewSyncItem[];
	/** Canonically equal goals: every stored position stays as it is. */
	unchanged?: boolean;
}

function planListSection(
	column: readonly string[] | null,
	items: readonly OverviewSyncItem[],
	pending: ReadonlySet<string>,
): SectionPlan {
	const entries = column ?? [];
	const occurrences = new Map<string, number>();
	for (const entry of entries) {
		occurrences.set(entry, (occurrences.get(entry) ?? 0) + 1);
	}

	const byLabel = new Map<string, OverviewSyncItem[]>();
	for (const item of items) {
		const copies = byLabel.get(item.label) ?? [];
		copies.push(item);
		byLabel.set(item.label, copies);
	}

	// Per label, the copies that stay, in their current order; they take the
	// column's occurrences of that label in turn.
	const survivors = new Map<string, OverviewSyncItem[]>();
	const removed: OverviewSyncItem[] = [];
	for (const [label, copies] of byLabel) {
		const ranked = [...copies].sort(compareKeepPriority(pending));
		const needed = occurrences.get(label) ?? 0;
		survivors.set(label, ranked.slice(0, needed).sort(compareByPosition));
		removed.push(...ranked.slice(needed));
	}

	const units: PlannedUnit[] = entries.map((entry) => {
		const kept = survivors.get(entry)?.shift();
		return kept
			? { kind: "existing", item: kept }
			: { kind: "created", label: entry };
	});
	return { units, removed: removed.sort(compareByPosition) };
}

/** The column's canonical lines, each tagged with the paragraph it sits in. */
function goalColumnLines(
	column: string,
): Array<{ text: string; paragraph: number }> {
	const lines: Array<{ text: string; paragraph: number }> = [];
	let paragraph = 0;
	let previousBlank = false;
	for (const raw of normalizeLineEndings(column).split("\n")) {
		const text = raw.trim();
		if (text.length === 0) {
			previousBlank = true;
			continue;
		}
		if (previousBlank && lines.length > 0) {
			paragraph += 1;
		}
		previousBlank = false;
		lines.push({ text, paragraph });
	}
	return lines;
}

function planGoalsSection(
	column: string | null,
	items: readonly OverviewSyncItem[],
	pending: ReadonlySet<string>,
): SectionPlan {
	const ordered = [...items].sort(compareByPosition);

	// Canonically equal: nothing to do, and the column keeps its bytes.
	if (goalsCanonicallyEqual(column, projectGoals(ordered))) {
		return {
			units: ordered.map((item) => ({ kind: "existing", item })),
			removed: [],
			unchanged: true,
		};
	}

	// No goal items yet: the whole column becomes ONE verbatim goal, so its
	// projection is byte-identical. Splitting it is a recommendation's job.
	if (ordered.length === 0) {
		return {
			units: [
				{ kind: "created", label: column ?? EMPTY_GOALS_COLUMN_VALUE },
			],
			removed: [],
		};
	}

	// Drift. Match existing items against the new value first, in canonical
	// lines, so an item whose text is still present keeps its identity even
	// when it spans blank lines. Longer items claim first, so a one-line goal
	// cannot take a line out of a multi-paragraph goal that is still whole.
	const lines = goalColumnLines(column ?? "");
	const claimedBy: Array<OverviewSyncItem | null> = lines.map(() => null);
	const claimStart = new Map<OverviewSyncItem, number>();
	const keepOrder = compareKeepPriority(pending);
	const candidates = ordered
		.map((item) => ({ item, itemLines: canonicalGoalLines(item.label) }))
		.sort(
			(a, b) =>
				b.itemLines.length - a.itemLines.length ||
				keepOrder(a.item, b.item),
		);

	const removed: OverviewSyncItem[] = [];
	for (const { item, itemLines } of candidates) {
		const start =
			itemLines.length === 0
				? -1
				: findUnclaimedRun(lines, claimedBy, itemLines);
		if (start === -1) {
			removed.push(item);
			continue;
		}
		for (let i = start; i < start + itemLines.length; i += 1) {
			claimedBy[i] = item;
		}
		claimStart.set(item, start);
	}

	// The unmatched remainder becomes new goals, split at blank lines and at
	// matched goals.
	const units: Array<{ start: number; unit: PlannedUnit }> = [];
	for (const [item, start] of claimStart) {
		units.push({ start, unit: { kind: "existing", item } });
	}
	let group: { start: number; texts: string[]; paragraph: number } | null =
		null;
	const flush = () => {
		if (group) {
			units.push({
				start: group.start,
				unit: { kind: "created", label: group.texts.join("\n") },
			});
			group = null;
		}
	};
	lines.forEach((line, index) => {
		if (claimedBy[index]) {
			flush();
			return;
		}
		if (group && group.paragraph !== line.paragraph) {
			flush();
		}
		if (!group) {
			group = { start: index, texts: [], paragraph: line.paragraph };
		}
		group.texts.push(line.text);
	});
	flush();

	units.sort((a, b) => a.start - b.start);
	return {
		units: units.map(({ unit }) => unit),
		removed: removed.sort(compareByPosition),
	};
}

function findUnclaimedRun(
	lines: ReadonlyArray<{ text: string }>,
	claimedBy: ReadonlyArray<OverviewSyncItem | null>,
	itemLines: readonly string[],
): number {
	for (let start = 0; start + itemLines.length <= lines.length; start += 1) {
		let matches = true;
		for (let offset = 0; offset < itemLines.length; offset += 1) {
			if (
				claimedBy[start + offset] ||
				lines[start + offset]?.text !== itemLines[offset]
			) {
				matches = false;
				break;
			}
		}
		if (matches) {
			return start;
		}
	}
	return -1;
}

/**
 * Plan the sync of every item section with its legacy column. Never throws on
 * stored data: any column value materializes, and label bounds apply only to
 * writes through the item path.
 */
export function planOverviewSync(input: OverviewSyncInput): OverviewSyncPlan {
	const pending = new Set(input.pendingRecommendationItemIds);
	const plan: OverviewSyncPlan = {
		creates: [],
		deletes: [],
		repositions: [],
		outdatedRecommendationItemIds: [],
		view: {
			goals: [],
			featureSnapshot: [],
			techStack: [],
			projectTypes: [],
		},
	};

	for (const section of OVERVIEW_ITEM_SECTIONS) {
		const items = input.items.filter((item) => item.section === section);
		const { units, removed, unchanged } =
			section === "goals"
				? planGoalsSection(input.columns.goals, items, pending)
				: planListSection(
						input.columns[LIST_SECTION_COLUMNS[section]],
						items,
						pending,
					);

		for (const item of removed) {
			const hadPendingRecommendation = pending.has(item.id);
			plan.deletes.push({
				id: item.id,
				section,
				label: item.label,
				hadPendingRecommendation,
			});
			if (hadPendingRecommendation) {
				plan.outdatedRecommendationItemIds.push(item.id);
			}
		}

		const seen = new Map<string, number>();
		units.forEach((unit, index) => {
			const label =
				unit.kind === "existing" ? unit.item.label : unit.label;
			const ordinal = seen.get(label) ?? 0;
			seen.set(label, ordinal + 1);

			if (unit.kind === "existing") {
				const { item } = unit;
				const position = unchanged ? item.position : index;
				if (position !== item.position) {
					plan.repositions.push({
						id: item.id,
						section,
						fromPosition: item.position,
						toPosition: position,
					});
				}
				plan.view[section].push({
					kind: "existing",
					id: item.id,
					section,
					label: item.label,
					classification: item.classification,
					horizon: item.horizon,
					position,
					revision: item.revision,
				});
				return;
			}

			const create: OverviewSyncCreate = {
				section,
				label,
				ordinal,
				position: index,
				classification: "NONE",
				horizon: section === "goals" ? "UNSPECIFIED" : null,
				origin: "EXISTING_FIELD",
			};
			plan.creates.push(create);
			const { origin: _origin, ...entry } = create;
			plan.view[section].push({ kind: "created", ...entry });
		});
	}

	return plan;
}
