/**
 * Work item categories ("Area" and any a project adds): the catalog and the
 * values a work item carries. Catalog edits need project-settings rights;
 * putting values on a work item needs story-update rights and may add a new
 * value, which always goes through name resolution first.
 */
import { ORPCError } from "@orpc/client";
import {
	addStoryCategoryValueAlias,
	createStoryCategory,
	db,
	deleteStoryCategory,
	deleteStoryCategoryValue,
	listStoryCategories,
	MAX_CATEGORY_INSTRUCTION_LENGTH,
	MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH,
	mergeStoryCategoryValues,
	renameStoryCategory,
	renameStoryCategoryValue,
	resolveOrCreateStoryCategoryValue,
	resolveStoryCategoryValue,
	StoryCategoryError,
	setStoryCategoryValueDescription,
	setStoryCategoryValues,
	updateStoryCategorySettings,
} from "@repo/database";
import {
	MAX_CATEGORY_NAME_LENGTH,
	MAX_CATEGORY_VALUE_NAME_LENGTH,
} from "@repo/utils/story-category";
import { z } from "zod";
import {
	Permissions,
	requireProjectPermission,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { resolveProjectOrganizationId } from "../../lib/project-organization";

/** No AI model is set up (matched by name: `@repo/ai` loads lazily here). */
function isAiNotConfigured(err: unknown): err is Error {
	return err instanceof Error && err.name === "AIProviderNotConfiguredError";
}

/** The classifier loads `@repo/ai`; import it only when a request needs it. */
const classifier = () => import("@repo/temporal/story-category-classifier");

const projectInput = {
	projectId: z.string(),
	organizationId: z.string().nullable().optional(),
};
const categoryKey = z.string().min(1).max(20);
const categoryName = z.string().trim().min(1).max(MAX_CATEGORY_NAME_LENGTH);
const valueName = z.string().trim().min(1).max(MAX_CATEGORY_VALUE_NAME_LENGTH);

/** Map catalog and AI-setup errors to the transport's error codes. */
async function run<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (err) {
		if (err instanceof StoryCategoryError) {
			throw new ORPCError(err.code, { message: err.message });
		}
		if (isAiNotConfigured(err)) {
			throw new ORPCError("PRECONDITION_FAILED", {
				message: err.message,
			});
		}
		throw err;
	}
}

export const listStoryCategoriesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "GET",
		path: "/projects/{projectId}/categories",
		tags: ["Projects", "Stories", "Categories"],
		summary: "List the project's work item categories and their values",
	})
	.input(z.object(projectInput))
	.handler(async ({ input }) => ({
		categories: await listStoryCategories(input.projectId),
	}));

export const createStoryCategoryProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "POST",
		path: "/projects/{projectId}/categories",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Add a work item category",
	})
	.input(z.object({ ...projectInput, name: categoryName }))
	.handler(async ({ input, context }) =>
		run(async () => ({
			category: await createStoryCategory({
				projectId: input.projectId,
				name: input.name,
				createdById: context.user.id,
			}),
		})),
	);

export const renameStoryCategoryProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/categories/{categoryKey}",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Rename a work item category",
	})
	.input(z.object({ ...projectInput, categoryKey, name: categoryName }))
	.handler(async ({ input }) =>
		run(async () => ({
			category: await renameStoryCategory({
				projectId: input.projectId,
				categoryKey: input.categoryKey,
				name: input.name,
			}),
		})),
	);

export const deleteStoryCategoryProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "DELETE",
		path: "/projects/{projectId}/categories/{categoryKey}",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Delete a custom category and remove it from work items",
	})
	.input(z.object({ ...projectInput, categoryKey }))
	.handler(async ({ input }) =>
		run(() =>
			deleteStoryCategory({
				projectId: input.projectId,
				categoryKey: input.categoryKey,
			}),
		),
	);

export const resolveStoryCategoryValueProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_READ))
	.route({
		method: "POST",
		path: "/projects/{projectId}/categories/{categoryKey}/resolve",
		tags: ["Projects", "Stories", "Categories"],
		summary:
			"Find the catalog value a name refers to, without creating one",
	})
	.input(z.object({ ...projectInput, categoryKey, name: valueName }))
	.handler(async ({ input }) =>
		run(async () => ({
			value: await resolveStoryCategoryValue({
				projectId: input.projectId,
				categoryKey: input.categoryKey,
				name: input.name,
			}),
		})),
	);

export const addStoryCategoryValueProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/categories/{categoryKey}/values",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Add a category value, or return the existing one it matches",
	})
	.input(z.object({ ...projectInput, categoryKey, name: valueName }))
	.handler(async ({ input, context }) =>
		run(() =>
			resolveOrCreateStoryCategoryValue({
				projectId: input.projectId,
				categoryKey: input.categoryKey,
				name: input.name,
				createdById: context.user.id,
			}),
		),
	);

export const renameStoryCategoryValueProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/category-values/{valueId}",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Rename a category value; the old name keeps resolving to it",
	})
	.input(z.object({ ...projectInput, valueId: z.string(), name: valueName }))
	.handler(async ({ input }) =>
		run(async () => ({
			value: await renameStoryCategoryValue({
				projectId: input.projectId,
				valueId: input.valueId,
				name: input.name,
			}),
		})),
	);

export const addStoryCategoryValueAliasProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "POST",
		path: "/projects/{projectId}/category-values/{valueId}/aliases",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Add another spelling that resolves to a category value",
	})
	.input(z.object({ ...projectInput, valueId: z.string(), alias: valueName }))
	.handler(async ({ input }) =>
		run(async () => ({
			value: await addStoryCategoryValueAlias({
				projectId: input.projectId,
				valueId: input.valueId,
				alias: input.alias,
			}),
		})),
	);

export const mergeStoryCategoryValuesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "POST",
		path: "/projects/{projectId}/category-values/{valueId}/merge",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Merge a category value into another one",
	})
	.input(
		z.object({
			...projectInput,
			valueId: z.string(),
			targetId: z.string(),
		}),
	)
	.handler(async ({ input, context }) =>
		run(() =>
			mergeStoryCategoryValues({
				projectId: input.projectId,
				sourceId: input.valueId,
				targetId: input.targetId,
				actorId: context.user.id,
			}),
		),
	);

export const deleteStoryCategoryValueProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "DELETE",
		path: "/projects/{projectId}/category-values/{valueId}",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Delete a category value and remove it from work items",
	})
	.input(z.object({ ...projectInput, valueId: z.string() }))
	.handler(async ({ input }) =>
		run(() =>
			deleteStoryCategoryValue({
				projectId: input.projectId,
				valueId: input.valueId,
			}),
		),
	);

export const setStoryCategoryValuesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "PUT",
		path: "/projects/{projectId}/stories/{storyId}/categories/{categoryKey}",
		tags: ["Projects", "Stories", "Categories"],
		summary: "Set a work item's values for one category",
	})
	.input(
		z.object({
			...projectInput,
			storyId: z.string(),
			categoryKey,
			values: z
				.array(
					z.union([
						z.object({ id: z.string() }),
						z.object({ name: valueName }),
					]),
				)
				.max(20),
			/** Add a name that matches nothing as a new value (default true). */
			allowCreate: z.boolean().optional(),
		}),
	)
	.handler(async ({ input, context }) =>
		run(() =>
			setStoryCategoryValues({
				projectId: input.projectId,
				storyId: input.storyId,
				categoryKey: input.categoryKey,
				values: input.values,
				allowCreate: input.allowCreate ?? true,
				actorId: context.user.id,
				actorName: context.user.name ?? null,
			}),
		),
	);

export const updateStoryCategorySettingsProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "PATCH",
		path: "/projects/{projectId}/categories/{categoryKey}/settings",
		tags: ["Projects", "Stories", "Categories"],
		summary:
			"Set how a category is filled: its instruction and auto-fill switches",
	})
	.input(
		z.object({
			...projectInput,
			categoryKey,
			instruction: z
				.string()
				.max(MAX_CATEGORY_INSTRUCTION_LENGTH)
				.nullable()
				.optional(),
			autoFill: z.boolean().optional(),
			allowNewValues: z.boolean().optional(),
		}),
	)
	.handler(async ({ input }) =>
		run(async () => ({
			category: await updateStoryCategorySettings({
				projectId: input.projectId,
				categoryKey: input.categoryKey,
				instruction: input.instruction,
				autoFill: input.autoFill,
				allowNewValues: input.allowNewValues,
			}),
		})),
	);

export const setStoryCategoryValueDescriptionProcedure =
	tenantProtectedProcedure
		.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
		.route({
			method: "PUT",
			path: "/projects/{projectId}/category-values/{valueId}/description",
			tags: ["Projects", "Stories", "Categories"],
			summary: "Say what belongs to a category value",
		})
		.input(
			z.object({
				...projectInput,
				valueId: z.string(),
				description: z
					.string()
					.max(MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH)
					.nullable(),
			}),
		)
		.handler(async ({ input }) =>
			run(async () => ({
				value: await setStoryCategoryValueDescription({
					projectId: input.projectId,
					valueId: input.valueId,
					description: input.description,
				}),
			})),
		);

export const suggestStoryCategoryInstructionProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.PROJECT_SETTINGS_EDIT))
	.route({
		method: "POST",
		path: "/projects/{projectId}/categories/{categoryKey}/instruction/suggest",
		tags: ["Projects", "Stories", "Categories"],
		summary:
			"Suggest a category instruction and value descriptions from a goal",
	})
	.input(
		z.object({
			...projectInput,
			categoryKey,
			goal: z.string().trim().min(3).max(2000),
		}),
	)
	.handler(async ({ input, context }) =>
		run(async () => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			return (await classifier()).suggestCategoryInstruction({
				projectId: input.projectId,
				organizationId,
				userId: context.user.id,
				categoryKey: input.categoryKey,
				goal: input.goal,
			});
		}),
	);

export const fillStoryCategoriesProcedure = tenantProtectedProcedure
	.use(requireProjectPermission(Permissions.STORY_UPDATE))
	.route({
		method: "POST",
		path: "/projects/{projectId}/stories/{storyId}/categories/fill",
		tags: ["Projects", "Stories", "Categories"],
		summary:
			"Fill a work item's categories with AI, by each category's instruction",
	})
	.input(
		z.object({
			...projectInput,
			storyId: z.string(),
			/** Only these categories; default every category with an instruction. */
			categoryKeys: z.array(categoryKey).max(20).optional(),
		}),
	)
	.handler(async ({ input, context }) =>
		run(async () => {
			const organizationId = await resolveProjectOrganizationId(
				input.organizationId,
				input.projectId,
			);
			const story = await db.userStory.findFirst({
				where: { id: input.storyId, projectId: input.projectId },
				select: { id: true },
			});
			if (!story) {
				throw new ORPCError("NOT_FOUND", {
					message: "Work item not found",
				});
			}
			const results = await (await classifier()).fillStoryCategories({
				projectId: input.projectId,
				organizationId,
				userId: context.user.id,
				storyIds: [input.storyId],
				categoryKeys: input.categoryKeys,
				withProjectContext: true,
			});
			return { results };
		}),
	);
