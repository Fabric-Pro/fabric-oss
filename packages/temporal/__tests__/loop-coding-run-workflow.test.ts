import { resolve } from "node:path";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { bundleWorkflowCode, Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let bundle: Awaited<ReturnType<typeof bundleWorkflowCode>>;
let env: TestWorkflowEnvironment;
beforeAll(async () => {
	bundle = await bundleWorkflowCode({
		workflowsPath: resolve(
			import.meta.dirname,
			"../src/workflows/loop-coding-run-workflow.ts",
		),
	});
	env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);
afterAll(async () => {
	await env?.teardown();
});

type Summary = {
	itemId: string;
	state: string;
	revision: number;
	checkpointId: string | null;
	hasPr: boolean;
	terminal: boolean;
	deliveryPending?: boolean;
};
const summary = (over: Partial<Summary> = {}): Summary => ({
	itemId: "item-1",
	state: "planned",
	revision: 1,
	checkpointId: null,
	hasPr: false,
	terminal: false,
	...over,
});

const SHORT: Record<string, string> = {
	markLoopRunStarting: "start",
	submitLoopItem: "submit",
	readLoopItem: "read",
	answerLoopCheckpoint: "answer",
	settleLoopDecision: "settle",
	cancelLoopItem: "cancel",
	recordLoopCancellationUnknown: "unknown",
	recordLoopPollError: "pollError",
	failLoopRun: "fail",
};

function fakes(over: Record<string, (...args: never[]) => unknown> = {}) {
	const calls: Array<{ name: string; input: unknown }> = [];
	const record =
		(name: string, fn: (input: never) => unknown = async () => undefined) =>
		async (input: never) => {
			calls.push({ name, input });
			return fn(input);
		};
	const activities = {
		markLoopRunStarting: record("start"),
		submitLoopItem: record("submit", async () => summary()),
		readLoopItem: record("read", async () =>
			summary({
				state: "done",
				revision: 5,
				terminal: true,
				hasPr: true,
			}),
		),
		answerLoopCheckpoint: record("answer", async () => ({
			outcome: "sent",
		})),
		settleLoopDecision: record("settle", async () => "refused"),
		cancelLoopItem: record("cancel", async () => ({ result: "cancelled" })),
		recordLoopCancellationUnknown: record("unknown"),
		recordLoopPollError: record("pollError"),
		failLoopRun: record("fail"),
		...Object.fromEntries(
			Object.entries(over).map(([name, fn]) => [
				name,
				record(SHORT[name] ?? name, fn as never),
			]),
		),
	};
	return { activities, calls };
}

let queue = 0;
async function run(
	activities: Record<string, unknown>,
	drive?: (handle: {
		signal: (name: string, arg?: unknown) => Promise<void>;
	}) => Promise<void>,
	inputOver: Record<string, unknown> = {},
) {
	const taskQueue = `loop-${++queue}`;
	const worker = await Worker.create({
		connection: env.nativeConnection,
		workflowBundle: bundle,
		taskQueue,
		activities,
	});
	const now = await env.currentTimeMs();
	return worker.runUntil(async () => {
		const handle = await env.client.workflow.start(
			"loopCodingRunWorkflow",
			{
				taskQueue,
				workflowId: `wf-${queue}`,
				args: [
					{
						codingRunId: "run-1",
						organizationId: "example-org",
						projectId: "p",
						storyId: "s",
						userId: "u",
						gates: ["plan"],
						deadlineMs: now + 14 * 86_400_000,
						maxDays: 14,
						...inputOver,
						...(typeof inputOver.deadlineOffsetMs === "number"
							? { deadlineMs: now + inputOver.deadlineOffsetMs }
							: {}),
					},
				],
			},
		);
		if (drive) {
			await drive({
				signal: (name, arg) =>
					arg === undefined
						? handle.signal(name)
						: handle.signal(name, arg as never),
			});
		}
		return handle.result();
	});
}

describe("loopCodingRunWorkflow", () => {
	it("submits once, then reads until the item is done", async () => {
		const { activities, calls } = fakes();
		const result = await run(activities);
		expect(result).toEqual({ codingRunId: "run-1", result: "completed" });
		expect(calls.map((c) => c.name)).toEqual(["start", "submit", "read"]);
		expect(calls[1]?.input).toMatchObject({ gates: ["plan"] });
	});

	it("fails a finished item after two additional reads without delivery proof", async () => {
		const { activities, calls } = fakes({
			readLoopItem: async () =>
				summary({
					state: "done",
					terminal: true,
					deliveryPending: true,
				}),
		});
		expect(await run(activities)).toMatchObject({ result: "failed" });
		expect(calls.map((c) => c.name)).toEqual([
			"start",
			"submit",
			"read",
			"read",
			"read",
			"fail",
		]);
	});

	it("accepts delivery proof that arrives on the next read", async () => {
		let pending = true;
		const { activities } = fakes({
			readLoopItem: async () => {
				const deliveryPending = pending;
				pending = false;
				return summary({
					state: "done",
					terminal: true,
					deliveryPending,
				});
			},
		});
		expect(await run(activities)).toMatchObject({ result: "completed" });
	});

	it("fails the run when the submit is refused", async () => {
		const { activities, calls } = fakes({
			submitLoopItem: async () => {
				throw ApplicationFailure.nonRetryable("too many criteria", "X");
			},
		});
		expect(await run(activities)).toMatchObject({ result: "failed" });
		expect(calls.find((c) => c.name === "fail")?.input).toMatchObject({
			lastError: expect.stringContaining("too many criteria"),
		});
		expect(calls.some((c) => c.name === "unknown")).toBe(false);
	});

	it("sends a submit that got no answer to recovery, never to a free story", async () => {
		const { activities, calls } = fakes({
			submitLoopItem: async () => {
				throw ApplicationFailure.retryable(
					"socket hang up",
					"NetworkError",
				);
			},
		});
		expect(await run(activities)).toMatchObject({ result: "recovery" });
		expect(calls.some((c) => c.name === "fail")).toBe(false);
		expect(calls.some((c) => c.name === "unknown")).toBe(true);
	});

	it("waits at a checkpoint, answers a decision, then finishes", async () => {
		let answered = false;
		const { activities, calls } = fakes({
			answerLoopCheckpoint: async () => {
				answered = true;
				return { outcome: "sent" };
			},
			readLoopItem: async () =>
				answered
					? summary({ state: "done", revision: 9, terminal: true })
					: summary({ checkpointId: "cp-1", revision: 2 }),
		});
		const result = await run(activities, async (h) => {
			await h.signal("loopDecision", { decisionId: "d-1" });
			await h.signal("loopNudge");
		});
		expect(result).toMatchObject({ result: "completed" });
		const answer = calls.find((c) => c.name === "answer");
		expect(answer?.input).toMatchObject({
			codingRunId: "run-1",
			decisionId: "d-1",
		});
		// The decision's text never enters the workflow: only its id.
		expect(JSON.stringify(answer?.input)).not.toContain("note");
	});

	it("settles a decision whose answer never got through, and reads again", async () => {
		let reads = 0;
		const { activities, calls } = fakes({
			answerLoopCheckpoint: async () => {
				throw ApplicationFailure.nonRetryable("boom", "NetworkError");
			},
			readLoopItem: async () => {
				reads += 1;
				return reads < 3
					? summary({ checkpointId: "cp-1" })
					: summary({ state: "done", terminal: true });
			},
		});
		await run(activities, async (h) => {
			await h.signal("loopDecision", { decisionId: "d-2" });
		});
		expect(calls.find((c) => c.name === "settle")?.input).toMatchObject({
			decisionId: "d-2",
			outcome: "refused",
		});
	});

	it("cancels on a person's request", async () => {
		const { activities, calls } = fakes({
			readLoopItem: async () => summary(),
		});
		const result = await run(activities, async (h) => {
			await h.signal("cancelCodingRun");
		});
		expect(result).toMatchObject({ result: "cancelled" });
		expect(calls.find((c) => c.name === "cancel")?.input).toMatchObject({
			outcome: { status: "CANCELLED" },
		});
	});

	it("never submits when the cancel arrives while the run is starting", async () => {
		let release: () => void = () => {};
		const started = new Promise<void>((r) => {
			release = r;
		});
		const { activities, calls } = fakes({
			markLoopRunStarting: async () => {
				await started;
			},
		});
		const result = await run(activities, async (h) => {
			await h.signal("cancelCodingRun");
			release();
		});
		expect(result).toMatchObject({ result: "cancelled" });
		expect(calls.some((c) => c.name === "submit")).toBe(false);
		expect(calls.find((c) => c.name === "cancel")?.input).toMatchObject({
			outcome: { status: "CANCELLED" },
		});
	});

	it("sends a cancel that couldn't be confirmed to recovery", async () => {
		const { activities, calls } = fakes({
			readLoopItem: async () => summary(),
			cancelLoopItem: async () => {
				throw ApplicationFailure.nonRetryable("503", "NetworkError");
			},
		});
		const result = await run(activities, async (h) => {
			await h.signal("cancelCodingRun");
		});
		expect(result).toMatchObject({ result: "recovery" });
		expect(calls.some((c) => c.name === "unknown")).toBe(true);
	});

	it("keeps watching when the Loop refuses a cancel because it is finishing", async () => {
		let reads = 0;
		let submitted: () => void = () => {};
		const afterSubmit = new Promise<void>((r) => {
			submitted = r;
		});
		const { activities } = fakes({
			submitLoopItem: async () => {
				submitted();
				return summary();
			},
			readLoopItem: async () => {
				reads += 1;
				return reads < 3
					? summary({ state: "reviewing" })
					: summary({ state: "done", terminal: true });
			},
			cancelLoopItem: async () => ({
				result: "refused",
				summary: summary({ state: "reviewing" }),
			}),
		});
		const result = await run(activities, async (h) => {
			await afterSubmit;
			await h.signal("cancelCodingRun");
		});
		expect(result).toMatchObject({ result: "completed" });
	});

	it("fails the run through a cancel at the deadline", async () => {
		const { activities, calls } = fakes({
			readLoopItem: async () => summary(),
		});
		const result = await run(activities, undefined, {
			deadlineOffsetMs: 90_000,
			maxDays: 1,
		});
		expect(result).toMatchObject({ result: "failed" });
		expect(calls.find((c) => c.name === "cancel")?.input).toMatchObject({
			outcome: {
				status: "FAILED",
				lastError: "The Loop run took longer than 1 days",
			},
		});
	});

	it("goes on watching an unreachable item, and logs read errors with rising ids", async () => {
		let reads = 0;
		const { activities, calls } = fakes({
			readLoopItem: async () => {
				reads += 1;
				if (reads === 1) {
					return { unreachable: true };
				}
				if (reads < 4) {
					throw ApplicationFailure.nonRetryable("x", "NetworkError");
				}
				return summary({ state: "done", terminal: true });
			},
		});
		expect(await run(activities)).toMatchObject({ result: "completed" });
		const ns = calls
			.filter((c) => c.name === "pollError")
			.map((c) => (c.input as { n: number }).n);
		expect(ns).toEqual([1, 2]);
	});

	it("continues as new after 200 reads, carrying the deadline and its state", async () => {
		let reads = 0;
		const { activities, calls } = fakes({
			readLoopItem: async () => {
				reads += 1;
				return reads > 205
					? summary({ state: "done", terminal: true })
					: summary();
			},
		});
		expect(await run(activities)).toMatchObject({ result: "completed" });
		expect(calls.filter((c) => c.name === "submit")).toHaveLength(1);
	}, 60_000);

	it("ends at once when a retried submit finds the item already finished", async () => {
		const { activities, calls } = fakes({
			submitLoopItem: async () =>
				summary({ state: "done", revision: 6, terminal: true }),
		});
		expect(await run(activities)).toMatchObject({ result: "completed" });
		expect(calls.some((c) => c.name === "read")).toBe(false);
	});

	it("lets a cancel and a decision arrive together: the cancel wins and nothing is sent", async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let entered: () => void = () => {};
		const reading = new Promise<void>((r) => {
			entered = r;
		});
		const { activities, calls } = fakes({
			readLoopItem: async () => {
				entered();
				await held;
				return summary({ checkpointId: "cp-1" });
			},
		});
		const result = await run(activities, async (h) => {
			await reading;
			await h.signal("loopDecision", { decisionId: "d-1" });
			await h.signal("cancelCodingRun");
			release();
		});
		expect(result).toMatchObject({ result: "cancelled" });
		expect(calls.some((c) => c.name === "answer")).toBe(false);
	});

	it("cancels the item when the cancel arrives during the submit", async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let entered: () => void = () => {};
		const submitting = new Promise<void>((r) => {
			entered = r;
		});
		const { activities, calls } = fakes({
			submitLoopItem: async () => {
				entered();
				await held;
				return summary();
			},
		});
		const result = await run(activities, async (h) => {
			await submitting;
			await h.signal("cancelCodingRun");
			release();
		});
		expect(result).toMatchObject({ result: "cancelled" });
		expect(calls.filter((c) => c.name === "submit")).toHaveLength(1);
		expect(calls.some((c) => c.name === "read")).toBe(false);
		expect(calls.find((c) => c.name === "cancel")?.input).toMatchObject({
			outcome: { status: "CANCELLED" },
		});
	});

	it("reads again at once for a nudge that arrives during a read", async () => {
		let reads = 0;
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let entered: () => void = () => {};
		const reading = new Promise<void>((r) => {
			entered = r;
		});
		let firstEnded = 0;
		let secondStarted = 0;
		const { activities } = fakes({
			readLoopItem: async () => {
				reads += 1;
				if (reads === 1) {
					entered();
					await held;
					firstEnded = await env.currentTimeMs();
					return summary({ state: "building" });
				}
				secondStarted = await env.currentTimeMs();
				return summary({ state: "done", terminal: true });
			},
		});
		await run(activities, async (h) => {
			await reading;
			await h.signal("loopNudge");
			release();
		});
		expect(reads).toBe(2);
		// Without the nudge the second read waits the 30-second interval.
		expect(secondStarted - firstEnded).toBeLessThan(30_000);
	});

	it("records recovery if proof settlement fails after a refused cancellation", async () => {
		const pending = summary({
			state: "done",
			terminal: true,
			deliveryPending: true,
		});
		const { activities, calls } = fakes({
			cancelLoopItem: async () => ({
				result: "refused",
				summary: pending,
			}),
			readLoopItem: async () => pending,
			failLoopRun: async () => {
				throw ApplicationFailure.nonRetryable("DB unavailable", "X");
			},
		});
		const result = await run(activities, undefined, {
			resume: {
				itemId: "item-1",
				revision: 3,
				nudged: false,
				pollErrors: 0,
				waitingForPerson: false,
				finishing: false,
				pendingDecisionIds: [],
				cancelRequested: true,
			},
		});
		expect(result).toMatchObject({ result: "recovery" });
		expect(calls.at(-1)?.name).toBe("unknown");
	});
	it("sends the deadline's cancel again after the Loop refused it while finishing, one interval later", async () => {
		const at: number[] = [];
		const { activities, calls } = fakes({
			readLoopItem: async () => summary({ state: "reviewing" }),
			cancelLoopItem: async () => {
				at.push(await env.currentTimeMs());
				return at.length < 3
					? {
							result: "refused",
							summary: summary({ state: "reviewing" }),
						}
					: { result: "cancelled" };
			},
		});
		const result = await run(activities, undefined, {
			deadlineOffsetMs: 90_000,
			maxDays: 1,
		});
		expect(result).toMatchObject({ result: "failed" });
		const outcomes = calls
			.filter((c) => c.name === "cancel")
			.map((c) => (c.input as { outcome: { status: string } }).outcome);
		expect(outcomes).toHaveLength(3);
		expect(outcomes.every((o) => o.status === "FAILED")).toBe(true);
		// Never straight away: each retry waits the building interval.
		expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(30_000);
		expect((at[2] ?? 0) - (at[1] ?? 0)).toBeGreaterThanOrEqual(30_000);
	});

	it.each([
		[
			"a decision",
			{ pendingDecisionIds: ["d-9"], cancelRequested: false },
			"answer",
		],
		[
			"a cancel",
			{ pendingDecisionIds: [], cancelRequested: true },
			"cancel",
		],
	])(
		"acts first on %s carried through continue-as-new, never submitting again",
		async (_name, carried, first) => {
			const { activities, calls } = fakes();
			await run(activities, undefined, {
				resume: {
					itemId: "item-1",
					revision: 3,
					nudged: false,
					pollErrors: 4,
					waitingForPerson: true,
					finishing: false,
					...carried,
				},
			});
			expect(calls[0]?.name).toBe(first);
			expect(calls.some((c) => c.name === "submit")).toBe(false);
			expect(calls.some((c) => c.name === "start")).toBe(false);
		},
	);
});

