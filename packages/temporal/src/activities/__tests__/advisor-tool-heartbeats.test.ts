/**
 * The Advisor runs its Slack search and meeting listing through a tool proxy
 * with a 30-second heartbeat timeout (Fizzy #3590). Both activities heartbeat
 * for as long as they run, so a slow answer is not timed out and retried
 * while the first attempt is still working. The Slack search also ends at its
 * own deadline, says so in plain words, and ends as cancelled when the turn is
 * stopped.
 */

import { CancelledFailure } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	contexts: vi.fn(),
	slack: vi.fn(),
	access: vi.fn(),
	meetings: vi.fn(),
}));

vi.mock("@repo/database/prisma/queries/advisor-tool-results", () => ({
	ADVISOR_RESULT_MAX_BYTES: 1024 * 1024,
	advisorToolResultStorage: { write: vi.fn() },
}));
vi.mock("@repo/logs", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@repo/database", () => ({
	db: { projectContext: { findMany: mocks.contexts } },
	hasProjectAccess: mocks.access,
	listMeetingTranscriptsByDate: mocks.meetings,
}));
vi.mock("@repo/integrations/slack", () => ({ executeSlackTool: mocks.slack }));

import { HEARTBEAT_TICK_MS } from "../lib/activity-liveness";
import { listMeetingTranscriptsActivity } from "../project-metadata";
import { searchProjectSlackMessages } from "../search-project-slack-messages";

const owner = { userId: "example-user", organizationId: "example-org" };

/** Longer than the Advisor tool proxy's 30-second heartbeat timeout. */
const SLOW_CALL_MS = 45_000;

/**
 * A call that takes `SLOW_CALL_MS`. The clock is advanced from inside the
 * call, which runs in the activity's context: the fake clock fires the ticker
 * in whatever context advances it, and `heartbeat()` needs the activity's.
 */
function slowCall<T>(value: () => T) {
	return async () => {
		await vi.advanceTimersByTimeAsync(SLOW_CALL_MS);
		return value();
	};
}

/** `MockActivityEnvironment.run`, typed by the activity it runs. */
function runIn<A extends unknown[], R>(
	env: MockActivityEnvironment,
	fn: (...args: A) => Promise<R>,
	...args: A
): Promise<R> {
	return env.run(fn, ...args) as Promise<R>;
}

function environment() {
	const env = new MockActivityEnvironment();
	let heartbeats = 0;
	env.on("heartbeat", () => {
		heartbeats += 1;
	});
	return { env, heartbeats: () => heartbeats };
}

const slackChannel = {
	id: "example-slack-context",
	metadata: {
		provider: "SLACK",
		channelId: "C-example",
		channelName: "example-channel",
	},
};

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	mocks.contexts.mockResolvedValue([slackChannel]);
	mocks.access.mockResolvedValue(true);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("searchProjectSlackMessages", () => {
	it("heartbeats while Slack takes longer than the heartbeat timeout, then returns the answer", async () => {
		mocks.slack.mockImplementation(
			slowCall(() => ({
				messages: [
					{
						id: "1700000000.000100",
						content: "Launch is on Monday",
						from: "Example Person",
						channelId: "C-example",
					},
				],
				count: 1,
			})),
		);
		const { env, heartbeats } = environment();

		const result = await runIn(env, searchProjectSlackMessages, {
			...owner,
			projectId: "example-project",
			query: "launch",
		});

		// One check-in up front, then one per tick while Slack was answering.
		expect(heartbeats()).toBeGreaterThanOrEqual(
			1 + Math.floor(SLOW_CALL_MS / HEARTBEAT_TICK_MS),
		);
		expect(result.errors).toEqual([]);
		expect(result.totalCount).toBe(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("gives Slack a deadline that also ends when the activity is cancelled", async () => {
		mocks.slack.mockResolvedValue({ messages: [], count: 0 });

		await runIn(new MockActivityEnvironment(), searchProjectSlackMessages, {
			...owner,
			projectId: "example-project",
			query: "launch",
		});

		const options = mocks.slack.mock.calls[0]?.[4] as {
			signal?: AbortSignal;
		};
		expect(options.signal).toBeInstanceOf(AbortSignal);
		expect(options.signal?.aborted).toBe(false);
	});

	it("says Slack did not answer in time when the deadline passes", async () => {
		mocks.slack.mockRejectedValue(
			new DOMException(
				"The operation was aborted due to timeout",
				"TimeoutError",
			),
		);

		const result = await runIn(
			new MockActivityEnvironment(),
			searchProjectSlackMessages,
			{ ...owner, projectId: "example-project", query: "launch" },
		);

		expect(result.errors).toEqual([
			"Slack did not answer the search within 60 seconds. Try the search again.",
		]);
		expect(result.messages).toEqual([]);
	});

	it("keeps reporting other failures as before", async () => {
		mocks.slack.mockRejectedValue(
			new Error("Slack API search.messages failed: 500"),
		);

		const result = await runIn(
			new MockActivityEnvironment(),
			searchProjectSlackMessages,
			{ ...owner, projectId: "example-project", query: "launch" },
		);

		expect(result.errors).toEqual([
			"Failed to search Slack messages: Slack API search.messages failed: 500",
		]);
	});

	it("ends as cancelled, not as a search error, when the turn is stopped", async () => {
		const env = new MockActivityEnvironment();
		mocks.slack.mockImplementation(
			(
				_method: string,
				_args: unknown,
				_userId: string,
				_organizationId: string,
				options: { signal: AbortSignal },
			) =>
				new Promise((_resolve, reject) => {
					options.signal.addEventListener("abort", () =>
						reject(options.signal.reason),
					);
					env.cancel();
				}),
		);

		await expect(
			runIn(env, searchProjectSlackMessages, {
				...owner,
				projectId: "example-project",
				query: "launch",
			}),
		).rejects.toBeInstanceOf(CancelledFailure);
	});
});

describe("listMeetingTranscriptsActivity", () => {
	it("heartbeats while the listing takes longer than the heartbeat timeout", async () => {
		mocks.meetings.mockImplementation(
			slowCall(() => ({ items: [], total: 0 })),
		);
		const { env, heartbeats } = environment();

		const result = await runIn(env, listMeetingTranscriptsActivity, {
			...owner,
			projectId: "example-project",
		});

		expect(heartbeats()).toBeGreaterThanOrEqual(
			1 + Math.floor(SLOW_CALL_MS / HEARTBEAT_TICK_MS),
		);

		expect(result.transcriptCount).toBe(0);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stops heartbeating when the listing fails, and surfaces the failure", async () => {
		mocks.meetings.mockRejectedValue(new Error("database unavailable"));

		await expect(
			runIn(
				new MockActivityEnvironment(),
				listMeetingTranscriptsActivity,
				{
					...owner,
					projectId: "example-project",
				},
			),
		).rejects.toThrow("database unavailable");
		expect(vi.getTimerCount()).toBe(0);
	});
});
