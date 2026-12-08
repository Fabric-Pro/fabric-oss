/**
 * What the Roadmap shows right now, as a short text the Fabric Agent reads
 * with every message: the layout, the filters in effect, how many items match
 * and the first of them with their category values. "These items", "the ones
 * without an area" and "the bugs here" then resolve without a question.
 */
import { parseCategoryTag } from "@repo/utils/story-category";

/** Items listed by name; the rest are counted. */
export const PAGE_VIEW_ITEM_LIMIT = 30;
const TITLE_LIMIT = 120;

interface RoadmapPageViewItem {
	identifier: string;
	title: string;
	kind: string;
	tags: readonly { value: string }[];
}

export interface RoadmapPageViewInput {
	projectName?: string | null;
	layout: string;
	groupBy?: string | null;
	/** The roadmap's URL filters; defaults (empty, false) are left out. */
	filters: Readonly<Record<string, unknown>>;
	showClosed: boolean;
	items: readonly RoadmapPageViewItem[];
	categories: readonly { key: string; name: string }[];
}

/** One filter as text, or null when it is at its default. */
function filterText(key: string, value: unknown): string | null {
	if (value === null || value === undefined || value === false) {
		return null;
	}
	if (Array.isArray(value)) {
		return value.length > 0 ? `${key}=${value.join("|")}` : null;
	}
	if (typeof value === "string") {
		return value.trim() ? `${key}=${JSON.stringify(value.trim())}` : null;
	}
	if (value === true) {
		return key;
	}
	return `${key}=${String(value)}`;
}

/** The OR/AND switch of tag filters says nothing without tags. */
const DEPENDENT_FILTERS: Record<string, string> = { tagsLogic: "tags" };

function categoryValues(
	item: RoadmapPageViewItem,
	names: ReadonlyMap<string, string>,
): string {
	const byCategory = new Map<string, string[]>();
	for (const tag of item.tags) {
		const parsed = parseCategoryTag(tag.value);
		const name = parsed ? names.get(parsed.key) : undefined;
		if (!parsed || !name) {
			continue;
		}
		byCategory.set(name, [...(byCategory.get(name) ?? []), parsed.text]);
	}
	return [...names.values()]
		.map((name) => `${name}: ${byCategory.get(name)?.join(", ") || "none"}`)
		.join("; ");
}

export function describeRoadmapPageView(input: RoadmapPageViewInput): string {
	const filters = Object.entries(input.filters)
		.filter(([key]) => {
			const dependsOn = DEPENDENT_FILTERS[key];
			return (
				!dependsOn || filterText(dependsOn, input.filters[dependsOn])
			);
		})
		.map(([key, value]) => filterText(key, value))
		.filter((text): text is string => text !== null);
	const names = new Map(input.categories.map((c) => [c.key, c.name]));
	const shown = input.items.slice(0, PAGE_VIEW_ITEM_LIMIT);
	const more = input.items.length - shown.length;
	return [
		`Page: the Roadmap${input.projectName ? ` of ${input.projectName}` : ""}, ${input.layout} layout${input.groupBy ? `, grouped by ${input.groupBy}` : ""}.`,
		`Filters: ${filters.length > 0 ? filters.join(", ") : "none"}; closed items ${input.showClosed ? "shown" : "hidden"}.`,
		`The user sees ${input.items.length} work ${input.items.length === 1 ? "item" : "items"}${shown.length > 0 ? ":" : "."}`,
		...shown.map(
			(item) =>
				`- ${item.identifier} (${item.kind.toLowerCase()}) ${item.title.slice(0, TITLE_LIMIT)}${names.size > 0 ? ` [${categoryValues(item, names)}]` : ""}`,
		),
		more > 0 ? `- and ${more} more` : null,
		'"These items", "here" or "on screen" mean the items above.',
	]
		.filter(Boolean)
		.join("\n");
}