it("resumes an active workflow on a replacement worker without another submission", async () => {
	const taskQueue = "loop-restart";
	let notify!: () => void;
	const read = new Promise<void>((resolve) => {
		notify = resolve;
	});
	const first = fakes({
		readLoopItem: async () => {
			notify();
			return summary({ revision: 2 });
		},
	});
	const make = (activities: Record<string, unknown>) =>
		Worker.create({
			maxCachedWorkflows: 0,
			connection: env.nativeConnection,
			workflowBundle: bundle,
			taskQueue,
			activities,
		});
	const worker = await make(first.activities);
	const deadlineMs = (await env.currentTimeMs()) + 86_400_000;
	const handle = await env.client.workflow.start("loopCodingRunWorkflow", {
		taskQueue,
		workflowId: "loop-worker-restart",
		args: [
			{
				codingRunId: "run-1",
				organizationId: "o",
				projectId: "p",
				storyId: "s",
				userId: "u",
				gates: [],
				deadlineMs,
				maxDays: 1,
			},
		],
	});
	await worker.runUntil(async () => {
		await read;
		await handle.query("codingRunStatus");
	});
	const next = fakes();
	expect(
		await (await make(next.activities)).runUntil(async () => {
			await handle.signal("loopNudge");
			return handle.result();
		}),
	).toMatchObject({ result: "completed" });
	expect(
		[...first.calls, ...next.calls].filter((c) => c.name === "submit"),
	).toHaveLength(1);
	expect(next.calls.map((c) => c.name)).toContain("read");
	expect(next.calls.map((c) => c.name)).not.toContain("start");
}, 60000);
