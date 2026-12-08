/**
 * Investigate a saved backlog proposal and store the findings under
 * `sourceMetadata.investigation` (see `lib/proposal-investigation`).
 *
 * Runs right after the proposal is created, before anyone reviews it. It
 * reads only; the proposal's changes are never touched. Every outcome is
 * stored, so the review inbox can say "investigating", show the findings or
 * say the investigation did not run. Idempotent: a retry overwrites the
 * stored result.
 */

import {
	extractProposalInvestigation,
	type ProposalInvestigation,
} from "@repo/agent-types";
import type { AiJobKey } from "@repo/ai";
import {
	db,
	getPendingBacklogProposal,
	setPendingBacklogProposalInvestigation,
} from "@repo/database";
import { logger } from "@repo/logs";
import { Context } from "@temporalio/activity";
import {
	type InvestigationChangeInput,
	runProposalInvestigation,
} from "../../lib/proposal-investigation";
import { effectiveThreshold } from "../../lib/proposal-investigation/threshold";
import { canReadChatProject } from "../shared/chat-project-access";

export interface InvestigateBacklogProposalInput {
	pendingProposalId: string;
	projectId: string;
	userId: string;
	organizationId?: string;
	jobType?: AiJobKey;
	/**
	 * A person's request: investigate exactly these items (proposal change
	 * indexes), whatever their score. Omitted: the automatic run, which
	 * investigates the items at or above the project's threshold.
	 */
	changeIndexes?: number[];
	/**
	 * The run that follows a meeting's proposal, not a person's request:
	 * with the project's automatic switch off it only scores the items.
	 */
	automatic?: boolean;
}

export interface InvestigateBacklogProposalOutput {
	status: ProposalInvestigation["status"] | "skipped";
	investigatedChanges: number;
}

function diffTo(value: unknown): string | null {
	if (value && typeof value === "object" && "to" in value) {
		const to = (value as { to: unknown }).to;
		return typeof to === "string" ? to : null;
	}
	return typeof value === "string" ? value : null;
}

/** The proposal's changes as the investigation reads them. */
export function readInvestigationChanges(
	proposal: unknown,
): InvestigationChangeInput[] {
	const changes =
		proposal && typeof proposal === "object" && "changes" in proposal
			? (proposal as { changes: unknown }).changes
			: null;
	if (!Array.isArray(changes)) {
		return [];
	}
	const out: InvestigationChangeInput[] = [];
	changes.forEach((raw, index) => {
		if (!raw || typeof raw !== "object") {
			return;
		}
		const change = raw as Record<string, unknown>;
		const title = diffTo(change.title);
		if (!title) {
			return;
		}
		out.push({
			index,
			type: typeof change.type === "string" ? change.type : "feature",
			action:
				typeof change.action === "string" ? change.action : "create",
			title,
			description: diffTo(change.description),
			acceptanceCriteria: diffTo(change.acceptanceCriteria),
			reasoning:
				typeof change.reasoning === "string" ? change.reasoning : null,
		});
	});
	return out;
}

function heartbeat(): void {
	try {
		Context.current().heartbeat();
	} catch {
		// Outside an activity (tests): nothing to keep alive.
	}
}

export async function investigateBacklogProposalActivity(
	input: InvestigateBacklogProposalInput,
): Promise<InvestigateBacklogProposalOutput> {
	const { pendingProposalId, projectId, userId, organizationId } = input;
	const row = await getPendingBacklogProposal(pendingProposalId);
	if (
		!row ||
		row.projectId !== projectId ||
		(row.organizationId ?? null) !== (organizationId ?? null) ||
		row.status !== "PENDING"
	) {
		return { status: "skipped", investigatedChanges: 0 };
	}

	const store = (investigation: ProposalInvestigation) =>
		setPendingBacklogProposalInvestigation(
			pendingProposalId,
			JSON.parse(JSON.stringify(investigation)),
		);

	if (!(await canReadChatProject(projectId, userId, organizationId))) {
		await store({
			status: "failed",
			checkedAt: new Date().toISOString(),
			snapshots: [],
			changes: [],
			error: "The person the proposal runs for cannot read this project.",
		});
		return { status: "failed", investigatedChanges: 0 };
	}

	const metadata =
		row.sourceMetadata && typeof row.sourceMetadata === "object"
			? (row.sourceMetadata as Record<string, unknown>)
			: {};
	const previous = extractProposalInvestigation(metadata.investigation);
	// While it runs, the earlier findings and scores stay visible.
	await store({
		...(previous ?? { snapshots: [], changes: [] }),
		status: "running",
		checkedAt: new Date().toISOString(),
		error: undefined,
	});

	const project = await db.project.findUnique({
		where: { id: projectId },
		select: {
			name: true,
			preInvestigateThreshold: true,
			preInvestigateAuto: true,
		},
	});
	const result = await runProposalInvestigation({
		projectId,
		userId,
		organizationId,
		...(input.jobType ? { jobType: input.jobType } : {}),
		projectName: project?.name,
		changes: readInvestigationChanges(row.proposal),
		sourceText:
			typeof metadata.transcript === "string"
				? metadata.transcript
				: null,
		heartbeat,
		threshold: effectiveThreshold(project, input.automatic === true),
		...(input.changeIndexes ? { only: input.changeIndexes } : {}),
		previous,
	});
	await store(result);
	logger.info("[ProposalInvestigation] stored", {
		projectId,
		pendingProposalId,
		status: result.status,
		investigatedChanges: result.changes.length,
	});
	return {
		status: result.status,
		investigatedChanges: result.changes.length,
	};
}
