/**
 * Starts an instructions consolidation run (specs/2026-10-21-ai-artifacts-hub
 * §5.2). Kept free of workflow imports so `@repo/api` can call it without
 * pulling the workflow bundle in.
 */

import type { Client } from "@temporalio/client";

export type InstructionConsolidationStart = {
	consolidationId: string;
	projectId: string;
	organizationId: string;
	userId: string;
	author: { name: string; email: string };
	committer: { name: string; email: string };
	/** COPY skips the cleanup pull request; absent means MOVE. */
	mode?: "MOVE" | "COPY";
};

export function instructionConsolidationWorkflowId(
	consolidationId: string,
): string {
	return `instruction-consolidation-${consolidationId}`;
}

export async function startInstructionConsolidationWorkflow(
	client: Client,
	input: InstructionConsolidationStart,
	options: {
		decorateStartOptions?: <T extends object>(options: T) => T;
	} = {},
): Promise<{ workflowId: string }> {
	const workflowId = instructionConsolidationWorkflowId(
		input.consolidationId,
	);
	const startOptions = {
		taskQueue: "project-instructions",
		workflowId,
		args: [input],
		workflowIdConflictPolicy: "FAIL" as const,
		workflowExecutionTimeout: "2 hours" as const,
	};
	await client.workflow.start(
		"instructionConsolidationWorkflow",
		options.decorateStartOptions
			? options.decorateStartOptions(startOptions)
			: startOptions,
	);
	return { workflowId };
}

export type InstructionConsolidationSyncStart = {
	consolidationId: string;
	projectId: string;
	organizationId: string;
	userId: string;
	/** The claimed sync's number: one start is one run, and a retried start finds it. */
	syncNumber: number;
	author: { name: string; email: string };
	committer: { name: string; email: string };
};

export function instructionConsolidationSyncWorkflowId(
	consolidationId: string,
	syncNumber: number,
): string {
	return `instruction-consolidation-sync-${consolidationId}-${syncNumber}`;
}

/** Starts the one-way sync of a COPY run (specs/2026-12-01-copy-ai-files). */
export async function startInstructionConsolidationSyncWorkflow(
	client: Client,
	input: InstructionConsolidationSyncStart,
	options: {
		decorateStartOptions?: <T extends object>(options: T) => T;
	} = {},
): Promise<{ workflowId: string }> {
	const workflowId = instructionConsolidationSyncWorkflowId(
		input.consolidationId,
		input.syncNumber,
	);
	const startOptions = {
		taskQueue: "project-instructions",
		workflowId,
		args: [input],
		workflowIdConflictPolicy: "FAIL" as const,
		workflowExecutionTimeout: "1 hour" as const,
	};
	await client.workflow.start(
		"instructionConsolidationSyncWorkflow",
		options.decorateStartOptions
			? options.decorateStartOptions(startOptions)
			: startOptions,
	);
	return { workflowId };
}
