import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { subscribers, findUnique } = vi.hoisted(() => ({
	subscribers: [] as Array<{
		subscribe: ReturnType<typeof vi.fn>;
		disconnect: ReturnType<typeof vi.fn>;
	}>,
	findUnique: vi.fn(),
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

vi.mock("@repo/database", () => ({
	db: { weaveExecution: { findUnique } },
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn(async () => {
		throw new Error("Temporal is not used by these tests");
	}),
}));

import { createWeaveExecutionStream } from "../stream-execution";

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("createWeaveExecutionStream cancellation", () => {
	beforeEach(() => {
		subscribers.length = 0;
		findUnique.mockReset();
		vi.stubEnv("CACHE_HOST", "localhost");
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("releases the subscriber, keepalive and next poll when the client leaves", async () => {
		// A missing or terminal execution would make the first poll close the
		// stream itself.
		findUnique.mockResolvedValue({
			status: "RUNNING",
			currentStep: 0,
			error: null,
			checkboxes: [],
			artifacts: null,
		});
		const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
		const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");
		const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
		const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");

		const stream = createWeaveExecutionStream("exec-1", "wf-1");
		await vi.waitFor(() =>
			expect(subscribers[0]?.subscribe).toHaveBeenCalled(),
		);
		await settle();
		expect(findUnique).toHaveBeenCalled();
		expect(subscribers[0].disconnect).not.toHaveBeenCalled();
		const keepaliveCall = setIntervalSpy.mock.calls.findIndex(
			([, delay]) => delay === 25_000,
		);
		const keepalive = setIntervalSpy.mock.results[keepaliveCall]?.value;
		expect(keepalive).toBeDefined();
		const pollCall = setTimeoutSpy.mock.calls.findIndex(
			([, delay]) => delay === 1500,
		);
		const pollTimer = setTimeoutSpy.mock.results[pollCall]?.value;
		expect(pollTimer).toBeDefined();

		await stream.cancel();

		expect(subscribers[0].disconnect).toHaveBeenCalled();
		expect(clearIntervalSpy).toHaveBeenCalledWith(keepalive);
		expect(clearTimeoutSpy).toHaveBeenCalledWith(pollTimer);
	});

	it("opens no subscriber when the client leaves while Redis is loading", async () => {
		const stream = createWeaveExecutionStream("exec-1", "wf-1");
		await stream.cancel();
		await settle();

		expect(subscribers).toHaveLength(0);
	});

	it("starts no keepalive when the client leaves during the replay", async () => {
		let finishReplay: (value: null) => void = () => {};
		findUnique.mockReturnValue(
			new Promise<null>((resolve) => {
				finishReplay = resolve;
			}),
		);
		const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

		const stream = createWeaveExecutionStream("exec-1", "wf-1", "7");
		await stream.cancel();
		finishReplay(null);
		await settle();

		expect(findUnique).toHaveBeenCalled();
		expect(setIntervalSpy).not.toHaveBeenCalled();
		expect(subscribers).toHaveLength(0);
	});
});
