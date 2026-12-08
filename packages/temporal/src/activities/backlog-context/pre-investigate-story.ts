/**
 * Pre-investigate one work item and store the findings on it
 * (`UserStory.preInvestigation`, see `lib/proposal-investigation`).
 *
 * The same engine as a proposal's investigation, for one item: it scores the
 * item's need, and investigates it when the score reaches the project's
 * threshold or when a person asked. An earlier result on the item is the
 * starting point: the agent checks what still holds and looks only into
 * what is new. It reads only; the item's text is never changed.
 */

import {
	extractProposalInvestigation,
	type ProposalInvestigation,
} from "@repo/agent-types";
import type { AiJobKey } from "@repo/ai";
import { db } from "@repo/database";
import { logger } from "@repo/logs";
import { Context } from "@temporalio/activity";
import { runProposalInvestigation } from "../../lib/proposal-investigation";
import { effectiveThreshold } from "../../lib/proposal-investigation/threshold";
import { canReadChatProject } from "../shared/chat-project-access";

export interface PreInvestigateStoryInput {
	storyId: string;
	projectId: string;
	userId: string;
	organizationId?: string;
	jobType?: AiJobKey;
	/** A person asked: investigate whatever the score. */
	force?: boolean;
}

export interface PreInvestigateStoryOutput {
	status: ProposalInvestigation["status"] | "skipped";
	investigated: boolean;
	score: number | null;
}

function heartbeat(): void {
	try {
		Context.current().heartbeat();
	} catch {
		// Outside an activity (tests): nothing to keep alive.
	}
}

export async function preInvestigateStoryActivity(
	input: PreInvestigateStoryInput,
): Promise<PreInvestigateStoryOutput> {
	const { storyId, projectId, userId, organizationId } = input;
	const story = await db.userStory.findFirst({
		where: { id: storyId, projectId },
		select: {
			id: true,
			kind: true,
			title: true,
			description: true,
			acceptanceCriteria: true,
			preInvestigation: true,
			project: {
				select: {
					name: true,
					organizationId: true,
					preInvestigateThreshold: true,
					preInvestigateAuto: true,
				},
			},
		},
	});
	if (
		!story ||
		(story.project.organizationId ?? null) !== (organizationId ?? null)
	) {
		return { status: "skipped", investigated: false, score: null };
	}

	const store = (investigation: ProposalInvestigation) =>
		db.userStory.update({
			where: { id: storyId },
			data: {
				preInvestigation: JSON.parse(JSON.stringify(investigation)),
			},
		});

	const previous = extractProposalInvestigation(story.preInvestigation);
	if (!(await canReadChatProject(projectId, userId, organizationId))) {
		await store({
			...(previous ?? { snapshots: [], changes: [] }),
			status: "failed",
			checkedAt: new Date().toISOString(),
			error: "The person who asked cannot read this project.",
		});
		return { status: "failed", investigated: false, score: null };
	}
	// While it runs, the earlier findings and score stay visible.
	await store({
		...(previous ?? { snapshots: [], changes: [] }),
		status: "running",
		checkedAt: new Date().toISOString(),
		error: undefined,
	});

	const result = await runProposalInvestigation({
		projectId,
		userId,
		organizationId,
		...(input.jobType ? { jobType: input.jobType } : {}),
		projectName: story.project.name,
		changes: [
			{
				index: 0,
				type: story.kind === "BUG" ? "bug" : "feature",
				action: "update",
				title: story.title,
				description: story.description,
				acceptanceCriteria: story.acceptanceCriteria,
			},
		],
		heartbeat,
		threshold: effectiveThreshold(story.project, !input.force),
		...(input.force ? { only: [0] } : {}),
		previous,
	});
	await store(result);
	const score = result.assessments?.[0]?.score ?? null;
	const investigated = result.changes.length > 0;
	logger.info("[PreInvestigation] work item stored", {
		projectId,
		storyId,
		status: result.status,
		score,
		investigated,
	});
	return { status: result.status, investigated, score };
}
