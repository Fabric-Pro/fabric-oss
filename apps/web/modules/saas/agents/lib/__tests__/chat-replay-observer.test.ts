import { QueryNotRegisteredError } from "@repo/temporal/temporal-client-errors";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatReplayAuthorizationError } from "../server/chat-event-replay";
import {
	createChatReplayObserver,
	isFatalChatReplayError,
} from "../server/chat-replay-observer";
import { ChatRunAccessError } from "../server/chat-run-control";

const h = vi.hoisted(() => ({
	read: vi.fn(),
	authorize: vi.fn(),
	query: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	readConversationTurnEvents: h.read,
	hasConversationTurnReplayGap: vi.fn().mockResolvedValue(false),
	ChatEventReplayError: class extends Error {},
}));
vi.mock("@repo/observability", () => ({
	metricsTracker: { trackAiLimitSignal: vi.fn() },
}));
vi.mock("../server/chat-run-control", () => ({
	getAuthorizedChatRun: h.authorize,
	ChatRunAccessError: class extends Error {},
}));
const cursor = (sequence = "1") => ({
	turnId: "example-turn",
	runId: "example-run",
	sequence,
});
const event = (sequence = "1") =>
	({
		event: "execution.text_delta",
		data: { text: sequence },
		eventCursor: cursor(sequence),
	}) as const;
function observer() {
	const send = vi.fn();
	const onFailure = vi.fn();
	return {
		send,
		onFailure,
		observer: createChatReplayObserver({
			enabled: true,
			turnId: "example-turn",
			executionId: "orch-example",
			organizationId: "example-org",
			userId: "example-user",
			send,
			onFailure,
			isClosed: () => false,
		}),
	};
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(10000);
	vi.resetAllMocks();
	h.read.mockResolvedValue([]);
	h.query.mockResolvedValue({ version: 1, unavailable: false });
	h.authorize.mockResolvedValue({
		description: { runId: "example-run" },
		handle: { query: h.query },
	});
});
afterEach(() => vi.useRealTimers());
it.each([
	new Error("storage down"),
	new QueryNotRegisteredError("unknown"),
	new Error("query failed"),
])(
	"degrades nonfatal read/query errors and keeps status polling usable: %s",
	async (error) => {
		const run = observer();
		await run.observer.initialize();
		h.read.mockResolvedValue([{ ...event(), cursor: cursor() }]);
		h.query.mockRejectedValue(error);
		await expect(run.observer.beforeState(false)).resolves.toBeUndefined();
		expect(run.send).toHaveBeenCalledWith(
			error instanceof QueryNotRegisteredError
				? { type: "replay_unavailable", reason: "query_not_registered" }
				: { type: "replay_unavailable" },
		);
		expect(run.observer.onExecutionEvent(event("2"))).toBe(false);
		expect(run.onFailure).not.toHaveBeenCalled();
	},
);
it("forwards buffered live output on a gap without duplicating delivered rows", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValueOnce([{ ...event(), cursor: cursor() }]);
	await run.observer.beforeState(false);
	run.observer.onExecutionEvent(event());
	run.observer.onExecutionEvent({ ...event("2"), replayUnavailable: true });
	expect(run.send.mock.calls.map(([e]) => [e.type, e.content])).toEqual([
		["text_delta", "1"],
		["replay_unavailable", undefined],
		["text_delta", "2"],
	]);
});
it("bounds integrity queries and forces a terminal query even without rows", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValue([{ ...event(), cursor: cursor() }]);
	await run.observer.beforeState(false);
	run.observer.onExecutionEvent(event("2"));
	await vi.advanceTimersByTimeAsync(0);
	expect(h.query).toHaveBeenCalledTimes(1);
	h.read.mockResolvedValue([]);
	await run.observer.beforeState(true);
	expect(h.query).toHaveBeenCalledTimes(2);
});
it("degrades a successfully authorized continue-as-new", async () => {
	const run = observer();
	await run.observer.initialize();
	h.authorize.mockResolvedValue({
		description: { runId: "example-next-run" },
	});
	await run.observer.beforeState(false);
	expect(run.send).toHaveBeenCalledWith({ type: "replay_unavailable" });
});
it("keeps access failures fatal", async () => {
	const run = observer();
	await run.observer.initialize();
	h.authorize.mockRejectedValue(new ChatRunAccessError());
	await expect(run.observer.beforeState(false)).rejects.toSatisfy(
		isFatalChatReplayError,
	);
	expect(run.send).not.toHaveBeenCalled();
});
it("bounds pending wakeups and falls back to live", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockReturnValue(new Promise(() => {}));
	for (let i = 1; i <= 200; i++) {
		run.observer.onExecutionEvent(event(String(i)));
	}
	expect(run.send).toHaveBeenCalledTimes(201);
	expect(run.observer.onExecutionEvent(event("201"))).toBe(false);
});

