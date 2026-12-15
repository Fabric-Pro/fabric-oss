/**
 * Marking accepted To Be Overview items for prompts (Fizzy #2188).
 *
 * PURE: no database, no Prisma client.
 *
 * The legacy `Project` columns are a projection of the Overview items, To Be
 * included (see `project-overview-sync.ts`). About thirty readers format those
 * columns into prompts, agent inputs and coding-agent context, through several
 * formatter families and in Temporal workflow code. Marking the VALUES rather
 * than the formatters reaches every one of them unchanged: a To Be entry keeps
 * its place in the same string or `string[]`, with `OVERVIEW_PLANNED_MARKER`
 * appended.
 *
 * Classification comes from the same in-memory merge the Overview read and
 * the next write's sync use (`planOverviewSync`). For the lists the emitted
 * text is the column's own bytes, never an item's label, so a column entry
 * with no matching item (drift) is Not classified and stays unmarked. Goals
 * are prose: when the column canonically equals the goal items' projection
 * and one of them is To Be, the projection (items joined by a blank line) is
 * emitted with the marker; otherwise the column's bytes are returned as they
 * are.
 *
 * The marker is prompt-only. It must never be written to a column or saved in
 * model output; `stripOverviewPlannedMarker` removes it before a save.
 */

import type { OverviewClassification } from "@repo/utils/project-overview";
import {
	goalsCanonicallyEqual,
	type OverviewSyncItem,
	planOverviewSync,
	projectGoals,
} from "./project-overview-sync";

/**
 * Appended to each accepted To Be entry. It states only what Fabric records,
 * that a person accepted the entry as future direction, and makes no claim
 * about whether it exists today: nothing tracks that.
 */
export const OVERVIEW_PLANNED_MARKER = "(planned: accepted future direction)";

const TO_BE: OverviewClassification = "TO_BE";

/** Kept in step with `GOALS_PROJECTION_DELIMITER` in the sync module. */
const GOALS_DELIMITER = "\n\n";

/** The four columns as a prompt reader holds them; any subset may be present. */
export interface OverviewPromptFields {
	goals?: string | null;
	techStack?: readonly string[] | null;
	features?: readonly string[] | null;
	projectTypes?: readonly string[] | null;
}

/** An entry's text with the marker appended. */
export function withOverviewPlannedMarker(text: string): string {
	return `${text} ${OVERVIEW_PLANNED_MARKER}`;
}

/**
 * Remove every exact occurrence of the marker, with the space before it when
 * there is one. Text without the marker is returned unchanged.
 */
export function stripOverviewPlannedMarker(text: string): string {
	if (!text.includes(OVERVIEW_PLANNED_MARKER)) {
		return text;
	}
	return text
		.split(` ${OVERVIEW_PLANNED_MARKER}`)
		.join("")
		.split(OVERVIEW_PLANNED_MARKER)
		.join("");
}

/** Whether any item is accepted as To Be. */
export function hasPlannedOverviewItem(
	items: readonly Pick<OverviewSyncItem, "classification">[],
): boolean {
	return items.some((item) => item.classification === TO_BE);
}

function markList(
	column: readonly string[],
	view: ReadonlyArray<{ kind: string; classification: string }>,
): string[] | null {
	// The list view is one unit per column entry, in column order. Anything
	// else means the merge did not run as expected: leave the column alone.
	if (view.length !== column.length) {
		return null;
	}
	let marked = false;
	const out = column.map((entry, index) => {
		const unit = view[index];
		if (unit?.kind === "existing" && unit.classification === TO_BE) {
			marked = true;
			return withOverviewPlannedMarker(entry);
		}
		return entry;
	});
	return marked ? out : null;
}

function markGoals(
	column: string,
	goalItems: readonly OverviewSyncItem[],
	view: ReadonlyArray<{
		kind: string;
		label: string;
		classification: string;
	}>,
): string | null {
	// Prose: marked only when the column canonically equals the items'
	// projection, so every goal's text is known. On drift the column is
	// returned untouched rather than guessed at.
	if (!goalsCanonicallyEqual(column, projectGoals(goalItems))) {
		return null;
	}
	if (!view.some((unit) => unit.classification === TO_BE)) {
		return null;
	}
	return view
		.map((unit) =>
			unit.kind === "existing" && unit.classification === TO_BE
				? withOverviewPlannedMarker(unit.label)
				: unit.label,
		)
		.join(GOALS_DELIMITER);
}

/**
 * The same fields with each accepted To Be entry marked. A field with no To
 * Be entry keeps its exact value; when nothing is marked the input object
 * itself is returned. Only the keys the input carries are returned, and every
 * other property of the input passes through.
 */
export function markPlannedOverviewFields<T extends OverviewPromptFields>(
	fields: T,
	items: readonly OverviewSyncItem[],
): T {
	if (!hasPlannedOverviewItem(items)) {
		return fields;
	}

	// Sections are independent in the merge, so an absent column is passed as
	// empty and its result is ignored.
	const plan = planOverviewSync({
		columns: {
			goals: fields.goals ?? null,
			techStack: fields.techStack ?? [],
			features: fields.features ?? [],
			projectTypes: fields.projectTypes ?? [],
		},
		items,
		pendingRecommendationItemIds: [],
	});

	const changes: Partial<Record<keyof OverviewPromptFields, unknown>> = {};

	if (typeof fields.goals === "string" && fields.goals.length > 0) {
		const goals = markGoals(
			fields.goals,
			items.filter((item) => item.section === "goals"),
			plan.view.goals,
		);
		if (goals !== null) {
			changes.goals = goals;
		}
	}

	const lists = [
		["techStack", "techStack"],
		["features", "featureSnapshot"],
		["projectTypes", "projectTypes"],
	] as const;
	for (const [key, section] of lists) {
		const column = fields[key];
		if (!column || column.length === 0) {
			continue;
		}
		const marked = markList(column, plan.view[section]);
		if (marked !== null) {
			changes[key] = marked;
		}
	}

	if (Object.keys(changes).length === 0) {
		return fields;
	}
	return { ...fields, ...changes } as T;
}
