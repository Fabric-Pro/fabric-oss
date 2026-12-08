/**
 * Work item categories: a per-project catalog of named groupings ("Area"
 * first) whose values a work item carries as `<key>:<slug>` StoryTag rows.
 *
 * Every write that names a value goes through resolution first, so "payment",
 * "Payments" and a known alias land on one catalog row and one tag. Tags
 * written before the catalog existed (scope intake's `area:<name>`) are read
 * by match key, so they count and filter without a rewrite.
 */
import {
	AREA_CATEGORY_KEY,
	AREA_CATEGORY_NAME,
	CATEGORY_KEY_PATTERN,
	categoryKeyFromName,
	categoryMatchKey,
	categoryTagPrefix,
	categoryTagValue,
	categoryValueMatchKeys,
	categoryValueSlug,
	findCategoryValueMatch,
	parseCategoryTag,
	RESERVED_CATEGORY_KEYS,
} from "@repo/utils/story-category";
import { MAX_TAGS_PER_STORY } from "@repo/utils/tag-value";
import { db, type Prisma } from "../../client";

type Tx = Prisma.TransactionClient;

export class StoryCategoryError extends Error {
	constructor(
		readonly code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT",
		message: string,
	) {
		super(message);
		this.name = "StoryCategoryError";
	}
}

const valueSelect = {
	id: true,
	slug: true,
	name: true,
	aliases: true,
	description: true,
	categoryId: true,
	createdAt: true,
} as const;

const categorySelect = {
	id: true,
	key: true,
	name: true,
	isSystem: true,
	instruction: true,
	autoFill: true,
	allowNewValues: true,
	createdAt: true,
	values: { select: valueSelect, orderBy: { name: "asc" as const } },
} as const;

export type StoryCategoryValueRow = Prisma.StoryCategoryValueGetPayload<{
	select: typeof valueSelect;
}>;

export interface StoryCategoryListItem {
	id: string;
	key: string;
	name: string;
	isSystem: boolean;
	instruction: string | null;
	autoFill: boolean;
	allowNewValues: boolean;
	values: (StoryCategoryValueRow & {
		usageCount: number;
		aiUsageCount: number;
	})[];
}

/**
 * Create the built-in Area category if the project has none, and add a catalog
 * value for every `area:<name>` tag already on the project's work items.
 * Idempotent; safe to call on every read.
 */
export async function ensureDefaultStoryCategories(
	projectId: string,
): Promise<void> {
	const area = await db.storyCategory.upsert({
		where: { projectId_key: { projectId, key: AREA_CATEGORY_KEY } },
		create: {
			projectId,
			key: AREA_CATEGORY_KEY,
			name: AREA_CATEGORY_NAME,
			isSystem: true,
		},
		update: {},
		select: { id: true, key: true },
	});
	await importExistingCategoryTags(projectId, area.id, area.key);
}

async function importExistingCategoryTags(
	projectId: string,
	categoryId: string,
	key: string,
): Promise<void> {
	const tags = await db.storyTag.findMany({
		where: {
			value: { startsWith: categoryTagPrefix(key), mode: "insensitive" },
			story: { projectId },
		},
		distinct: ["value"],
		select: { value: true },
	});
	if (tags.length === 0) {
		return;
	}
	const values = await db.storyCategoryValue.findMany({
		where: { categoryId },
		select: valueSelect,
	});
	for (const tag of tags) {
		const parsed = parseCategoryTag(tag.value);
		if (!parsed || parsed.key !== key) {
			continue;
		}
		if (findCategoryValueMatch(values, parsed.text)) {
			continue;
		}
		const slug = categoryValueSlug(key, parsed.text);
		if (!slug) {
			continue;
		}
		const created = await db.storyCategoryValue.upsert({
			where: { categoryId_slug: { categoryId, slug } },
			create: { projectId, categoryId, slug, name: parsed.text },
			update: {},
			select: valueSelect,
		});
		values.push(created);
	}
}

