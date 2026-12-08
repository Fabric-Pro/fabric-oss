/**
 * Refill a project's work item categories with AI over its existing items,
 * after the categories, their values or their instructions changed.
 *
 * The workflow lists the items once, then fills them a chunk at a time so a
 * large backlog reports progress and a retry repeats one chunk, not all. Each
 * chunk goes through the same classifier the PM pull and the per-item "Fill
 * with AI" use: it replaces its own earlier values and never a person's.
 * Re-running a chunk is therefore safe.
 */
import { db } from "@repo/database";
import { logger } from "@repo/logs";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { fillStoryCategories } from "../../lib/story-category-classifier";
import {
	jobComplete,
	jobFail,
	jobIncrement,
	jobSetCounts,
} from "../lib/job-progress";
import { ACCESS_REVOKED_MESSAGE, mayChangeProjectStories } from "./access";

/** Stages whose items are finished or turned down: left out unless asked. */
const CLOSED_STAGES = ["CLOSED", "DECLINED"] as const;

export interface StoryCategoryRefillTenant {
	projectId: string;
	organizationId: string | null;
	userId: string;
}

export interface ListStoriesForCategoryRefillInput
	extends StoryCategoryRefillTenant {
	includeClosed?: boolean;
}

/**
 * Stop the run, without retries, when the person it runs for may no longer
 * change the project's work items.
 */
async function assertMayRefill(input: StoryCategoryRefillTenant) {
	if (!(await mayChangeProjectStories(input))) {
		throw ApplicationFailure.nonRetryable(
			ACCESS_REVOKED_MESSAGE,
			"AccessRevoked",
		);
	}
}

/** The project's work items to refill, oldest first, and the job's total. */
export async function listStoriesForCategoryRefill(
	input: ListStoriesForCategoryRefillInput,
): Promise<string[]> {
	await assertMayRefill(input);
	const rows = await db.userStory.findMany({
		where: {
			projectId: input.projectId,
			...(input.includeClosed
				? {}
				: { draftingStage: { notIn: [...CLOSED_STAGES] } }),
		},
		select: { id: true },
		orderBy: { createdAt: "asc" },
	});
	await jobSetCounts(
		{ itemsTotal: rows.length, itemsProcessed: 0, valuesAssigned: 0 },
		input.projectId,
	);
	return rows.map((row) => row.id);
}

export interface RefillStoryCategoriesChunkInput
	extends StoryCategoryRefillTenant {
	storyIds: string[];
	categoryKeys?: string[];
}

export interface RefillStoryCategoriesChunkResult {
	processed: number;
	assigned: number;
	/** Values kept because a person set them. */
	keptByPerson: number;
}

/** Fill one chunk of items. Throws when no AI model is available. */
export async function refillStoryCategoriesChunk(
	input: RefillStoryCategoriesChunkInput,
): Promise<RefillStoryCategoriesChunkResult> {
	Context.current().heartbeat();
	await assertMayRefill(input);
	let results: Awaited<ReturnType<typeof fillStoryCategories>>;
	try {
		results = await fillStoryCategories({
			projectId: input.projectId,
			organizationId: input.organizationId,
			userId: input.userId,
			storyIds: input.storyIds,
			categoryKeys: input.categoryKeys,
		});
	} catch (error) {
		// No AI model is set up: retrying cannot help, and the reason is the
		// one the person needs to see.
		if (
			error instanceof Error &&
			error.name === "AIProviderNotConfiguredError"
		) {
			throw ApplicationFailure.nonRetryable(
				error.message,
				"AIProviderNotConfigured",
			);
		}
		throw error;
	}
	const result = {
		processed: input.storyIds.length,
		assigned: results.filter((r) => r.values.length > 0).length,
		keptByPerson: results.filter((r) => r.skipped && r.values.length === 0)
			.length,
	};
	await jobIncrement(
		{ itemsProcessed: result.processed, valuesAssigned: result.assigned },
		input.projectId,
	);
	return result;
}

export interface CloseStoryCategoryRefillJobInput {
	projectId: string;
	/** User-facing reason; absent when the refill finished. */
	error?: string;
}

/** Close the refill's Job Hub row, green or with the reason it stopped. */
export async function closeStoryCategoryRefillJob(
	input: CloseStoryCategoryRefillJobInput,
): Promise<void> {
	if (input.error) {
		logger.warn("[story-category-refill] stopped", {
			projectId: input.projectId,
			error: input.error,
		});
		await jobFail(input.error, { sourceId: input.projectId });
		return;
	}
	await jobComplete({ sourceId: input.projectId });
}
