/**
 * Roadmap helpers for work item categories. Category values ride on
 * `<key>:<slug>` tags; older tags may hold another spelling ("area:Payments
 * Module"). The roadmap rewrites those to the catalog's canonical tag once,
 * so filtering, grouping and badges all compare plain strings.
 */
import {
	categoryTagValue,
	findCategoryValueMatch,
	parseCategoryTag,
} from "@repo/utils/story-category";
import type { RoadmapCategoryFieldKey } from "../hooks/useRoadmapView";
import type { StoryCategory } from "../hooks/useStoryCategories";

const CATEGORY_GROUP_PREFIX = "category:";
export const NO_CATEGORY_VALUE_LANE = "category-none";

/** The category a `category:<key>` group-by points at, if it still exists. */
export function categoryForGroupBy(
	groupBy: string,
	categories: readonly StoryCategory[],
): StoryCategory | null {
	if (!groupBy.startsWith(CATEGORY_GROUP_PREFIX)) {
		return null;
	}
	const key = groupBy.slice(CATEGORY_GROUP_PREFIX.length);
	return categories.find((c) => c.key === key) ?? null;
}

type Tagged = {
	tags: { id: string; value: string; createdById: string | null }[];
};

/**
 * Rewrite category tags to the catalog's canonical `<key>:<slug>`. Stories
 * whose tags are already canonical keep their identity.
 */
export function canonicalizeCategoryTags<T extends Tagged>(
	stories: T[],
	categories: readonly StoryCategory[],
): T[] {
	if (categories.length === 0) {
		return stories;
	}
	const byKey = new Map(categories.map((c) => [c.key, c]));
	return stories.map((story) => {
		let changed = false;
		const seen = new Set<string>();
		const tags: T["tags"] = [];
		for (const tag of story.tags ?? []) {
			const parsed = parseCategoryTag(tag.value);
			const category = parsed ? byKey.get(parsed.key) : undefined;
			const value =
				parsed && category
					? findCategoryValueMatch(category.values, parsed.text)
					: null;
			const canonical =
				category && value
					? categoryTagValue(category.key, value.slug)
					: null;
			if (canonical && seen.has(canonical)) {
				changed = true;
				continue;
			}
			if (canonical) {
				seen.add(canonical);
			}
			if (canonical && canonical !== tag.value) {
				changed = true;
				tags.push({ ...tag, value: canonical });
			} else {
				tags.push(tag);
			}
		}
		return changed ? { ...story, tags } : story;
	});
}

/** Lane keys a story belongs to under a category grouping (one per value). */
export function categoryLaneKeys(
	story: Tagged,
	category: StoryCategory,
): string[] {
	const keys: string[] = [];
	for (const value of category.values) {
		const tag = categoryTagValue(category.key, value.slug);
		if (story.tags?.some((t) => t.value === tag)) {
			keys.push(value.id);
		}
	}
	return keys.length > 0 ? keys : [NO_CATEGORY_VALUE_LANE];
}

/** One category shown as its own card field on a roadmap row. */
export type RowCategoryColumn = {
	field: RoadmapCategoryFieldKey;
	key: string;
	name: string;
	/** Canonical `<key>:<slug>` tag → value name. */
	valueNames: ReadonlyMap<string, string>;
};

/** What a row needs to split its tags: the category columns to show and
 * every category key (whose tags never appear among the free tags). */
export type RowCategories = {
	columns: readonly RowCategoryColumn[];
	keys: ReadonlySet<string>;
};

/**
 * The category card fields a row renders, in `fieldOrder`. A category hidden
 * in the view settings is left out, and so is the category the roadmap is
 * grouped by — its lane already names the value.
 */
export function buildRowCategories(
	categories: readonly StoryCategory[],
	fieldOrder: readonly string[],
	isVisible: (field: RoadmapCategoryFieldKey) => boolean,
	groupedCategoryKey: string | null,
): RowCategories {
	const byField = new Map(
		categories.map((c) => [`category:${c.key}` as const, c]),
	);
	const columns: RowCategoryColumn[] = [];
	for (const field of fieldOrder) {
		const category = byField.get(field as RoadmapCategoryFieldKey);
		if (
			!category ||
			category.key === groupedCategoryKey ||
			!isVisible(field as RoadmapCategoryFieldKey)
		) {
			continue;
		}
		columns.push({
			field: field as RoadmapCategoryFieldKey,
			key: category.key,
			name: category.name,
			valueNames: new Map(
				category.values.map((v) => [
					categoryTagValue(category.key, v.slug),
					v.name,
				]),
			),
		});
	}
	return { columns, keys: new Set(categories.map((c) => c.key)) };
}

/** Tags that are not values of any project category. */
export function freeTags<T extends { value: string }>(
	tags: readonly T[],
	categoryKeys: ReadonlySet<string>,
): T[] {
	if (categoryKeys.size === 0) {
		return [...tags];
	}
	return tags.filter((tag) => {
		const parsed = parseCategoryTag(tag.value);
		return !parsed || !categoryKeys.has(parsed.key);
	});
}

/** The value names a story holds in one category; a value the catalog no
 * longer has shows its tag text. */
export function categoryValueNames(
	tags: readonly { value: string }[],
	column: RowCategoryColumn,
): string[] {
	const names: string[] = [];
	for (const tag of tags) {
		const parsed = parseCategoryTag(tag.value);
		if (!parsed || parsed.key !== column.key) {
			continue;
		}
		names.push(column.valueNames.get(tag.value) ?? parsed.text);
	}
	return names;
}
