export const ROLE_TAG_MAX = 50;
const ROLE_TAG_PATTERN = /^(?!.*---)[a-zA-Z0-9_\-./ ]+$/;

export const REPOSITORY_DESCRIPTION_MAX = 200;

/** Error for one description, or null when it is empty or valid. */
export function repositoryDescriptionError(value: string): string | null {
	const t = value.trim();
	if (t.length > REPOSITORY_DESCRIPTION_MAX) {
		return `Up to ${REPOSITORY_DESCRIPTION_MAX} characters`;
	}
	if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(t)) {
		return "Single line only";
	}
	return null;
}

/** Error for one tag, or null when it is empty or valid. */
export function roleTagError(tag: string): string | null {
	const t = tag.trim();
	if (!t) {
		return null;
	}
	if (t.length > ROLE_TAG_MAX) {
		return `Up to ${ROLE_TAG_MAX} characters`;
	}
	if (!ROLE_TAG_PATTERN.test(t)) {
		return "Letters, numbers, spaces, - _ . / only (no ---)";
	}
	return null;
}

/** Lower-cased tags that appear more than once. */
export function duplicateRoleTags(
	tags: Array<string | null | undefined>,
): Set<string> {
	const seen = new Set<string>();
	const dupes = new Set<string>();
	for (const raw of tags) {
		const t = raw?.trim().toLowerCase();
		if (!t) {
			continue;
		}
		(seen.has(t) ? dupes : seen).add(t);
	}
	return dupes;
}

/** Trimmed, non-empty role tags from any number of repository lists. */
export function collectRoleTags(
	...lists: Array<Array<{ roleTag?: string | null }> | undefined>
): string[] {
	return lists
		.flatMap((l) => l ?? [])
		.map((r) => r.roleTag?.trim())
		.filter((t): t is string => Boolean(t));
}