it("detects output from an old worker without a cursor", async () => {
	const run = observer();
	await run.observer.initialize();
	expect(
		run.observer.onExecutionEvent({
			event: "execution.text_delta",
			data: { text: "Legacy prefix" },
		}),
	).toBe(false);
	expect(run.send).toHaveBeenCalledWith({ type: "replay_unavailable" });
});

it("bounds a hanging integrity query so polling can continue", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValue([{ ...event(), cursor: cursor() }]);
	h.query.mockReturnValue(new Promise(() => {}));
	const poll = run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(1000);
	await poll;
	expect(run.send).toHaveBeenCalledWith({ type: "replay_unavailable" });
});
it("disables replay without a turn or physical run", async () => {
	h.authorize.mockResolvedValue({ description: {}, handle: {} });
	const run = observer();
	await run.observer.initialize();
	expect(run.send).toHaveBeenCalledWith({ type: "replay_unavailable" });
});
it("does not drain after fallback when a delayed journal read resolves", async () => {
	let release = (_rows: unknown[]) => {};
	h.read.mockReturnValue(
		new Promise((resolve) => {
			release = resolve;
		}),
	);
	const run = observer();
	await run.observer.initialize();
	const poll = run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(0);
	run.observer.onExecutionEvent({ ...event(), replayUnavailable: true });
	release([{ ...event(), cursor: cursor() }]);
	await poll;
	expect(run.send.mock.calls.map(([e]) => e.type)).toEqual([
		"replay_unavailable",
		"text_delta",
	]);
});

it("disables replay when the workflow reports an incomplete journal", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValue([{ ...event(), cursor: cursor() }]);
	h.query.mockResolvedValue({ version: 1, unavailable: true });
	await run.observer.beforeState(false);
	expect(run.send).toHaveBeenCalledExactlyOnceWith({
		type: "replay_unavailable",
	});
});
it("does not forward a delayed Redis notification for a row already delivered before fallback", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValue([{ ...event(), cursor: cursor() }]);
	await run.observer.beforeState(false);
	run.observer.onExecutionEvent({ ...event("2"), replayUnavailable: true });
	expect(run.observer.onExecutionEvent(event())).toBe(true);
	expect(run.observer.onExecutionEvent(event("3"))).toBe(false);
});

it.each(["initialize", "recheck"])(
	"keeps live output open after temporary authorization error at %s",
	async (phase) => {
		const run = observer();
		if (phase === "recheck") {
			await run.observer.initialize();
		}
		h.authorize.mockRejectedValue(new Error("Temporary database failure"));
		if (phase === "initialize") {
			await expect(run.observer.initialize()).resolves.toBeNull();
		} else {
			await expect(
				run.observer.beforeState(false),
			).resolves.toBeUndefined();
		}
		expect(run.send).toHaveBeenCalledExactlyOnceWith({
			type: "replay_unavailable",
		});
		expect(run.observer.onExecutionEvent(event("2"))).toBe(false);
		expect(run.onFailure).not.toHaveBeenCalled();
	},
);
it.each([
	new ChatRunAccessError(),
	new ChatReplayAuthorizationError(new ChatRunAccessError()),
])(
	"keeps definite direct or wrapped denial fatal at initialization: %s",
	async (error) => {
		const run = observer();
		h.authorize.mockRejectedValue(error);
		await expect(run.observer.initialize()).rejects.toBe(error);
		expect(isFatalChatReplayError(error)).toBe(true);
		expect(run.send).not.toHaveBeenCalled();
	},
);