/** The project's categories with their values and how many items use each. */
export async function listStoryCategories(
	projectId: string,
): Promise<StoryCategoryListItem[]> {
	await ensureDefaultStoryCategories(projectId);
	const categories = await db.storyCategory.findMany({
		where: { projectId },
		orderBy: [{ isSystem: "desc" }, { name: "asc" }],
		select: categorySelect,
	});
	const tagRows = await db.storyTag.findMany({
		where: {
			story: { projectId, draftingStage: { not: "CLOSED" } },
			value: { contains: ":" },
		},
		select: { value: true, storyId: true, assignedByAi: true },
	});
	return categories.map((category) => {
		const counts = new Map<string, Set<string>>();
		const aiCounts = new Map<string, Set<string>>();
		for (const row of tagRows) {
			const parsed = parseCategoryTag(row.value);
			if (!parsed || parsed.key !== category.key) {
				continue;
			}
			const match = findCategoryValueMatch(category.values, parsed.text);
			if (!match) {
				continue;
			}
			const stories = counts.get(match.id) ?? new Set<string>();
			stories.add(row.storyId);
			counts.set(match.id, stories);
			if (row.assignedByAi) {
				const byAi = aiCounts.get(match.id) ?? new Set<string>();
				byAi.add(row.storyId);
				aiCounts.set(match.id, byAi);
			}
		}
		return {
			id: category.id,
			key: category.key,
			name: category.name,
			isSystem: category.isSystem,
			instruction: category.instruction,
			autoFill: category.autoFill,
			allowNewValues: category.allowNewValues,
			values: category.values.map((v) => ({
				...v,
				usageCount: counts.get(v.id)?.size ?? 0,
				aiUsageCount: aiCounts.get(v.id)?.size ?? 0,
			})),
		};
	});
}

/**
 * The category values each of these work items carries, by category name:
 * `{ Area: ["Payments"] }`. Items with none are absent from the map. A tag
 * that matches no catalog value shows as written.
 */
export async function storyCategoryValuesByStory(
	projectId: string,
	storyIds: readonly string[],
): Promise<Map<string, Record<string, string[]>>> {
	const result = new Map<string, Record<string, string[]>>();
	if (storyIds.length === 0) {
		return result;
	}
	const [categories, tags] = await Promise.all([
		db.storyCategory.findMany({
			where: { projectId },
			select: { key: true, name: true, values: { select: valueSelect } },
		}),
		db.storyTag.findMany({
			where: {
				storyId: { in: [...storyIds] },
				story: { projectId },
				value: { contains: ":" },
			},
			select: { storyId: true, value: true },
		}),
	]);
	const byKey = new Map(categories.map((c) => [c.key, c]));
	for (const tag of tags) {
		const parsed = parseCategoryTag(tag.value);
		const category = parsed ? byKey.get(parsed.key) : undefined;
		if (!parsed || !category) {
			continue;
		}
		const name =
			findCategoryValueMatch(category.values, parsed.text)?.name ??
			parsed.text;
		const forStory = result.get(tag.storyId) ?? {};
		const names = forStory[category.name] ?? [];
		if (!names.includes(name)) {
			names.push(name);
		}
		forStory[category.name] = names;
		result.set(tag.storyId, forStory);
	}
	return result;
}

async function loadCategory(projectId: string, categoryKey: string) {
	const category = await db.storyCategory.findUnique({
		where: { projectId_key: { projectId, key: categoryKey } },
		select: {
			id: true,
			key: true,
			name: true,
			isSystem: true,
			allowNewValues: true,
		},
	});
	if (!category) {
		throw new StoryCategoryError("NOT_FOUND", "Category not found");
	}
	return category;
}

async function loadValue(projectId: string, valueId: string) {
	const value = await db.storyCategoryValue.findFirst({
		where: { id: valueId, projectId },
		select: {
			...valueSelect,
			category: { select: { id: true, key: true } },
		},
	});
	if (!value) {
		throw new StoryCategoryError("NOT_FOUND", "Category value not found");
	}
	return value;
}

