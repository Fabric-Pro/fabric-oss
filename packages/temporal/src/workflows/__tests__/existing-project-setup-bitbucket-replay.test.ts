/**
 * Replay safety of project setup's Bitbucket read: the overview activity sits
 * behind `patched(BITBUCKET_OVERVIEW_PATCH)`. On real bundles:
 *
 * - a history of a setup with a Bitbucket repository recorded before the
 *   patch (the check replaced by `false`) replays against today's setup,
 *   and fails against a mutant whose check is `true`, so the replay really
 *   exercises the gate;
 * - a history recorded by today's setup holds the read, and replays.
 *
 * The history is recorded up to the start of the code analysis, which runs
 * on a task queue no worker here polls; the setup up to there is the part
 * this patch changes.
 *
 * Offline note: `TestWorkflowEnvironment.createTimeSkipping()` downloads a
 * Temporal test-server binary on first use.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { WorkflowHandle } from "@temporalio/client";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { DeterminismViolationError } from "@temporalio/workflow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE } from "../../task-queues";

type History = Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;

const WORKFLOWS_DIR = resolve(__dirname, "..");
const FILE = "existing-project-setup.ts";
const CHECK = "patched(BITBUCKET_OVERVIEW_PATCH)";
const BITBUCKET_URL = "https://bitbucket.org/example-ws/widgets";

/** The setup with its check replaced (or as it is, for null). */
async function bundleSetup(
	replacement: string | null,
): Promise<WorkflowBundleWithSourceMap> {
	const original = readFileSync(join(WORKFLOWS_DIR, FILE), "utf8");
	const source =
		replacement === null ? original : original.replace(CHECK, replacement);
	const dir = mkdtempSync(join(__dirname, ".setup-bitbucket-replay-"));
	const fromDir = (specifier: string) => {
		const target = relative(dir, resolve(WORKFLOWS_DIR, specifier))
			.split("\\")
			.join("/");
		return target.startsWith(".") ? target : `./${target}`;
	};
	try {
		writeFileSync(
			join(dir, "setup.ts"),
			source.replace(
				/from "(\.{1,2}\/[^"]+)"/g,
				(_match, specifier: string) => `from "${fromDir(specifier)}"`,
			),
		);
		return await bundleWorkflowCode({
			workflowsPath: join(dir, "setup.ts"),
		});
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

let env: TestWorkflowEnvironment;
let runSeq = 0;

function scheduledActivities(history: History): string[] {
	return (history.events ?? []).flatMap((event) => {
		const name =
			event.activityTaskScheduledEventAttributes?.activityType?.name;
		return name ? [name] : [];
	});
}

function startedChildren(history: History): string[] {
	return (history.events ?? []).flatMap((event) => {
		const name =
			event.startChildWorkflowExecutionInitiatedEventAttributes
				?.workflowType?.name;
		return name ? [name] : [];
	});
}

/** A setup of one Bitbucket repository, up to its code analysis' start. */
async function record(
	bundle: WorkflowBundleWithSourceMap,
): Promise<{ workflowId: string; history: History }> {
	const workflowId = `setup-bitbucket-replay-${++runSeq}`;
	const worker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue: PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE,
		workflowBundle: bundle,
		activities: {
			createAgentTask: async () => ({ id: "task-1" }),
			updateAgentTaskWorkflow: async () => undefined,
			updateAgentTaskStatus: async () => undefined,
			updateProjectDocumentStatus: async () => undefined,
			updateProjectCodeAnalysisStatus: async () => undefined,
			updateProjectRagSettings: async () => undefined,
			logRepoContextAccessedActivity: async () => undefined,
			createExistingProjectDocumentRecords: async () => ({
				documents: [{ id: "doc-prd", type: "PRD", title: "PRD" }],
			}),
			findMcpConfigsForRepos: async () => ({
				allMcpConfigIds: [],
				mappings: [
					{
						repoUrl: BITBUCKET_URL,
						mcpConfigId: "project-repo:pri-bb",
						provider: "bitbucket",
						projectIntegrationId: "pri-bb",
					},
				],
				usedProjectCredentials: true,
			}),
			readBitbucketSetupOverview: async () => ({
				overview: "### example-ws/widgets (Bitbucket, branch main)",
				readIntegrationIds: ["pri-bb"],
			}),
		},
	});
	const handle = await env.client.workflow.start(
		"existingProjectSetupWorkflow",
		{
			taskQueue: PROJECT_DOCUMENT_GENERATION_ACTIVITY_TASK_QUEUE,
			workflowId,
			args: [
				{
					projectId: "project-1",
					userId: "user-1",
					organizationId: "org-1",
					aiToken: "token-1",
					repoUrls: [BITBUCKET_URL],
					selectedDocumentTypes: ["PRD"],
					projectTypes: [],
					projectName: "Example project",
				},
			],
		},
	);
	let history: History | undefined;
	await worker.runUntil(async () => {
		for (let i = 0; i < 300; i++) {
			const current = await handle.fetchHistory();
			if (
				startedChildren(current).includes(
					"orchestratorExecutionWorkflow",
				)
			) {
				history = current;
				return;
			}
			await new Promise((done) => setTimeout(done, 100));
		}
		throw new Error("the code analysis never started");
	});
	await handle.terminate("recorded");
	if (!history) {
		throw new Error("no history recorded");
	}
	return { workflowId, history };
}

let current: WorkflowBundleWithSourceMap;
let before: WorkflowBundleWithSourceMap;
let mutant: WorkflowBundleWithSourceMap;

beforeAll(async () => {
	const source = readFileSync(join(WORKFLOWS_DIR, FILE), "utf8");
	// The copies below replace exactly this call; if it moves or doubles,
	// they would silently test nothing.
	if (source.split(CHECK).length !== 2) {
		throw new Error(`${FILE}: the Bitbucket patch check moved`);
	}
	env = await TestWorkflowEnvironment.createTimeSkipping();
	current = await bundleSetup(null);
	before = await bundleSetup("false");
	mutant = await bundleSetup("true");
}, 300_000);

afterAll(async () => {
	await env?.teardown();
});

describe("existingProjectSetupWorkflow — Bitbucket read patch, replay", () => {
	it("replays a Bitbucket setup recorded before the patch, and the gate is what it replays", async () => {
		const legacy = await record(before);
		expect(scheduledActivities(legacy.history)).not.toContain(
			"readBitbucketSetupOverview",
		);

		await expect(
			Worker.runReplayHistory(
				{ workflowBundle: current },
				legacy.history,
				legacy.workflowId,
			),
		).resolves.toBeUndefined();

		await expect(
			Worker.runReplayHistory(
				{ workflowBundle: mutant },
				legacy.history,
				legacy.workflowId,
			),
		).rejects.toThrow(DeterminismViolationError);
	}, 120_000);

	it("records the read on today's setup, and replays that history", async () => {
		const today = await record(current);
		expect(scheduledActivities(today.history)).toContain(
			"readBitbucketSetupOverview",
		);

		await expect(
			Worker.runReplayHistory(
				{ workflowBundle: current },
				today.history,
				today.workflowId,
			),
		).resolves.toBeUndefined();
	}, 120_000);
});
