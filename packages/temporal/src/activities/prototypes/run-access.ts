import {
	getPrototypeRunForWorker,
	projectPlacementRefusal,
} from "@repo/database";
import { db } from "@repo/database/prisma/client";
import { ApplicationFailure } from "@temporalio/activity";
import { PROTOTYPE_FAILURE_TYPES } from "../../workflows/prototype-failure-message";

/** A run that makes the next version of an existing prototype page. */
export interface PrototypeRunIteration {
	baseFrameId: string;
	mode: "edit" | "rebuild";
	/** The comments' text only: who wrote them is never sent to the model. */
	feedback: string[];
}

export interface PrototypeRunAccess {
	runId: string;
	userId: string;
	organizationId: string;
	projectId: string;
	status: string;
	idea: string | null;
	/** Null for a first generation. */
	iteration: PrototypeRunIteration | null;
	story: {
		id: string;
		identifier: string;
		title: string;
		description: string | null;
		acceptanceCriteria: string | null;
	};
}

function iterationOf(run: {
	baseFrameId: string | null;
	mode: string | null;
	feedback: unknown;
}): PrototypeRunIteration | null {
	if (!run.baseFrameId || (run.mode !== "edit" && run.mode !== "rebuild")) {
		return null;
	}
	const items: unknown[] = Array.isArray(run.feedback) ? run.feedback : [];
	const feedback = items.flatMap((item) =>
		item &&
		typeof item === "object" &&
		"text" in item &&
		typeof item.text === "string" &&
		item.text.trim()
			? [item.text.trim()]
			: [],
	);
	return { baseFrameId: run.baseFrameId, mode: run.mode, feedback };
}

/**
 * The run's tenant, re-checked before an activity reads project data or writes
 * the page (Fizzy #2611).
 *
 * Everything comes from the run row, never from the workflow's input: the
 * requester must still be able to place a page in the project, the project
 * must still belong to the run's organization, and the story must still be a
 * non-bug item of that project. Each refusal is non-retryable, because waiting
 * changes none of them.
 */
export async function loadPrototypeRunAccess(
	runId: string,
): Promise<PrototypeRunAccess> {
	const run = await getPrototypeRunForWorker(runId);
	if (!run) {
		throw ApplicationFailure.nonRetryable(
			"Prototype run not found",
			PROTOTYPE_FAILURE_TYPES.storyUnavailable,
		);
	}

	const refusal = await projectPlacementRefusal({
		userId: run.userId,
		organizationId: run.organizationId,
		projectId: run.projectId,
	});
	if (refusal) {
		throw ApplicationFailure.nonRetryable(
			`Prototype run ${run.id} may not place a page in its project: ${refusal}`,
			PROTOTYPE_FAILURE_TYPES.notPlaceable,
		);
	}

	const story = await db.userStory.findFirst({
		where: { id: run.storyId, projectId: run.projectId },
		select: {
			id: true,
			identifier: true,
			title: true,
			description: true,
			acceptanceCriteria: true,
			kind: true,
		},
	});
	if (!story || story.kind === "BUG") {
		throw ApplicationFailure.nonRetryable(
			`Prototype run ${run.id} has no eligible story in its project`,
			PROTOTYPE_FAILURE_TYPES.storyUnavailable,
		);
	}

	return {
		runId: run.id,
		userId: run.userId,
		organizationId: run.organizationId,
		projectId: run.projectId,
		status: run.status,
		idea: run.idea,
		iteration: iterationOf(run),
		story: {
			id: story.id,
			identifier: story.identifier,
			title: story.title,
			description: story.description,
			acceptanceCriteria: story.acceptanceCriteria,
		},
	};
}