export async function createStoryCategory(params: {
	projectId: string;
	name: string;
	createdById: string;
}) {
	const name = params.name.trim();
	const key = categoryKeyFromName(name);
	if (!name || !CATEGORY_KEY_PATTERN.test(key)) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			"Category name must start with a letter",
		);
	}
	if (RESERVED_CATEGORY_KEYS.includes(key)) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			`"${name}" is reserved; choose another name`,
		);
	}
	const existing = await db.storyCategory.findUnique({
		where: { projectId_key: { projectId: params.projectId, key } },
		select: { id: true },
	});
	if (existing) {
		throw new StoryCategoryError(
			"CONFLICT",
			"A category with this name already exists",
		);
	}
	return db.storyCategory.create({
		data: {
			projectId: params.projectId,
			key,
			name,
			createdById: params.createdById,
		},
		select: { id: true, key: true, name: true, isSystem: true },
	});
}

export async function renameStoryCategory(params: {
	projectId: string;
	categoryKey: string;
	name: string;
}) {
	const category = await loadCategory(params.projectId, params.categoryKey);
	const name = params.name.trim();
	if (!name) {
		throw new StoryCategoryError("BAD_REQUEST", "Name cannot be empty");
	}
	// The key is the tag prefix, so it never changes on rename.
	return db.storyCategory.update({
		where: { id: category.id },
		data: { name },
		select: { id: true, key: true, name: true, isSystem: true },
	});
}

/** Longest instruction or value description the catalog keeps. */
export const MAX_CATEGORY_INSTRUCTION_LENGTH = 4000;
export const MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH = 500;

function cleanText(text: string | null, max: number): string | null {
	const trimmed = text?.trim() ?? "";
	if (trimmed.length > max) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			`Keep it under ${max} characters`,
		);
	}
	return trimmed || null;
}

/**
 * Change how a category is filled: its instruction for the classifier, whether
 * Fabric fills it on work items nobody has set, and whether the classifier may
 * add a value the catalog lacks. Auto-fill needs an instruction.
 */
export async function updateStoryCategorySettings(params: {
	projectId: string;
	categoryKey: string;
	instruction?: string | null;
	autoFill?: boolean;
	allowNewValues?: boolean;
}) {
	const category = await loadCategory(params.projectId, params.categoryKey);
	const current = await db.storyCategory.findUniqueOrThrow({
		where: { id: category.id },
		select: { instruction: true },
	});
	const instruction =
		params.instruction === undefined
			? current.instruction
			: cleanText(params.instruction, MAX_CATEGORY_INSTRUCTION_LENGTH);
	if (params.autoFill && !instruction) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			"Add an instruction before turning on auto-fill",
		);
	}
	return db.storyCategory.update({
		where: { id: category.id },
		data: {
			instruction,
			// Clearing the instruction turns auto-fill off: nothing to fill by.
			autoFill: instruction ? params.autoFill : false,
			allowNewValues: params.allowNewValues,
		},
		select: {
			id: true,
			key: true,
			name: true,
			isSystem: true,
			instruction: true,
			autoFill: true,
			allowNewValues: true,
		},
	});
}

/** Say what belongs to a value; the classifier chooses by it. */
export async function setStoryCategoryValueDescription(params: {
	projectId: string;
	valueId: string;
	description: string | null;
}) {
	const value = await loadValue(params.projectId, params.valueId);
	return db.storyCategoryValue.update({
		where: { id: value.id },
		data: {
			description: cleanText(
				params.description,
				MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH,
			),
		},
		select: valueSelect,
	});
}

/** Delete a custom category, its values and every tag that carries them. */
export async function deleteStoryCategory(params: {
	projectId: string;
	categoryKey: string;
}) {
	const category = await loadCategory(params.projectId, params.categoryKey);
	if (category.isSystem) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			"Built-in categories cannot be deleted",
		);
	}
	const removedTags = await db.$transaction(async (tx) => {
		const { count } = await tx.storyTag.deleteMany({
			where: {
				value: {
					startsWith: categoryTagPrefix(category.key),
					mode: "insensitive",
				},
				story: { projectId: params.projectId },
			},
		});
		await tx.storyCategory.delete({ where: { id: category.id } });
		return count;
	});
	return { removedTags };
}

