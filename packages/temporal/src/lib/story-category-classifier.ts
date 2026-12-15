/**
 * Work item category classifier: one place that chooses category values
 * ("Area" and any category a project adds) for work items, by each
 * category's instruction and its values' descriptions.
 *
 * Every caller goes through it: the "Fill with AI" action on a work item, the
 * v1 API, CLI and MCP, and the PM pull, which fills categories that have
 * auto-fill on. The classifier picks only catalog values unless the category
 * allows new ones, and never replaces a value a person set: the write is
 * skipped for that item and category (see `setStoryCategoryValues`).
 *
 * The instruction generator writes a first instruction and value
 * descriptions from a goal in the user's own words, the project's context and
 * sample work items. It only suggests; the caller saves what the user keeps.
 */

import { generateText, getAIModelWithMetadata, Output } from "@repo/ai";
import { requireStructuredOutput } from "@repo/ai/lib/structured-output";
import {
	db,
	listStoryCategories,
	markPlannedOverviewFieldsForPrompt,
	type StoryCategoryListItem,
	setStoryCategoryValues,
} from "@repo/database";
import { logger } from "@repo/logs";
import { retrieveRankedPassages } from "@repo/rag";
import {
	categoryTagPrefix,
	findCategoryValueMatch,
} from "@repo/utils/story-category";
import { z } from "zod";

/** Work items one model call classifies. */
const BATCH_SIZE = 15;
/** Values the classifier may give one item in one category. */
const MAX_VALUES_PER_CATEGORY = 3;
/** Characters of a work item's text the classifier reads. */
const MAX_STORY_TEXT = 1_500;
/** Characters of retrieved project context per work item. */
const MAX_CONTEXT_TEXT = 4_000;

export interface CategoryFillTenant {
	projectId: string;
	organizationId: string | null;
	userId: string;
}

interface StoryText {
	id: string;
	title: string;
	text: string;
	context?: string;
}

const ClassificationSchema = z.object({
	items: z.array(
		z.object({
			n: z.number().int().describe("The work item's number in the list."),
			categories: z.array(
				z.object({
					key: z.string().describe("The category key."),
					values: z
						.array(z.string())
						.describe(
							"Chosen value names; empty when none clearly fits.",
						),
				}),
			),
		}),
	),
});

function clip(text: string | null | undefined, max: number): string {
	const value = (text ?? "").trim();
	return value.length > max ? `${value.slice(0, max)}…` : value;
}

function describeCategory(category: StoryCategoryListItem): string {
	const values = category.values.length
		? category.values
				.map(
					(v) =>
						`  - ${v.name}${v.description ? `: ${v.description}` : ""}`,
				)
				.join("\n")
		: "  (no values yet)";
	return [
		`Category "${category.name}" (key: ${category.key})`,
		`Instruction: ${category.instruction ?? "(none)"}`,
		category.allowNewValues
			? "You may name a new value when none of the values below fits."
			: "Choose only from the values below.",
		"Values:",
		values,
	].join("\n");
}

function buildClassificationPrompt(
	project: string,
	categories: StoryCategoryListItem[],
	stories: StoryText[],
): string {
	const items = stories
		.map((s, i) =>
			[
				`${i + 1}. ${s.title}`,
				s.text ? `   ${s.text.replaceAll("\n", "\n   ")}` : "",
				s.context
					? `   Related project context:\n   ${s.context.replaceAll("\n", "\n   ")}`
					: "",
			]
				.filter(Boolean)
				.join("\n"),
		)
		.join("\n\n");
	return `You assign category values to the work items of a software project.

${project}

Follow each category's instruction. Choose at most ${MAX_VALUES_PER_CATEGORY} values per category, and leave a category empty when nothing clearly fits: an empty answer is better than a guess. Use the value names exactly as listed.

CATEGORIES:
${categories.map(describeCategory).join("\n\n")}

WORK ITEMS:
${items}

Return one entry per work item, by its number, with every category above.`;
}

async function projectSummary(projectId: string): Promise<string> {
	const row = await db.project.findUnique({
		where: { id: projectId },
		select: {
			name: true,
			description: true,
			techStack: true,
			organizationId: true,
		},
	});
	if (!row) {
		return "";
	}
	// Accepted To Be tech reaches the model marked as planned (Fizzy #2188),
	// scoped by the organization that owns the project row.
	const project = await markPlannedOverviewFieldsForPrompt(row, {
		projectId,
		organizationId: row.organizationId,
	});
	return [
		`Project: ${project.name}`,
		project.description ? clip(project.description, 1_500) : "",
		project.techStack?.length
			? `Tech stack: ${project.techStack.join(", ")}`
			: "",
	]
		.filter(Boolean)
		.join("\n");
}