it("delivers initial text immediately after a status poll and batches later tokens", async () => {
	const run = observer();
	await run.observer.initialize();
	await run.observer.beforeState(false);
	h.read.mockResolvedValueOnce([{ ...event(), cursor: cursor() }]);
	run.observer.onExecutionEvent(event());
	await vi.advanceTimersByTimeAsync(0);
	expect(run.send.mock.calls.map(([e]) => e.content)).toEqual(["1"]);
	h.read.mockResolvedValueOnce([{ ...event("2"), cursor: cursor("2") }]);
	run.observer.onExecutionEvent(event("2"));
	await vi.advanceTimersByTimeAsync(100);
	expect(h.read).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(50);
	expect(run.send.mock.calls.map(([e]) => e.content)).toEqual(["1", "2"]);
});

it("streams committed words in small batches between status polls without idle reads", async () => {
	const run = observer();
	await run.observer.initialize();
	await run.observer.beforeState(false);
	h.read.mockResolvedValueOnce([{ ...event(), cursor: cursor() }]);
	for (let i = 1; i <= 4; i++) {
		run.observer.onExecutionEvent(event(String(i)));
	}
	await vi.advanceTimersByTimeAsync(180);
	expect(run.send).toHaveBeenCalledWith({
		type: "text_delta",
		content: "1",
		eventCursor: cursor(),
	});
	expect(h.read).toHaveBeenCalledTimes(2);
	h.read.mockResolvedValueOnce(
		["2", "3", "4"].map((i) => ({ ...event(i), cursor: cursor(i) })),
	);
	run.observer.onExecutionEvent(event("4"));
	await vi.advanceTimersByTimeAsync(180);
	expect(run.send.mock.calls.map(([e]) => e.content)).toEqual([
		"1",
		"2",
		"3",
		"4",
	]);
	await vi.advanceTimersByTimeAsync(2000);
	expect(h.read).toHaveBeenCalledTimes(3);
});
it("schedules a trailing text notification received while reading the journal", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read
		.mockImplementationOnce(async () => {
			run.observer.onExecutionEvent(event("2"));
			return [{ ...event(), cursor: cursor() }];
		})
		.mockResolvedValueOnce([{ ...event("2"), cursor: cursor("2") }]);
	run.observer.onExecutionEvent(event());
	await vi.advanceTimersByTimeAsync(250);
	expect(run.send.mock.calls.map(([e]) => e.content)).toEqual(["1", "2"]);
});