/** The catalog value a name resolves to, or null. Never creates. */
export async function resolveStoryCategoryValue(params: {
	projectId: string;
	categoryKey: string;
	name: string;
}): Promise<StoryCategoryValueRow | null> {
	const category = await loadCategory(params.projectId, params.categoryKey);
	const values = await db.storyCategoryValue.findMany({
		where: { categoryId: category.id },
		select: valueSelect,
	});
	return findCategoryValueMatch(values, params.name);
}

/**
 * Return the value a name resolves to, creating it only when nothing in the
 * catalog matches. `created` tells the caller which happened.
 */
export async function resolveOrCreateStoryCategoryValue(params: {
	projectId: string;
	categoryKey: string;
	name: string;
	createdById: string | null;
}): Promise<{ value: StoryCategoryValueRow; created: boolean }> {
	const category = await loadCategory(params.projectId, params.categoryKey);
	return resolveOrCreateInCategory(db, {
		projectId: params.projectId,
		category,
		name: params.name,
		createdById: params.createdById,
	});
}

async function resolveOrCreateInCategory(
	client: Tx | typeof db,
	params: {
		projectId: string;
		category: { id: string; key: string };
		name: string;
		createdById: string | null;
	},
): Promise<{ value: StoryCategoryValueRow; created: boolean }> {
	const name = params.name.trim();
	const slug = categoryValueSlug(params.category.key, name);
	if (!slug) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			"Value must contain a letter or digit",
		);
	}
	const values = await client.storyCategoryValue.findMany({
		where: { categoryId: params.category.id },
		select: valueSelect,
	});
	const match = findCategoryValueMatch(values, name);
	if (match) {
		return { value: match, created: false };
	}
	const value = await client.storyCategoryValue.upsert({
		where: { categoryId_slug: { categoryId: params.category.id, slug } },
		create: {
			projectId: params.projectId,
			categoryId: params.category.id,
			slug,
			name,
			createdById: params.createdById,
		},
		update: {},
		select: valueSelect,
	});
	return { value, created: true };
}

/**
 * Rename a value. The slug (and so every tag) stays; the old name and the new
 * one both keep resolving to it.
 */
export async function renameStoryCategoryValue(params: {
	projectId: string;
	valueId: string;
	name: string;
}) {
	const value = await loadValue(params.projectId, params.valueId);
	const name = params.name.trim();
	if (!name) {
		throw new StoryCategoryError("BAD_REQUEST", "Name cannot be empty");
	}
	const clash = await db.storyCategoryValue.findMany({
		where: { categoryId: value.categoryId, NOT: { id: value.id } },
		select: valueSelect,
	});
	const other = findCategoryValueMatch(clash, name);
	if (other) {
		throw new StoryCategoryError(
			"CONFLICT",
			`"${name}" already resolves to "${other.name}"; merge the two instead`,
		);
	}
	const aliases = withAlias(value, value.name);
	return db.storyCategoryValue.update({
		where: { id: value.id },
		data: { name, aliases: withAlias({ ...value, aliases }, name) },
		select: valueSelect,
	});
}

function withAlias(
	value: { slug: string; aliases: readonly string[] },
	text: string,
): string[] {
	const key = categoryMatchKey(text);
	if (!key || categoryValueMatchKeys(value).has(key)) {
		return [...value.aliases];
	}
	return [...value.aliases, text.trim()];
}

/** Add a spelling that should resolve to this value. */
export async function addStoryCategoryValueAlias(params: {
	projectId: string;
	valueId: string;
	alias: string;
}) {
	const value = await loadValue(params.projectId, params.valueId);
	const others = await db.storyCategoryValue.findMany({
		where: { categoryId: value.categoryId, NOT: { id: value.id } },
		select: valueSelect,
	});
	const other = findCategoryValueMatch(others, params.alias);
	if (other) {
		throw new StoryCategoryError(
			"CONFLICT",
			`"${params.alias}" already resolves to "${other.name}"`,
		);
	}
	return db.storyCategoryValue.update({
		where: { id: value.id },
		data: { aliases: withAlias(value, params.alias) },
		select: valueSelect,
	});
}

