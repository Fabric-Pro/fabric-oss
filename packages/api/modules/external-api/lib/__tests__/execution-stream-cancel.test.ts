import { getTemporalClient } from "@repo/temporal";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { subscribers } = vi.hoisted(() => ({
	subscribers: [] as Array<{
		on: ReturnType<typeof vi.fn>;
		subscribe: ReturnType<typeof vi.fn>;
		disconnect: ReturnType<typeof vi.fn>;
	}>,
}));

vi.mock("ioredis", () => ({
	default: class {
		on = vi.fn();
		connect = vi.fn(async () => undefined);
		subscribe = vi.fn(async () => 1);
		unsubscribe = vi.fn(async () => 0);
		disconnect = vi.fn();
		constructor() {
			subscribers.push(this);
		}
	},
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn(async () => ({
		workflow: {
			getHandle: () => ({
				describe: async () => ({ status: { name: "RUNNING" } }),
				query: async () => [],
			}),
		},
	})),
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import { createExecutionEventStream } from "../execution-stream";

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
// Drains pending promise callbacks without registering a timeout of its own.
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred<T>() {
	let resolve: (value: T) => void = () => {};
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function useWorkflowHandle(handle: {
	describe: () => Promise<unknown>;
	query: () => Promise<unknown>;
}) {
	vi.mocked(getTemporalClient).mockResolvedValueOnce({
		workflow: { getHandle: () => handle },
	} as unknown as Awaited<ReturnType<typeof getTemporalClient>>);
}

describe("createExecutionEventStream cancellation", () => {
	beforeEach(() => {
		subscribers.length = 0;
		vi.stubEnv("CACHE_HOST", "localhost");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("releases the subscriber and next poll when the client leaves", async () => {
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");

		const stream = createExecutionEventStream("exec-1", "wf-1");
		await vi.waitFor(() =>
			expect(subscribers[0]?.subscribe).toHaveBeenCalled(),
		);
		await settle();
		expect(subscribers[0].disconnect).not.toHaveBeenCalled();
		const pollCall = setTimeoutSpy.mock.calls.findIndex(
			([, delay]) => delay === 200,
		);
		const pollTimer = setTimeoutSpy.mock.results[pollCall]?.value;
		expect(pollTimer).toBeDefined();

		await stream.cancel();

		expect(subscribers[0].disconnect).toHaveBeenCalled();
		expect(clearTimeoutSpy).toHaveBeenCalledWith(pollTimer);
	});

	it("opens no subscriber when the client leaves while Redis is loading", async () => {
		const stream = createExecutionEventStream("exec-1", "wf-1");
		await stream.cancel();
		await settle();

		expect(subscribers).toHaveLength(0);
	});

	it("leaves no subscriber connected after a HEAD request", async () => {
		const app = new Hono();
		let streams = 0;
		app.get("/stream", () => {
			streams++;
			return new Response(createExecutionEventStream("exec-1", "wf-1"));
		});

		const response = await app.request("/stream", { method: "HEAD" });
		await settle();

		expect(response.status).toBe(200);
		expect(streams).toBe(1);
		for (const subscriber of subscribers) {
			expect(subscriber.disconnect).toHaveBeenCalled();
		}
	});

	it("disconnects the subscriber when the Temporal client is unavailable", async () => {
		const failure = new Error("Temporal unavailable");
		vi.mocked(getTemporalClient).mockRejectedValueOnce(failure);

		const stream = createExecutionEventStream("exec-1", "wf-1");

		await expect(stream.getReader().read()).rejects.toBe(failure);
		expect(subscribers[0].subscribe).toHaveBeenCalled();
		expect(subscribers[0].disconnect).toHaveBeenCalled();

		// A message already in flight is dropped before it is encoded.
		const onMessage = subscribers[0].on.mock.calls.find(
			([name]) => name === "message",
		)?.[1];
		const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode");
		onMessage("execution:exec-1", JSON.stringify({ event: "late" }));
		expect(encodeSpy).not.toHaveBeenCalled();
	});

	it("starts no timer when the client leaves while describe() is pending", async () => {
		const description = deferred<{ status: { name: string } }>();
		const describeWorkflow = vi.fn(() => description.promise);
		const query = vi.fn(async () => []);
		useWorkflowHandle({ describe: describeWorkflow, query });

		const stream = createExecutionEventStream("exec-1", "wf-1");
		await vi.waitFor(() => expect(describeWorkflow).toHaveBeenCalled());
		await stream.cancel();
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		description.resolve({ status: { name: "COMPLETED" } });
		await flush();

		expect(query).toHaveBeenCalled();
		expect(setTimeoutSpy).not.toHaveBeenCalled();
	});

	it("starts no timer when the client leaves while query() is pending", async () => {
		const events = deferred<[]>();
		const query = vi.fn(() => events.promise);
		useWorkflowHandle({
			describe: async () => ({ status: { name: "COMPLETED" } }),
			query,
		});

		const stream = createExecutionEventStream("exec-1", "wf-1");
		await vi.waitFor(() => expect(query).toHaveBeenCalled());
		await stream.cancel();
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		events.resolve([]);
		await flush();

		expect(setTimeoutSpy).not.toHaveBeenCalled();
	});
});
