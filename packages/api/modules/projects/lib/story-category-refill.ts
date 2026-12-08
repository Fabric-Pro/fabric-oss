/**
 * Refill work item categories with AI over a project's existing items: the one
 * implementation behind the API, MCP and CLI.
 *
 * After a person changes the categories, their values or their instructions,
 * the items already on the roadmap still carry what the old instruction chose.
 * A refill re-asks the AI for every item (open items by default) in a
 * background run and replaces the AI's earlier values, never a person's. The
 * run is a Job Hub job, so the Portal shows its progress there too.
 *
 * Callers authorize first (story-update rights to start, story-read rights for
 * the status) and pass the project's own organization.
 */
import { ORPCError } from "@orpc/client";
import {
	createBackgroundJob,
	db,
	failBackgroundJob,
	listStoryCategories,
} from "@repo/database";
import { logger } from "@repo/logs";
import { getTemporalClient } from "@repo/temporal";
import { z } from "zod";
import { withCorrelationMemo } from "../../../lib/temporal-correlation";

const STORY_CATEGORY_REFILL_SOURCE_TYPE = "storyCategoryRefill";

/** One refill per project at a time. */
export function storyCategoryRefillWorkflowId(projectId: string): string {
	return `story-category-refill-${projectId}`;
}

function isAlreadyStartedError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "WorkflowExecutionAlreadyStartedError" ||
			error.message?.includes("already started") ||
			error.message?.includes("already exists"))
	);
}

export const refillJobSchema = z.object({
	status: z.enum(["RUNNING", "COMPLETED", "FAILED"]),
	itemsTotal: z.number().int().nullable(),
	itemsProcessed: z.number().int(),
	valuesAssigned: z.number().int(),
	error: z.string().nullable(),
	startedAt: z.date(),
	completedAt: z.date().nullable(),
});

export type StoryCategoryRefillJob = z.infer<typeof refillJobSchema>;

function countOf(counts: unknown, key: string): number | null {
	const value =
		counts && typeof counts === "object"
			? (counts as Record<string, unknown>)[key]
			: undefined;
	return typeof value === "number" ? value : null;
}

/** The project's latest refill, or null when none ever ran. */
export async function latestStoryCategoryRefill(
	projectId: string,
): Promise<StoryCategoryRefillJob | null> {
	const job = await db.backgroundJob.findFirst({
		where: { projectId, kind: "STORY_CATEGORY_REFILL" },
		orderBy: { startedAt: "desc" },
		select: {
			status: true,
			counts: true,
			error: true,
			startedAt: true,
			completedAt: true,
		},
	});
	if (!job) {
		return null;
	}
	return {
		status: job.status,
		itemsTotal: countOf(job.counts, "itemsTotal"),
		itemsProcessed: countOf(job.counts, "itemsProcessed") ?? 0,
		valuesAssigned: countOf(job.counts, "valuesAssigned") ?? 0,
		error: job.error,
		startedAt: job.startedAt,
		completedAt: job.completedAt,
	};
}

export interface StartStoryCategoryRefillInput {
	projectId: string;
	/** The project's own organization, resolved by the caller. */
	organizationId: string;
	userId: string;
	/** Only these categories; default every category with an instruction. */
	categoryKeys?: string[];
	/** Also closed and declined items (default: open items only). */
	includeClosed?: boolean;
}

/**
 * Start a refill. Throws an `ORPCError`: PRECONDITION_FAILED when no chosen
 * category has an instruction, CONFLICT while one already runs.
 */
export async function startStoryCategoryRefill(
	input: StartStoryCategoryRefillInput,
): Promise<{ workflowId: string; job: StoryCategoryRefillJob | null }> {
	const { projectId, organizationId, userId } = input;
	const categories = (await listStoryCategories(projectId)).filter(
		(category) =>
			category.instruction &&
			(!input.categoryKeys || input.categoryKeys.includes(category.key)),
	);
	if (categories.length === 0) {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: input.categoryKeys
				? "None of these categories has an AI instruction. Write one in Project settings > Project Management > Categories."
				: "No category has an AI instruction yet. Write one in Project settings > Project Management > Categories.",
		});
	}
	const project = await db.project.findUnique({
		where: { id: projectId },
		select: { name: true },
	});
	const workflowId = storyCategoryRefillWorkflowId(projectId);
	const title = categories.map((category) => category.name).join(", ");
	try {
		const client = await getTemporalClient();
		const handle = await client.workflow.start(
			"refillStoryCategoriesWorkflow",
			withCorrelationMemo({
				taskQueue: "project-documents",
				workflowId,
				// A second request while one runs is refused, not stacked.
				workflowIdConflictPolicy: "FAIL",
				args: [
					{
						projectId,
						organizationId,
						userId,
						categoryKeys: categories.map(
							(category) => category.key,
						),
						includeClosed: input.includeClosed ?? false,
					},
				],
			}),
		);
		await createBackgroundJob({
			kind: "STORY_CATEGORY_REFILL",
			title: project?.name ? `${title} · ${project.name}` : title,
			projectId,
			userId,
			organizationId,
			workflowId,
			runId: handle.firstExecutionRunId ?? null,
			sourceType: STORY_CATEGORY_REFILL_SOURCE_TYPE,
			sourceId: projectId,
		});
	} catch (error) {
		if (isAlreadyStartedError(error)) {
			throw new ORPCError("CONFLICT", {
				message:
					"Categories are already being filled for this project. Wait for that run to finish.",
			});
		}
		logger.error("[categories.refill] could not start the refill", {
			projectId,
			workflowId,
			error: error instanceof Error ? error.message : String(error),
		});
		await createBackgroundJob({
			kind: "STORY_CATEGORY_REFILL",
			title,
			projectId,
			userId,
			organizationId,
			workflowId,
			sourceType: STORY_CATEGORY_REFILL_SOURCE_TYPE,
			sourceId: projectId,
		});
		await failBackgroundJob(
			{ workflowId, sourceId: projectId },
			{
				error: "Could not start filling categories. Nothing was changed.",
				errorClass: "DispatchFailed",
			},
		);
		throw new ORPCError("INTERNAL_SERVER_ERROR", {
			message: "Could not start filling categories. Nothing was changed.",
		});
	}
	return { workflowId, job: await latestStoryCategoryRefill(projectId) };
}