/** Tag rows in the project that carry `value` in any spelling. */
async function tagsOfValue(
	client: Tx | typeof db,
	projectId: string,
	categoryKey: string,
	value: { slug: string; aliases: readonly string[] },
) {
	const keys = categoryValueMatchKeys(value);
	const rows = await client.storyTag.findMany({
		where: {
			value: {
				startsWith: categoryTagPrefix(categoryKey),
				mode: "insensitive",
			},
			story: { projectId },
		},
		select: { id: true, storyId: true, value: true },
	});
	return rows.filter((row) => {
		const parsed = parseCategoryTag(row.value);
		return (
			parsed?.key === categoryKey &&
			keys.has(categoryMatchKey(parsed.text))
		);
	});
}

/**
 * Fold `sourceId` into `targetId`: items that had the source get the target,
 * the source's spellings become the target's aliases, and the source row goes.
 */
export async function mergeStoryCategoryValues(params: {
	projectId: string;
	sourceId: string;
	targetId: string;
	actorId: string;
}) {
	if (params.sourceId === params.targetId) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			"Pick two different values",
		);
	}
	const source = await loadValue(params.projectId, params.sourceId);
	const target = await loadValue(params.projectId, params.targetId);
	if (source.categoryId !== target.categoryId) {
		throw new StoryCategoryError(
			"BAD_REQUEST",
			"Only values of the same category can be merged",
		);
	}
	const key = source.category.key;
	const movedItems = await db.$transaction(async (tx) => {
		const sourceTags = await tagsOfValue(tx, params.projectId, key, source);
		const targetTag = categoryTagValue(key, target.slug);
		const stories = new Set(sourceTags.map((t) => t.storyId));
		await tx.storyTag.deleteMany({
			where: { id: { in: sourceTags.map((t) => t.id) } },
		});
		for (const storyId of stories) {
			await tx.storyTag.upsert({
				where: { storyId_value: { storyId, value: targetTag } },
				create: {
					storyId,
					value: targetTag,
					createdById: params.actorId,
				},
				update: {},
			});
		}
		let aliases = withAlias(target, source.slug);
		aliases = withAlias({ ...target, aliases }, source.name);
		for (const alias of source.aliases) {
			aliases = withAlias({ ...target, aliases }, alias);
		}
		await tx.storyCategoryValue.update({
			where: { id: target.id },
			data: { aliases },
		});
		await tx.storyCategoryValue.delete({ where: { id: source.id } });
		return stories.size;
	});
	return { movedItems };
}

/** Delete a value and remove it from every work item. */
export async function deleteStoryCategoryValue(params: {
	projectId: string;
	valueId: string;
}) {
	const value = await loadValue(params.projectId, params.valueId);
	const removedFrom = await db.$transaction(async (tx) => {
		const tags = await tagsOfValue(
			tx,
			params.projectId,
			value.category.key,
			value,
		);
		await tx.storyTag.deleteMany({
			where: { id: { in: tags.map((t) => t.id) } },
		});
		await tx.storyCategoryValue.delete({ where: { id: value.id } });
		return new Set(tags.map((t) => t.storyId)).size;
	});
	return { removedFrom };
}

/**
 * Replace a work item's values for one category. `values` are names or
 * existing value ids; names resolve against the catalog and are created only
 * when `allowCreate` is true and nothing matches.
 */
