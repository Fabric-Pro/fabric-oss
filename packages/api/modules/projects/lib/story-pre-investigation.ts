/**
 * Pre-investigate a work item on request: the one implementation behind the
 * item page's Pre-investigate button, the spec update, the API, SDK, CLI and
 * MCP.
 *
 * The run scores the item's need and investigates it (always when a person
 * asked, otherwise from the project's threshold), reading the project's
 * code, Living Memory, decisions, documents and backlog. Findings are stored
 * on the item (`UserStory.preInvestigation`); its text is never changed.
 *
 * Callers authorize first (story-update rights to start, read rights for the
 * result) and pass the project's own organization.
 */
import { ORPCError } from "@orpc/client";
import {
	extractProposalInvestigation,
	type ProposalInvestigation,
} from "@repo/agent-types";
import { db } from "@repo/database";
import { getTemporalClient } from "@repo/temporal";
import { withCorrelationMemo } from "../../../lib/temporal-correlation";

/** One pre-investigation per work item at a time. */
export function storyPreInvestigationWorkflowId(storyId: string): string {
	return `story-pre-investigation-${storyId}`;
}

function isAlreadyStartedError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "WorkflowExecutionAlreadyStartedError" ||
			error.message?.includes("already started") ||
			error.message?.includes("already exists"))
	);
}

/** The item, when it belongs to this project and organization. */
async function loadStory(
	projectId: string,
	organizationId: string | null,
	storyId: string,
) {
	const story = await db.userStory.findFirst({
		where: { id: storyId, projectId },
		select: {
			id: true,
			preInvestigation: true,
			project: { select: { organizationId: true } },
		},
	});
	if (
		!story ||
		(story.project.organizationId ?? null) !== (organizationId ?? null)
	) {
		throw new ORPCError("NOT_FOUND", { message: "Work item not found" });
	}
	return story;
}

/** The item's stored pre-investigation, or null when none ran. */
export async function getStoryPreInvestigation(input: {
	projectId: string;
	organizationId: string | null;
	storyId: string;
}): Promise<{ investigation: ProposalInvestigation | null }> {
	const story = await loadStory(
		input.projectId,
		input.organizationId,
		input.storyId,
	);
	return {
		investigation: extractProposalInvestigation(story.preInvestigation),
	};
}

export interface StartStoryPreInvestigationInput {
	projectId: string;
	/** The project's own organization, resolved by the caller. */
	organizationId: string;
	userId: string;
	storyId: string;
	/**
	 * true (a person's request, the default): investigate whatever the
	 * score. false (the spec update): investigate only when the score reaches
	 * the project's threshold; the score is stored either way.
	 */
	force?: boolean;
}

/**
 * Start a pre-investigation. Throws an `ORPCError`: NOT_FOUND for an item of
 * another project, CONFLICT while one already runs.
 */
export async function startStoryPreInvestigation(
	input: StartStoryPreInvestigationInput,
): Promise<{ workflowId: string; investigation: ProposalInvestigation }> {
	const { projectId, organizationId, userId, storyId } = input;
	const story = await loadStory(projectId, organizationId, storyId);
	const previous = extractProposalInvestigation(story.preInvestigation);
	const workflowId = storyPreInvestigationWorkflowId(storyId);
	const store = (investigation: ProposalInvestigation) =>
		db.userStory.update({
			where: { id: storyId },
			data: {
				preInvestigation: JSON.parse(JSON.stringify(investigation)),
			},
		});
	// Written before the run starts, so the run's own result lands last.
	const investigation: ProposalInvestigation = {
		...(previous ?? { snapshots: [], changes: [] }),
		status: "running",
		checkedAt: new Date().toISOString(),
		error: undefined,
	};
	await store(investigation);
	try {
		const client = await getTemporalClient();
		await client.workflow.start(
			"preInvestigateStoryWorkflow",
			withCorrelationMemo({
				taskQueue: "ai-chat",
				workflowId,
				// A second request while one runs is refused, not stacked.
				workflowIdConflictPolicy: "FAIL",
				workflowIdReusePolicy: "ALLOW_DUPLICATE",
				args: [
					{
						storyId,
						projectId,
						organizationId,
						userId,
						force: input.force ?? true,
						// A person asked and waits for it (Fizzy #2770).
						planEligible: true,
					},
				],
			}),
		);
	} catch (error) {
		if (isAlreadyStartedError(error)) {
			throw new ORPCError("CONFLICT", {
				message: "This work item is already being pre-investigated.",
			});
		}
		// Nothing runs: put back what was there before.
		await store(
			previous ?? {
				status: "failed",
				checkedAt: new Date().toISOString(),
				snapshots: [],
				changes: [],
				error: "The pre-investigation could not start.",
			},
		);
		throw error;
	}
	return { workflowId, investigation };
}
