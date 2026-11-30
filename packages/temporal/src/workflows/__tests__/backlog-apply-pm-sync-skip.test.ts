/**
 * A change the reviewer opted out of PM sync for (`pmSyncOverrides[i].skip`)
 * is applied in Fabric and needs no PM push, so with `syncToPM: true` it
 * still counts as applied when the proposal is finalised. Without that, the
 * proposal's applied ledger never records it and a retry replays it.
 */

import { resolve } from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BacklogApplyChangesInput } from "../backlog-apply-changes-workflow";

const WORKFLOWS_PATH = resolve(__dirname, "..");
const WORKFLOW_NAME = "backlogApplyChangesWorkflow";

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundleWithSourceMap;
let taskQueueSeq = 0;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createTimeSkipping();
	workflowBundle = await bundleWorkflowCode({
		workflowsPath: WORKFLOWS_PATH,
	});
}, 180_000);

afterAll(async () => {
	await env?.teardown();
});

const SYNCED_UPDATE = {
	type: "feature" as const,
	action: "update" as const,
	existingId: "story-synced",
	title: { to: "Synced update" },
};
const SKIPPED_UPDATE = {
	type: "feature" as const,
	action: "update" as const,
	existingId: "story-skipped",
	title: { to: "Skipped update" },
};
const SKIPPED_PROPOSAL_INDEX = 7;

async function runWorkflow(options: { skippedApplyFails: boolean }): Promise<{
	syncedItemIds: string[];
	finalized: { outcome: string; appliedChangeIndexes?: number[] }[];
}> {
	const syncedItemIds: string[] = [];
	const finalized: { outcome: string; appliedChangeIndexes?: number[] }[] =
		[];

	const activities = {
		applyBacklogChanges: async () => ({
			appliedCount: options.skippedApplyFails ? 1 : 2,
			errors: options.skippedApplyFails
				? [{ change: SKIPPED_UPDATE, error: "update failed" }]
				: [],
			skippedDuplicates: [],
			createdItemMap: {},
			updatedItemMap: options.skippedApplyFails
				? { 0: "story-synced" }
				: { 0: "story-synced", 1: "story-skipped" },
			createdItems: [],
			updatedItems: [],
		}),
		resolveApplyPmConfig: async () => ({
			resolved: true,
			mcpConfigId: "mcp-config-1",
			containerId: "container-1",
		}),
		discoverPMToolCapabilities: async () => ({
			hasPMCapabilities: true,
			detectedType: "azure-devops",
		}),
		syncWorkItemToPM: async (input: { itemId: string }) => {
			syncedItemIds.push(input.itemId);
			return { status: "SUCCESS" };
		},
		recordPmSyncFailure: async () => undefined,
		clearPmSyncPendingIfLeaked: async () => undefined,
		finalizeClaimedProposalActivity: async (input: {
			outcome: string;
			appliedChangeIndexes?: number[];
		}) => {
			finalized.push(input);
			return { finalized: true };
		},
		finalizePendingProposalActivity: async () => undefined,
		postOperationResultActivity: async () => ({ posted: false }),
	};

	const input: BacklogApplyChangesInput = {
		projectId: "proj-1",
		userId: "user-1",
		organizationId: "org-1",
		approvedChanges: [SYNCED_UPDATE, SKIPPED_UPDATE],
		approvedChangeIndexes: [4, SKIPPED_PROPOSAL_INDEX],
		syncToPM: true,
		pmConfig: { mcpConfigId: "mcp-config-1", containerId: "container-1" },
		pendingProposalId: "proposal-1",
		pmSyncOverrides: { 1: { skip: true } },
	};

	const taskQueue = `backlog-apply-pm-skip-${taskQueueSeq++}`;
	const worker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue,
		workflowBundle,
		activities,
	});

	await worker.runUntil(
		env.client.workflow.execute(WORKFLOW_NAME, {
			args: [input],
			taskQueue,
			workflowId: `${taskQueue}-wf`,
		}),
	);

	return { syncedItemIds, finalized };
}

describe("backlogApplyChangesWorkflow — per-item PM sync skip", () => {
	it("pushes only the non-skipped change and counts the skipped one as applied", async () => {
		const { syncedItemIds, finalized } = await runWorkflow({
			skippedApplyFails: false,
		});

		expect(syncedItemIds).toEqual(["story-synced"]);
		expect(finalized).toHaveLength(1);
		expect(finalized[0]?.outcome).toBe("applied");
		expect(finalized[0]?.appliedChangeIndexes).toContain(
			SKIPPED_PROPOSAL_INDEX,
		);
	});

	it("does not count a skipped change whose Fabric apply failed", async () => {
		const { syncedItemIds, finalized } = await runWorkflow({
			skippedApplyFails: true,
		});

		expect(syncedItemIds).toEqual(["story-synced"]);
		expect(finalized).toHaveLength(1);
		expect(finalized[0]?.outcome).toBe("failed");
		expect(finalized[0]?.appliedChangeIndexes ?? []).not.toContain(
			SKIPPED_PROPOSAL_INDEX,
		);
	});
});