it("follows committed text without waiting for workflow status when notifications are absent", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read
		.mockResolvedValueOnce([{ ...event(), cursor: cursor() }])
		.mockResolvedValueOnce([{ ...event("2"), cursor: cursor("2") }]);
	await run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(149);
	expect(h.read).toHaveBeenCalledTimes(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(run.send.mock.calls.map(([e]) => e.content)).toEqual(["1", "2"]);
	expect(h.read).toHaveBeenLastCalledWith(
		expect.objectContaining({ after: cursor() }),
	);
	await vi.advanceTimersByTimeAsync(2000);
	expect(h.read).toHaveBeenCalledTimes(3);
	expect(h.query).toHaveBeenCalledTimes(2);
});
it("cancels unattended text reads when the turn completes", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValueOnce([{ ...event(), cursor: cursor() }]);
	await run.observer.beforeState(false);
	await run.observer.beforeState(true);
	await vi.advanceTimersByTimeAsync(1000);
	expect(h.read).toHaveBeenCalledTimes(2);
	expect(vi.getTimerCount()).toBe(0);
});
it("streams between polls without Redis and backs off after output stops", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValueOnce([
		{
			event: "execution.iteration_start",
			data: { iteration: 1 },
			cursor: cursor(),
		},
	]);
	await run.observer.beforeState(false);
	for (const i of ["2", "3"]) {
		// Commit each row before the next read, whether triggered by
		// the text timer or the status poll.
		h.read.mockResolvedValueOnce([{ ...event(i), cursor: cursor(i) }]);
		await vi.advanceTimersByTimeAsync(200);
		await run.observer.beforeState(false);
		expect(run.send).toHaveBeenLastCalledWith({
			type: "text_delta",
			content: i,
			eventCursor: cursor(i),
		});
	}
	await vi.advanceTimersByTimeAsync(1500);
	// Three rows plus one empty trailing read, then no idle timer.
	expect(h.read).toHaveBeenCalledTimes(4);
	await run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(200);
	await run.observer.beforeState(false);
	expect(h.read).toHaveBeenCalledTimes(5);
	expect(h.query).toHaveBeenCalledTimes(3);
});

it("requires a fresh integrity check when a live query was already running at completion", async () => {
	const run = observer();
	await run.observer.initialize();
	let release!: (value: unknown) => void;
	h.read.mockResolvedValueOnce([{ ...event(), cursor: cursor() }]);
	h.query
		.mockReturnValueOnce(
			new Promise((resolve) => {
				release = resolve;
			}),
		)
		.mockResolvedValueOnce({ version: 1, unavailable: true });
	run.observer.onExecutionEvent(event());
	await vi.advanceTimersByTimeAsync(0);
	expect(h.query).toHaveBeenCalledTimes(1);
	const terminal = run.observer.beforeState(true);
	release({ version: 1, unavailable: false });
	await terminal;
	expect(run.send).toHaveBeenLastCalledWith({ type: "replay_unavailable" });
});

it("does not re-read a row when notified during a status poll that includes it", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockImplementationOnce(async () => {
		run.observer.onExecutionEvent(event());
		return [{ ...event(), cursor: cursor() }];
	});
	await run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(300);
	expect(h.read).toHaveBeenCalledTimes(1);
});

it("catches a fast answer starting just after an empty poll without Redis", async () => {
	const run = observer();
	await run.observer.initialize();
	await run.observer.beforeState(false);
	h.read.mockResolvedValueOnce([
		{
			event: "execution.iteration_start",
			data: { iteration: 1 },
			cursor: cursor(),
		},
	]);
	await vi.advanceTimersByTimeAsync(200);
	await run.observer.beforeState(false);
	expect(run.send).toHaveBeenLastCalledWith(
		expect.objectContaining({ type: "text_start" }),
	);
	await vi.advanceTimersByTimeAsync(200);
	h.read.mockResolvedValueOnce([{ ...event("2"), cursor: cursor("2") }]);
	await run.observer.beforeState(false);
	expect(run.send).toHaveBeenLastCalledWith(
		expect.objectContaining({ type: "text_delta", content: "2" }),
	);
	expect(h.query).toHaveBeenCalledTimes(2);
});

it("keeps checking during a short model delay and backs off when idle", async () => {
	const run = observer();
	await run.observer.initialize();
	h.read.mockResolvedValueOnce([
		{
			event: "execution.iteration_start",
			data: { iteration: 1 },
			cursor: cursor(),
		},
	]);
	await run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(1200);
	await run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(200);
	await run.observer.beforeState(false);
	expect(h.read).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(5000);
	await run.observer.beforeState(false);
	await vi.advanceTimersByTimeAsync(200);
	await run.observer.beforeState(false);
	expect(h.read).toHaveBeenCalledTimes(4);
	expect(h.query).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
});
