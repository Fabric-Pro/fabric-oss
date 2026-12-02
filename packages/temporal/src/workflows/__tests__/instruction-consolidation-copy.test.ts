/**
 * Copy AI files (specs/2026-12-01-copy-ai-files):
 *
 * - a COPY run stops after pointing Coding Instructions at the new
 *   repository: no cleanup pull request in the code repository;
 * - a run without `mode` (every history from before COPY) still moves, and a
 *   MOVE history recorded by the workflow as it was before this change
 *   replays on the new one;
 * - the one-way sync returns its activity's result and records a failure
 *   with the activity's own message.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE } from "../../task-queues";

const WORKFLOWS_PATH = resolve(__dirname, "..");

let env: TestWorkflowEnvironment;
let bundle: WorkflowBundleWithSourceMap;
let beforeCopyBundle: WorkflowBundleWithSourceMap | null = null;
let seq = 0;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createTimeSkipping();
	bundle = await bundleWorkflowCode({ workflowsPath: WORKFLOWS_PATH });
	// The workflow as `staging` had it before COPY, when git can show it.
	let previous: string | null = null;
	try {
		previous = execFileSync(
			"git",
			[
				"show",
				"origin/staging:packages/temporal/src/workflows/instruction-consolidation.ts",
			],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
	} catch {
		previous = null;
	}
	if (previous && !previous.includes('mode === "COPY"')) {
		const dir = mkdtempSync(join(WORKFLOWS_PATH, ".consolidation-replay-"));
		try {
			writeFileSync(
				join(dir, "workflow.ts"),
				previous
					.replace(
						'"../activities/instruction-consolidation"',
						'"../../activities/instruction-consolidation"',
					)
					.replace('"../task-queues"', '"../../task-queues"'),
			);
			beforeCopyBundle = await bundleWorkflowCode({
				workflowsPath: join(dir, "workflow.ts"),
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
}, 180_000);

afterAll(async () => {
	await env?.teardown();
});

type Call = { name: string; input: Record<string, unknown> };

async function run<T>(
	workflowType: string,
	input: Record<string, unknown>,
	overrides: Record<string, (input: never) => Promise<unknown>> = {},
	workflowBundle = bundle,
) {
	const calls: Call[] = [];
	const record =
		(name: string, result: unknown = undefined) =>
		async (input: Record<string, unknown>) => {
			calls.push({ name, input });
			return result;
		};
	const activities: Record<string, (input: never) => Promise<unknown>> = {
		recordConsolidationStepActivity: record(
			"recordConsolidationStepActivity",
		),
		copyConsolidationFilesActivity: record(
			"copyConsolidationFilesActivity",
			{
				copiedCommitSha: "c".repeat(40),
			},
		),
		configureConsolidationSyncActivity: record(
			"configureConsolidationSyncActivity",
		),
		openConsolidationCleanupActivity: record(
			"openConsolidationCleanupActivity",
			{
				pullRequestUrl:
					"https://github.com/example-org/example-app/pull/7",
			},
		),
		syncConsolidationCopyActivity: record("syncConsolidationCopyActivity", {
			syncedCommitSha: "d".repeat(40),
			changed: 2,
			deleted: 1,
		}),
		failConsolidationSyncActivity: record("failConsolidationSyncActivity"),
	};
	for (const [name, impl] of Object.entries(overrides)) {
		activities[name] = async (arg: never) => {
			calls.push({ name, input: arg });
			return impl(arg);
		};
	}
	const taskQueue = `consolidation-copy-${seq++}`;
	const workflowWorker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue,
		workflowBundle,
	});
	const activityWorker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue: INSTRUCTION_SYNC_ACTIVITY_TASK_QUEUE,
		activities,
	});
	const workflowId = `${taskQueue}-wf`;
	const handle = await env.client.workflow.start(workflowType, {
		taskQueue,
		workflowId,
		args: [input],
	});
	let result: T | undefined;
	let error: unknown;
	try {
		result = (await workflowWorker.runUntil(() =>
			activityWorker.runUntil(handle.result()),
		)) as T;
	} catch (caught) {
		error = caught;
	}
	return {
		calls,
		result,
		error,
		history: await handle.fetchHistory(),
		workflowId,
	};
}

const BASE = {
	consolidationId: "run-1",
	projectId: "proj-1",
	organizationId: "org-1",
	userId: "user-1",
	author: { name: "Example Dev", email: "dev@example.com" },
	committer: { name: "Fabric", email: "fabric@example.com" },
};

const steps = (calls: Call[]) =>
	calls
		.filter((c) => c.name === "recordConsolidationStepActivity")
		.map((c) => c.input.step ?? c.input.status);

describe("instructionConsolidationWorkflow", () => {
	it("COPY never opens the cleanup pull request", async () => {
		const { calls, result } = await run(
			"instructionConsolidationWorkflow",
			{
				...BASE,
				mode: "COPY",
			},
		);
		expect(result).toEqual({ pullRequestUrl: null });
		expect(calls.map((c) => c.name)).not.toContain(
			"openConsolidationCleanupActivity",
		);
		expect(steps(calls)).toEqual(["COPYING", "CONFIGURING", "DONE"]);
		expect(calls.find((c) => c.input.step === "DONE")?.input).toMatchObject(
			{ status: "COMPLETED", error: null },
		);
	}, 60_000);

	it("a run without a mode still moves", async () => {
		const { calls, result } = await run(
			"instructionConsolidationWorkflow",
			BASE,
		);
		expect(result).toEqual({
			pullRequestUrl: "https://github.com/example-org/example-app/pull/7",
		});
		expect(steps(calls)).toEqual([
			"COPYING",
			"CONFIGURING",
			"CLEANUP",
			"DONE",
		]);
	}, 60_000);

	it("replays a move recorded before COPY existed", async (context) => {
		if (!beforeCopyBundle) {
			context.skip();
			return;
		}
		const { history, workflowId } = await run(
			"instructionConsolidationWorkflow",
			BASE,
			{},
			beforeCopyBundle,
		);
		await expect(
			Worker.runReplayHistory(
				{ workflowBundle: bundle },
				history,
				workflowId,
			),
		).resolves.toBeUndefined();
	}, 60_000);

	it("replays its own COPY history", async () => {
		const { history, workflowId } = await run(
			"instructionConsolidationWorkflow",
			{ ...BASE, mode: "COPY" },
		);
		await expect(
			Worker.runReplayHistory(
				{ workflowBundle: bundle },
				history,
				workflowId,
			),
		).resolves.toBeUndefined();
	}, 60_000);
});

describe("instructionConsolidationSyncWorkflow", () => {
	it("returns the sync's result", async () => {
		const { calls, result } = await run(
			"instructionConsolidationSyncWorkflow",
			{ ...BASE, syncNumber: 1 },
		);
		expect(result).toEqual({
			syncedCommitSha: "d".repeat(40),
			changed: 2,
			deleted: 1,
		});
		const input = calls.find(
			(c) => c.name === "syncConsolidationCopyActivity",
		)?.input;
		expect(input).toMatchObject({ ...BASE, syncNumber: 1 });
		expect(input?.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
		expect(calls.map((c) => c.name)).not.toContain(
			"failConsolidationSyncActivity",
		);
	}, 60_000);

	it("records a failed sync with the activity's message", async () => {
		const { calls, error } = await run(
			"instructionConsolidationSyncWorkflow",
			{ ...BASE, syncNumber: 2 },
			{
				syncConsolidationCopyActivity: async () => {
					throw ApplicationFailure.nonRetryable(
						"The instructions repository refused the commit.",
						"PUSH_REFUSED",
					);
				},
			},
		);
		expect(error).toBeDefined();
		expect(
			calls.find((c) => c.name === "failConsolidationSyncActivity")
				?.input,
		).toEqual({
			consolidationId: "run-1",
			projectId: "proj-1",
			error: "The instructions repository refused the commit.",
		});
	}, 60_000);
});
