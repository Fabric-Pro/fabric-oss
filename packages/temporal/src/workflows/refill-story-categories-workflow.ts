/**
 * Refill Story Categories Workflow
 *
 * Fills a project's work item categories with AI over its existing items, a
 * person having asked for it after changing the categories, their values or
 * their instructions. Started under one workflow id per project, so a second
 * request while one runs is refused rather than doubling the model calls.
 *
 * Deterministic: listing, classifying and the Job Hub writes all live in
 * activities. The Job Hub row the start opened is closed here on every path,
 * so a failure never leaves a spinner for the watchdog to time out.
 */

import { ApplicationFailure, proxyActivities } from "@temporalio/workflow";
import type {
	closeStoryCategoryRefillJob as CloseStoryCategoryRefillJobFn,
	listStoriesForCategoryRefill as ListStoriesForCategoryRefillFn,
	refillStoryCategoriesChunk as RefillStoryCategoriesChunkFn,
} from "../activities/story-categories/refill";

/** Items per classifier call batch group: a few model calls per activity. */
export const STORY_CATEGORY_REFILL_CHUNK = 20;

const { listStoriesForCategoryRefill, closeStoryCategoryRefillJob } =
	proxyActivities<{
		listStoriesForCategoryRefill: typeof ListStoriesForCategoryRefillFn;
		closeStoryCategoryRefillJob: typeof CloseStoryCategoryRefillJobFn;
	}>({
		startToCloseTimeout: "1 minute",
		retry: {
			initialInterval: "1s",
			backoffCoefficient: 2,
			maximumAttempts: 3,
		},
	});

const { refillStoryCategoriesChunk } = proxyActivities<{
	refillStoryCategoriesChunk: typeof RefillStoryCategoriesChunkFn;
}>({
	// A chunk is a few batched model calls; a retry redoes only that chunk and
	// is safe because the classifier replaces only its own values.
	startToCloseTimeout: "10 minutes",
	retry: {
		initialInterval: "5s",
		backoffCoefficient: 2,
		maximumAttempts: 3,
		nonRetryableErrorTypes: ["AIProviderNotConfigured", "AccessRevoked"],
	},
});

export interface RefillStoryCategoriesWorkflowInput {
	projectId: string;
	organizationId: string | null;
	userId: string;
	/** Only these categories; default every category with an instruction. */
	categoryKeys?: string[];
	/** Also closed and declined items. */
	includeClosed?: boolean;
}

export interface RefillStoryCategoriesWorkflowResult {
	itemsTotal: number;
	itemsProcessed: number;
	valuesAssigned: number;
	keptByPerson: number;
}

/** The message a person sees when a refill stops part-way. */
/** Failures whose message is the reason a person needs to see. */
const STATED_FAILURES = new Set(["AIProviderNotConfigured", "AccessRevoked"]);

function stoppedMessage(error: unknown, processed: number, total: number) {
	const failure =
		error instanceof ApplicationFailure
			? error
			: error instanceof Error &&
					error.cause instanceof ApplicationFailure
				? error.cause
				: undefined;
	const reason =
		failure?.type && STATED_FAILURES.has(failure.type)
			? failure.message
			: "Filling categories stopped on an error.";
	return `${reason} ${processed} of ${total} items were filled before it stopped; run it again to finish.`;
}

export async function refillStoryCategoriesWorkflow(
	input: RefillStoryCategoriesWorkflowInput,
): Promise<RefillStoryCategoriesWorkflowResult> {
	const { projectId, organizationId, userId, categoryKeys } = input;
	const result: RefillStoryCategoriesWorkflowResult = {
		itemsTotal: 0,
		itemsProcessed: 0,
		valuesAssigned: 0,
		keptByPerson: 0,
	};
	try {
		const storyIds = await listStoriesForCategoryRefill({
			projectId,
			organizationId,
			userId,
			includeClosed: input.includeClosed,
		});
		result.itemsTotal = storyIds.length;
		for (let i = 0; i < storyIds.length; i += STORY_CATEGORY_REFILL_CHUNK) {
			const chunk = await refillStoryCategoriesChunk({
				projectId,
				organizationId,
				userId,
				categoryKeys,
				storyIds: storyIds.slice(i, i + STORY_CATEGORY_REFILL_CHUNK),
			});
			result.itemsProcessed += chunk.processed;
			result.valuesAssigned += chunk.assigned;
			result.keptByPerson += chunk.keptByPerson;
		}
	} catch (error) {
		await closeStoryCategoryRefillJob({
			projectId,
			error: stoppedMessage(
				error,
				result.itemsProcessed,
				result.itemsTotal,
			),
		});
		throw error;
	}
	await closeStoryCategoryRefillJob({ projectId });
	return result;
}