/** Keep only names the category accepts, as their catalog spelling. */
function acceptedValues(
	category: StoryCategoryListItem,
	names: readonly string[],
): string[] {
	const out: string[] = [];
	for (const raw of names) {
		const name = raw.trim();
		if (!name) {
			continue;
		}
		const match = findCategoryValueMatch(category.values, name);
		const chosen = match
			? match.name
			: category.allowNewValues
				? name
				: null;
		if (
			chosen &&
			!out.some((v) => v.toLowerCase() === chosen.toLowerCase())
		) {
			out.push(chosen);
		}
		if (out.length >= MAX_VALUES_PER_CATEGORY) {
			break;
		}
	}
	return out;
}

async function classifyBatch(
	tenant: CategoryFillTenant,
	project: string,
	categories: StoryCategoryListItem[],
	stories: StoryText[],
): Promise<Map<string, Map<string, string[]>>> {
	const { model, trackUsage } = await getAIModelWithMetadata(
		{ taskType: "SIMPLE" },
		{
			userId: tenant.userId,
			organizationId: tenant.organizationId ?? undefined,
			projectId: tenant.projectId,
			featureKey: "story-classification",
		},
	);
	const { output } = await requireStructuredOutput(
		generateText({
			model,
			output: Output.object({ schema: ClassificationSchema }),
			prompt: buildClassificationPrompt(project, categories, stories),
		}),
	);
	trackUsage();
	const result = new Map<string, Map<string, string[]>>();
	for (const item of output.items) {
		const story = stories[item.n - 1];
		if (!story) {
			continue;
		}
		const byCategory = new Map<string, string[]>();
		for (const answer of item.categories) {
			const category = categories.find((c) => c.key === answer.key);
			if (category) {
				byCategory.set(
					category.key,
					acceptedValues(category, answer.values),
				);
			}
		}
		result.set(story.id, byCategory);
	}
	return result;
}

export interface CategoryFillResult {
	storyId: string;
	categoryKey: string;
	values: string[];
	/** A person set this category on the item, so it was left alone. */
	skipped: boolean;
}

export interface FillStoryCategoriesParams extends CategoryFillTenant {
	storyIds: string[];
	/** Only these categories; default every category with an instruction. */
	categoryKeys?: string[];
	/** Only categories with auto-fill on (the unattended callers). */
	autoFillOnly?: boolean;
	/**
	 * Read related project context (documents, synced repositories, memory)
	 * for each item. Costs one retrieval per item, so the PM pull leaves it off.
	 */
	withProjectContext?: boolean;
}

/**
 * Choose and save category values for work items. Returns one entry per item
 * and category it looked at. Throws when no AI model is available; callers
 * that run unattended catch and log.
 */
export async function fillStoryCategories(
	params: FillStoryCategoriesParams,
): Promise<CategoryFillResult[]> {
	const all = await listStoryCategories(params.projectId);
	const categories = all.filter(
		(c) =>
			c.instruction &&
			(!params.autoFillOnly || c.autoFill) &&
			(!params.categoryKeys || params.categoryKeys.includes(c.key)),
	);
	if (categories.length === 0 || params.storyIds.length === 0) {
		return [];
	}
	const rows = await db.userStory.findMany({
		where: { id: { in: params.storyIds }, projectId: params.projectId },
		select: {
			id: true,
			title: true,
			description: true,
			acceptanceCriteria: true,
			tags: { select: { value: true, assignedByAi: true } },
		},
	});
	// An item whose every category was set by a person needs no model call.
	const personSet = (
		row: (typeof rows)[number],
		category: StoryCategoryListItem,
	) =>
		row.tags.some(
			(t) =>
				!t.assignedByAi &&
				t.value
					.toLowerCase()
					.startsWith(categoryTagPrefix(category.key)),
		);
	const results: CategoryFillResult[] = [];
	const pending = rows.filter((row) => {
		const open = categories.filter((c) => !personSet(row, c));
		for (const c of categories) {
			if (personSet(row, c)) {
				results.push({
					storyId: row.id,
					categoryKey: c.key,
					values: [],
					skipped: true,
				});
			}
		}
		return open.length > 0;
	});
	if (pending.length === 0) {
		return results;
	}
	const project = await projectSummary(params.projectId);
	const stories: StoryText[] = await Promise.all(
		pending.map(async (row) => {
			const text = clip(
				[row.description, row.acceptanceCriteria]
					.filter(Boolean)
					.join("\n"),
				MAX_STORY_TEXT,
			);
			let context: string | undefined;
			if (params.withProjectContext) {
				try {
					context =
						clip(
							await retrieveRankedPassages({
								projectId: params.projectId,
								query: `${row.title} ${text}`.trim(),
								userId: params.userId,
								organizationId:
									params.organizationId ?? undefined,
							}),
							MAX_CONTEXT_TEXT,
						) || undefined;
				} catch (error) {
					logger.warn(
						"[story-category-classifier] project context unavailable",
						{
							projectId: params.projectId,
							error:
								error instanceof Error
									? error.message
									: String(error),
						},
					);
				}
			}
			return { id: row.id, title: row.title, text, context };
		}),
	);

	const actor = await db.user.findUnique({
		where: { id: params.userId },
		select: { name: true },
	});
	for (let i = 0; i < stories.length; i += BATCH_SIZE) {
		const batch = stories.slice(i, i + BATCH_SIZE);
		const chosen = await classifyBatch(params, project, categories, batch);
		for (const story of batch) {
			const row = pending.find((r) => r.id === story.id);
			for (const category of categories) {
				if (row && personSet(row, category)) {
					continue;
				}
				const values = chosen.get(story.id)?.get(category.key) ?? [];
				const saved = await setStoryCategoryValues({
					projectId: params.projectId,
					storyId: story.id,
					categoryKey: category.key,
					values: values.map((name) => ({ name })),
					allowCreate: category.allowNewValues,
					actorId: params.userId,
					actorName: actor?.name ?? null,
					source: "ai",
				});
				results.push({
					storyId: story.id,
					categoryKey: category.key,
					values: saved.values.map((v) => v.name),
					skipped: saved.skipped,
				});
			}
		}
	}
	logger.info("[story-category-classifier] filled categories", {
		projectId: params.projectId,
		stories: stories.length,
		categories: categories.map((c) => c.key),
		assigned: results.filter((r) => r.values.length > 0).length,
	});
	return results;
}