export async function setStoryCategoryValues(params: {
	projectId: string;
	storyId: string;
	categoryKey: string;
	values: { id?: string; name?: string }[];
	allowCreate: boolean;
	actorId: string;
	actorName: string | null;
	/**
	 * Who chose the values. `ai` values are marked as the classifier's, and
	 * the write is skipped when a person already set this category on the
	 * item. A person saving values makes every kept value theirs.
	 */
	source?: "person" | "ai";
}): Promise<{
	categoryKey: string;
	values: StoryCategoryValueRow[];
	skipped: boolean;
}> {
	const source = params.source ?? "person";
	const category = await loadCategory(params.projectId, params.categoryKey);
	return db.$transaction(async (tx) => {
		const story = await tx.userStory.findFirst({
			where: { id: params.storyId, projectId: params.projectId },
			select: { id: true },
		});
		if (!story) {
			throw new StoryCategoryError("NOT_FOUND", "Work item not found");
		}
		// Serialize concurrent edits of one item so the tag cap holds.
		await tx.$queryRaw`SELECT id FROM user_story WHERE id = ${params.storyId} FOR UPDATE`;

		const resolved: StoryCategoryValueRow[] = [];
		for (const input of params.values) {
			let value: StoryCategoryValueRow | null = null;
			if (input.id) {
				value = await tx.storyCategoryValue.findFirst({
					where: { id: input.id, categoryId: category.id },
					select: valueSelect,
				});
				if (!value) {
					throw new StoryCategoryError(
						"NOT_FOUND",
						"Category value not found",
					);
				}
			} else if (input.name) {
				if (params.allowCreate) {
					value = (
						await resolveOrCreateInCategory(tx, {
							projectId: params.projectId,
							category,
							name: input.name,
							createdById: params.actorId,
						})
					).value;
				} else {
					const values = await tx.storyCategoryValue.findMany({
						where: { categoryId: category.id },
						select: valueSelect,
					});
					value = findCategoryValueMatch(values, input.name);
					if (!value) {
						throw new StoryCategoryError(
							"NOT_FOUND",
							`No ${category.name} value matches "${input.name}"`,
						);
					}
				}
			}
			if (value && !resolved.some((v) => v.id === value.id)) {
				resolved.push(value);
			}
		}

		const prefix = categoryTagPrefix(category.key);
		const current = await tx.storyTag.findMany({
			where: { storyId: params.storyId },
			select: { id: true, value: true, assignedByAi: true },
		});
		if (
			source === "ai" &&
			current.some(
				(t) =>
					t.value.toLowerCase().startsWith(prefix) && !t.assignedByAi,
			)
		) {
			return { categoryKey: category.key, values: [], skipped: true };
		}
		const wanted = new Set(
			resolved.map((v) => categoryTagValue(category.key, v.slug)),
		);
		const stale = current.filter(
			(t) =>
				t.value.toLowerCase().startsWith(prefix) &&
				!wanted.has(t.value),
		);
		const have = new Set(current.map((t) => t.value));
		const toAdd = [...wanted].filter((v) => !have.has(v));
		if (current.length - stale.length + toAdd.length > MAX_TAGS_PER_STORY) {
			throw new StoryCategoryError(
				"BAD_REQUEST",
				`A work item can have at most ${MAX_TAGS_PER_STORY} tags`,
			);
		}
		if (stale.length > 0) {
			await tx.storyTag.deleteMany({
				where: { id: { in: stale.map((t) => t.id) } },
			});
		}
		for (const value of toAdd) {
			await tx.storyTag.create({
				data: {
					storyId: params.storyId,
					value,
					createdById: params.actorId,
					assignedByAi: source === "ai",
				},
			});
		}
		if (source === "person") {
			// A person who keeps the classifier's value has confirmed it.
			const confirmed = current.filter(
				(t) => t.assignedByAi && wanted.has(t.value),
			);
			if (confirmed.length > 0) {
				await tx.storyTag.updateMany({
					where: { id: { in: confirmed.map((t) => t.id) } },
					data: { assignedByAi: false },
				});
			}
		}
		// The classifier's values are Fabric-internal grouping, not an edit
		// of the work item, so they leave its edit provenance alone.
		if (source === "person" && (stale.length > 0 || toAdd.length > 0)) {
			await tx.userStory.update({
				where: { id: params.storyId, projectId: params.projectId },
				data: {
					lastEditedAt: new Date(),
					lastEditedByName: params.actorName,
					lastEditedSource: "MANUAL",
				},
			});
		}
		return { categoryKey: category.key, values: resolved, skipped: false };
	});
}
