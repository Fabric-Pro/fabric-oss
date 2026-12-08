/**
 * A project's recordings workflow (Fizzy #3634).
 *
 * The contract: every waiting recording is transcribed one at a time and goes
 * through the upload's own ingest, its outcome recorded; one that keeps
 * failing is marked and does not stop the rest; recordings waiting on a
 * reconnect do not spin the loop; a wake is never lost; the workflow ends
 * when nothing is left; and a finished run replays against today's code.
 */

import { resolve } from "node:path";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
	bundleWorkflowCode,
	Worker,
	type WorkflowBundleWithSourceMap,
} from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE,
	TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
} from "../../task-queues";

const WORKFLOWS_PATH = resolve(__dirname, "..");

let env: TestWorkflowEnvironment;
let workflowBundle: WorkflowBundleWithSourceMap;
let seq = 0;

beforeAll(async () => {
	env = await TestWorkflowEnvironment.createTimeSkipping();
	workflowBundle = await bundleWorkflowCode({
		workflowsPath: WORKFLOWS_PATH,
	});
}, 180_000);

afterAll(async () => {
	await env?.teardown();
});

type Outcome =
	| { outcome: "ingest"; contextId: string }
	| { outcome: "done" }
	| { outcome: "waiting" };

interface Calls {
	workflowId: string;
	lists: number;
	transcribed: string[];
	ingested: string[];
	recorded: string[];
	failed: string[];
}

async function run(activities: {
	/** `wake` sends the signal a folder read sends. */
	list: (
		listCount: number,
		wake: () => Promise<void>,
	) => string[] | Promise<string[]>;
	transcribe: (fileId: string) => Outcome;
}): Promise<Calls> {
	seq += 1;
	const workflowId = `transcript-recordings-test-${seq}`;
	const calls: Calls = {
		workflowId,
		lists: 0,
		transcribed: [],
		ingested: [],
		recorded: [],
		failed: [],
	};
	const taskQueue = `transcript-recordings-wf-${seq}`;
	const wake = () =>
		env.client.workflow
			.getHandle(workflowId)
			.signal("transcribeRecordingsNow");

	const workflowWorker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue,
		workflowBundle,
	});
	const operationsWorker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue: PROJECT_OPERATIONS_ACTIVITY_TASK_QUEUE,
		activities: {
			listTranscriptRecordingsToTranscribe: async () => {
				calls.lists += 1;
				return { fileIds: await activities.list(calls.lists, wake) };
			},
			markTranscriptRecordingFailed: async (input: {
				fileId: string;
			}) => {
				calls.failed.push(input.fileId);
			},
			recordTranscriptFolderFileOutcome: async (input: {
				fileId: string;
			}) => {
				calls.recorded.push(input.fileId);
			},
			ingestUploadedTranscript: async (input: { contextId: string }) => {
				calls.ingested.push(input.contextId);
				return { outcome: "ingested", transcriptRecordId: "t-1" };
			},
			startUploadedTranscriptPipelines: async () => undefined,
			markUploadedTranscriptFailed: async () => undefined,
		},
	});
	const recordingsWorker = await Worker.create({
		connection: env.nativeConnection,
		taskQueue: TRANSCRIPT_RECORDINGS_ACTIVITY_TASK_QUEUE,
		activities: {
			transcribeTranscriptRecording: async (input: {
				fileId: string;
			}) => {
				calls.transcribed.push(input.fileId);
				const result = activities.transcribe(input.fileId);
				return result.outcome === "ingest"
					? {
							...result,
							projectId: "project-1",
							userId: "user-1",
							organizationId: "org-1",
						}
					: result;
			},
		},
	});

	await recordingsWorker.runUntil(
		operationsWorker.runUntil(
			workflowWorker.runUntil(
				env.client.workflow.execute("transcriptRecordingsWorkflow", {
					taskQueue,
					workflowId,
					args: [{ projectId: "project-1" }],
				}),
			),
		),
	);
	return calls;
}

