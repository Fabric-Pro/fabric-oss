import { MAX_TAG_LENGTH } from "./tag-value";

/**
 * Work item categories (such as "Area") ride on Fabric-internal StoryTag
 * rows shaped `<categoryKey>:<valueSlug>`. User-typed tags cannot contain a
 * colon, so these never collide with free tags, and PM sync never pushes
 * StoryTag rows outward.
 *
 * This module is the one place that turns free text into a category key, a
 * value slug and a match key. Pure: client and server share it.
 */

/** The built-in category every project gets. */
export const AREA_CATEGORY_KEY = "area";
export const AREA_CATEGORY_NAME = "Area";

/** Marker prefixes owned by other features; a category may not reuse them. */
export const RESERVED_CATEGORY_KEYS = ["phase", "priority", "supersedes"];

export const CATEGORY_KEY_PATTERN = /^[a-z][a-z0-9-]{0,19}$/;
export const MAX_CATEGORY_NAME_LENGTH = 40;
export const MAX_CATEGORY_VALUE_NAME_LENGTH = 60;

const SEPARATOR = ":";

/**
 * Lowercase, accent-free, hyphen-joined form of a name. Letters and digits of
 * any script survive; everything else becomes a single hyphen.
 */
export function slugifyCategoryText(raw: string): string {
	return raw
		.normalize("NFKD")
		.replace(/\p{M}+/gu, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, "-")
		.replace(/^-+|-+$/g, "");
}

/** A category key from a display name, e.g. "Product Area" -> "product-area". */
export function categoryKeyFromName(name: string): string {
	return slugifyCategoryText(name).slice(0, 20).replace(/-+$/g, "");
}

/** The longest slug that still fits a StoryTag value for this key. */
export function maxValueSlugLength(categoryKey: string): number {
	return MAX_TAG_LENGTH - categoryKey.length - SEPARATOR.length;
}

/** A value slug from a display name, trimmed to fit the tag for `categoryKey`. */
export function categoryValueSlug(categoryKey: string, name: string): string {
	return slugifyCategoryText(name)
		.slice(0, maxValueSlugLength(categoryKey))
		.replace(/-+$/g, "");
}

function singularize(word: string): string {
	if (word.length > 4 && word.endsWith("ies")) {
		return `${word.slice(0, -3)}y`;
	}
	if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) {
		return word.slice(0, -1);
	}
	return word;
}

/**
 * The form two spellings are compared by: slugified, hyphens dropped and the
 * last word singular. "Payments", "payment" and "PAY-MENT" all match;
 * "AI Assistant" and "ai-assistant" match.
 */
export function categoryMatchKey(text: string): string {
	const words = slugifyCategoryText(text).split("-").filter(Boolean);
	if (words.length === 0) {
		return "";
	}
	const last = words.length - 1;
	words[last] = singularize(words[last] as string);
	return words.join("");
}

/** The StoryTag value that marks a work item with a category value. */
export function categoryTagValue(
	categoryKey: string,
	valueSlug: string,
): string {
	return `${categoryKey}${SEPARATOR}${valueSlug}`;
}

/** The StoryTag prefix shared by every value of a category. */
export function categoryTagPrefix(categoryKey: string): string {
	return `${categoryKey}${SEPARATOR}`;
}

/**
 * Split a StoryTag value into category key and raw value text. Returns null
 * for a plain tag (no colon, or a prefix that is not a valid key).
 */
export function parseCategoryTag(
	tagValue: string,
): { key: string; text: string } | null {
	const at = tagValue.indexOf(SEPARATOR);
	if (at <= 0) {
		return null;
	}
	const key = tagValue.slice(0, at).trim().toLowerCase();
	const text = tagValue.slice(at + 1).trim();
	if (!CATEGORY_KEY_PATTERN.test(key) || text.length === 0) {
		return null;
	}
	return { key, text };
}

/** True when a tag is any colon-prefixed Fabric marker, not a user tag. */
export function isCategoryShapedTag(tagValue: string): boolean {
	return parseCategoryTag(tagValue) !== null;
}

export interface CategoryValueMatchable {
	slug: string;
	aliases: readonly string[];
}

/** Every match key a catalog value answers to (its slug and its aliases). */
export function categoryValueMatchKeys(
	value: CategoryValueMatchable,
): Set<string> {
	const keys = new Set<string>();
	for (const text of [value.slug, ...value.aliases]) {
		const key = categoryMatchKey(text);
		if (key) {
			keys.add(key);
		}
	}
	return keys;
}

/** The catalog value a free-text name resolves to, or null when none does. */
export function findCategoryValueMatch<T extends CategoryValueMatchable>(
	values: readonly T[],
	name: string,
): T | null {
	const key = categoryMatchKey(name);
	if (!key) {
		return null;
	}
	return values.find((v) => categoryValueMatchKeys(v).has(key)) ?? null;
}
