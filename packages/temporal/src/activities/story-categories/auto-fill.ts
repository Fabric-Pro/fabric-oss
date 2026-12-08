/**
 * Fill work item categories that have auto-fill on, for items a PM pull just
 * created or updated. Best-effort: a missing AI model or a model failure is
 * logged and reported, never thrown, so a pull never fails because of it.
 * Re-running is safe: the classifier replaces only its own values and never a
 * person's.
 */
import { logger } from "@repo/logs";
import { fillStoryCategories } from "../../lib/story-category-classifier";
import { ACCESS_REVOKED_MESSAGE, mayChangeProjectStories } from "./access";

export interface AutoFillStoryCategoriesInput {
	projectId: string;
	organizationId: string | null;
	userId: string;
	storyIds: string[];
}

export async function autoFillStoryCategories(
	input: AutoFillStoryCategoriesInput,
): Promise<{ assigned: number; error?: string }> {
	// The pull's own person must still be allowed to change these items: the
	// values are saved in their name.
	if (!(await mayChangeProjectStories(input))) {
		logger.warn("[auto-fill-story-categories] skipped: access revoked", {
			projectId: input.projectId,
		});
		return { assigned: 0, error: ACCESS_REVOKED_MESSAGE };
	}
	try {
		const results = await fillStoryCategories({
			projectId: input.projectId,
			organizationId: input.organizationId,
			userId: input.userId,
			storyIds: input.storyIds,
			autoFillOnly: true,
		});
		return {
			assigned: results.filter((r) => r.values.length > 0).length,
		};
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		logger.warn("[auto-fill-story-categories] skipped", {
			projectId: input.projectId,
			error: message,
		});
		return { assigned: 0, error: message };
	}
}
