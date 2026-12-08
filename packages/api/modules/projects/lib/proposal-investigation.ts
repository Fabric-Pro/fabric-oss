/**
 * Investigate a pending backlog proposal on request: the one implementation
 * behind the inbox's "Re-run investigation", the API, SDK, CLI and MCP.
 *
 * The investigation reads the project's code, Living Memory, decisions,
 * documents and backlog, and stores its findings on the proposal under
 * `sourceMetadata.investigation` (see `@repo/temporal`'s
 * `lib/proposal-investigation`). It never changes the proposal's changes.
 *
 * Callers authorize first (story-update rights to start, read rights for the
 * state) and pass the project's own organization.
 */
import { ORPCError } from "@orpc/client";
import {
	extractProposalInvestigation,
	type ProposalInvestigation,
} from "@repo/agent-types";
import {
	getPendingBacklogProposal,
	setPendingBacklogProposalInvestigation,
} from "@repo/database";
import { getTemporalClient } from "@repo/temporal";
import { withCorrelationMemo } from "../../../lib/temporal-correlation";

/** One investigation per proposal at a time. */
export function proposalInvestigationWorkflowId(proposalId: string): string {
	return `proposal-investigation-${proposalId}`;
}

function isAlreadyStartedError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "WorkflowExecutionAlreadyStartedError" ||
			error.message?.includes("already started") ||
			error.message?.includes("already exists"))
	);
}

/** The proposal, when it belongs to this project and organization. */
async function loadProposal(
	projectId: string,
	organizationId: string | null,
	proposalId: string,
) {
	const proposal = await getPendingBacklogProposal(proposalId);
	if (
		!proposal ||
		proposal.projectId !== projectId ||
		(proposal.organizationId ?? null) !== (organizationId ?? null)
	) {
		throw new ORPCError("NOT_FOUND", { message: "Proposal not found" });
	}
	return proposal;
}

function storedInvestigation(sourceMetadata: unknown) {
	return extractProposalInvestigation(
		sourceMetadata &&
			typeof sourceMetadata === "object" &&
			!Array.isArray(sourceMetadata)
			? (sourceMetadata as Record<string, unknown>).investigation
			: null,
	);
}

/** The proposal's stored investigation, or null when none ran. */
export async function getProposalInvestigation(input: {
	projectId: string;
	organizationId: string | null;
	proposalId: string;
}): Promise<{ investigation: ProposalInvestigation | null }> {
	const proposal = await loadProposal(
		input.projectId,
		input.organizationId,
		input.proposalId,
	);
	return { investigation: storedInvestigation(proposal.sourceMetadata) };
}

export interface StartProposalInvestigationInput {
	projectId: string;
	/** The project's own organization, resolved by the caller. */
	organizationId: string;
	userId: string;
	proposalId: string;
	/**
	 * Investigate exactly these items (proposal change indexes), whatever
	 * their score. Omitted: assess every item again and investigate those at
	 * or above the project's threshold.
	 */
	changeIndexes?: number[];
}

/**
 * Start an investigation. Throws an `ORPCError`: NOT_FOUND for a proposal of
 * another project, PRECONDITION_FAILED when it is no longer waiting for
 * review, CONFLICT while one already runs.
 */
export async function startProposalInvestigation(
	input: StartProposalInvestigationInput,
): Promise<{ workflowId: string; investigation: ProposalInvestigation }> {
	const { projectId, organizationId, userId, proposalId } = input;
	const proposal = await loadProposal(projectId, organizationId, proposalId);
	if (proposal.status !== "PENDING") {
		throw new ORPCError("PRECONDITION_FAILED", {
			message: "Only a proposal waiting for review can be investigated.",
		});
	}
	const workflowId = proposalInvestigationWorkflowId(proposalId);
	const previous = storedInvestigation(proposal.sourceMetadata);
	const store = (investigation: ProposalInvestigation) =>
		setPendingBacklogProposalInvestigation(
			proposalId,
			JSON.parse(JSON.stringify(investigation)),
		);
	// Shown at once and written before the run starts, so the run's own
	// result always lands after it.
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
			"investigateProposalWorkflow",
			withCorrelationMemo({
				taskQueue: "ai-chat",
				workflowId,
				// A second request while one runs is refused, not stacked.
				workflowIdConflictPolicy: "FAIL",
				workflowIdReusePolicy: "ALLOW_DUPLICATE",
				args: [
					{
						pendingProposalId: proposalId,
						projectId,
						organizationId,
						userId,
						...(input.changeIndexes?.length
							? { changeIndexes: input.changeIndexes }
							: {}),
						// A person asked and waits for it (Fizzy #2770).
						planEligible: true,
					},
				],
			}),
		);
	} catch (error) {
		if (isAlreadyStartedError(error)) {
			throw new ORPCError("CONFLICT", {
				message: "This proposal is already being investigated.",
			});
		}
		// Nothing runs: put back what was there before.
		await store(
			previous ?? {
				status: "failed",
				checkedAt: new Date().toISOString(),
				snapshots: [],
				changes: [],
				error: "The investigation could not start.",
			},
		);
		throw error;
	}
	return { workflowId, investigation };
}