const InstructionSchema = z.object({
	instruction: z
		.string()
		.describe(
			"How to choose this category's values for a work item: what each value covers, how many to pick, when to leave it empty. At most 1200 characters.",
		),
	values: z
		.array(
			z.object({
				name: z.string().describe("Value name, short (1-3 words)."),
				description: z
					.string()
					.describe("What belongs to this value, one sentence."),
			}),
		)
		.describe(
			"The existing values with a description each, plus any value the project clearly needs that is missing.",
		),
});

export interface CategoryInstructionSuggestion {
	instruction: string;
	values: { name: string; description: string; isNew: boolean }[];
}

/**
 * Suggest an instruction and value descriptions for a category from the goal
 * the user describes, the project's context and up to 30 recent work items.
 * Saves nothing.
 */
export async function suggestCategoryInstruction(
	params: CategoryFillTenant & { categoryKey: string; goal: string },
): Promise<CategoryInstructionSuggestion> {
	const categories = await listStoryCategories(params.projectId);
	const category = categories.find((c) => c.key === params.categoryKey);
	if (!category) {
		throw new Error("Category not found");
	}
	const [project, samples, context] = await Promise.all([
		projectSummary(params.projectId),
		db.userStory.findMany({
			where: {
				projectId: params.projectId,
				draftingStage: { not: "CLOSED" },
			},
			orderBy: { updatedAt: "desc" },
			take: 30,
			select: { title: true },
		}),
		retrieveRankedPassages({
			projectId: params.projectId,
			query: `${category.name}: ${params.goal}`,
			userId: params.userId,
			organizationId: params.organizationId ?? undefined,
		}).catch(() => ""),
	]);
	const { model, trackUsage } = await getAIModelWithMetadata(
		{ taskType: "SIMPLE" },
		{
			userId: params.userId,
			organizationId: params.organizationId ?? undefined,
			projectId: params.projectId,
			featureKey: "story-classification",
		},
	);
	const prompt = `You write the instruction an AI classifier follows to assign the "${category.name}" category to a software project's work items.

${project}

What the team wants this category to achieve:
${clip(params.goal, 2_000)}

${category.instruction ? `Current instruction:\n${category.instruction}\n` : ""}Current values:
${category.values.map((v) => `- ${v.name}${v.description ? `: ${v.description}` : ""}`).join("\n") || "(none)"}

Recent work items:
${samples.map((s) => `- ${s.title}`).join("\n") || "(none)"}
${context ? `\nProject context (documents, code, memory):\n${clip(context, 6_000)}\n` : ""}
Write a short, concrete instruction in plain words. Describe every current value; add a missing value only when the work items or the context clearly need it, and keep the list small.`;
	const { output } = await requireStructuredOutput(
		generateText({
			model,
			output: Output.object({ schema: InstructionSchema }),
			prompt,
		}),
	);
	trackUsage();
	const seen = new Set<string>();
	const values: CategoryInstructionSuggestion["values"] = [];
	for (const v of output.values) {
		const name = v.name.trim();
		const match = findCategoryValueMatch(category.values, name);
		const finalName = match?.name ?? name;
		if (!finalName || seen.has(finalName.toLowerCase())) {
			continue;
		}
		seen.add(finalName.toLowerCase());
		values.push({
			name: finalName,
			description: clip(v.description, 500),
			isNew: !match,
		});
	}
	return { instruction: clip(output.instruction, 4_000), values };
}