describe("transcriptRecordingsWorkflow", () => {
	it("transcribes each waiting recording through the upload ingest, and ends when none is left", async () => {
		const calls = await run({
			list: (n) => (n === 1 ? ["r1", "r2"] : []),
			transcribe: (fileId) =>
				fileId === "r1"
					? { outcome: "ingest", contextId: "context-1" }
					: { outcome: "done" },
		});

		expect(calls.transcribed).toEqual(["r1", "r2"]);
		expect(calls.ingested).toEqual(["context-1"]);
		expect(calls.recorded).toEqual(["r1", "r2"]);
		expect(calls.failed).toEqual([]);
		expect(calls.lists).toBe(2);
	}, 60_000);

	it("marks a recording whose transcription keeps failing, and goes on to the next", async () => {
		const calls = await run({
			list: (n) => (n === 1 ? ["bad", "good"] : []),
			transcribe: (fileId) => {
				if (fileId === "bad") {
					// Non-retryable, so the test does not wait out the retries.
					throw Object.assign(
						new Error("ffmpeg is not installed on this worker"),
						{ name: "MediaToolMissing" },
					);
				}
				return { outcome: "ingest", contextId: "context-good" };
			},
		});

		expect(calls.failed).toEqual(["bad"]);
		expect(calls.ingested).toEqual(["context-good"]);
		expect(calls.recorded).toEqual(["good"]);
	}, 60_000);

	it("ends rather than spin when every recording is waiting on a reconnect", async () => {
		const calls = await run({
			list: () => ["r1", "r2"],
			transcribe: () => ({ outcome: "waiting" }),
		});

		expect(calls.lists).toBe(2);
		expect(calls.recorded).toEqual([]);
	}, 60_000);

	it("goes on to the next batch while recordings are being settled", async () => {
		const calls = await run({
			list: (n) => (n <= 2 ? [`r${n}a`, `r${n}b`] : []),
			transcribe: () => ({ outcome: "done" }),
		});

		expect(calls.recorded).toEqual(["r1a", "r1b", "r2a", "r2b"]);
		expect(calls.lists).toBe(3);
	}, 60_000);

	it("looks again when woken while it found nothing", async () => {
		const calls = await run({
			list: async (n, wake) => {
				if (n === 1) {
					await wake();
					return [];
				}
				return n === 2 ? ["late"] : [];
			},
			transcribe: () => ({ outcome: "done" }),
		});

		expect(calls.recorded).toEqual(["late"]);
	}, 60_000);

	it("looks again when woken during a pass that settled nothing, rather than end", async () => {
		const calls = await run({
			list: async (n, wake) => {
				if (n === 2) {
					// A folder read found a recording the reconnect freed.
					await wake();
				}
				return n <= 2 ? ["waiting"] : n === 3 ? ["freed"] : [];
			},
			transcribe: (fileId) =>
				fileId === "waiting"
					? { outcome: "waiting" }
					: { outcome: "done" },
		});

		expect(calls.recorded).toEqual(["freed"]);
		expect(calls.lists).toBe(4);
	}, 60_000);

	it("replays a finished run against the current code", async () => {
		const calls = await run({
			list: async (n, wake) => {
				if (n === 1) {
					await wake();
					return ["good", "bad", "waiting"];
				}
				return [];
			},
			transcribe: (fileId) => {
				if (fileId === "bad") {
					throw new Error("provider down");
				}
				return fileId === "good"
					? { outcome: "ingest", contextId: "context-good" }
					: { outcome: "waiting" };
			},
		});
		const history = await env.client.workflow
			.getHandle(calls.workflowId)
			.fetchHistory();

		await expect(
			Worker.runReplayHistory(
				{ workflowBundle },
				history,
				calls.workflowId,
			),
		).resolves.toBeUndefined();
	}, 120_000);
});
