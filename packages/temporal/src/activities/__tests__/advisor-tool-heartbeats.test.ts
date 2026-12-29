/**
 * The Advisor runs its built-in read tools through a proxy with a 30-second
 * heartbeat timeout (Fizzy #3590). Each of them heartbeats for as long as it
 * runs, with or without a chat turn, so a slow answer is not timed out and
 * retried while the first attempt is still working. A function another
 * activity calls inline does not heartbeat on that activity's behalf. The
 * Slack search also ends at its own deadline and says so in plain words, and
 * the Slack search and meeting listing end as cancelled when the turn is
 * stopped.
 */

import { CancelledFailure } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	write: vi.fn(),
	contexts: vi.fn(),
	chunks: vi.fn(),
	filter: vi.fn(),

	access: vi.fn(),
	meetings: vi.fn(),
	project: vi.fn(),
	workspace: vi.fn(),
	slack: vi.fn(),
	teams: vi.fn(),
	extract: vi.fn(),
}));

vi.mock("@repo/database/prisma/queries/advisor-tool-results", () => ({
	ADVISOR_RESULT_MAX_BYTES: 1024 * 1024,
	advisorToolResultStorage: { write: mocks.write },
}));
vi.mock("@repo/logs", () => ({ logger: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@repo/database", () => ({
	db: {
		projectContext: { findMany: mocks.contexts },
		workspaceDocumentChunk: { findMany: mocks.chunks },
	},
	readableWorkspaceWhere: (userId: string, organizationId: string) => ({
		userId,
		organizationId,
	}),
	filterSearchWorkspaceIds: mocks.filter,
	getDefaultRagSettings: () => ({ topK: 5, similarityThreshold: 0.3 }),

	hasProjectAccess: mocks.access,
	getProjectAccessContext: async (...args: unknown[]) =>
		(await mocks.access(...args))
			? { organizationId: owner.organizationId }
			: null,
	listMeetingTranscriptsByDate: mocks.meetings,
}));
vi.mock("@repo/ai", () => ({
	getEmbeddingRAGProviderConfig: async () => ({}),
	extractRelevantExcerpts: mocks.extract,
}));
vi.mock("@repo/rag", async () => ({
	...(await import(
		"@repo/rag/lib/project-contexts/project-context-passages"
	)),
	retrieveProjectContexts: mocks.project,
	contextMetaHeader: () => "",
	boundQueryForEmbedding: (text: string) => text,
	generateQueryEmbedding: async () => ({ embedding: [0.1] }),
	generateSparseVector: () => ({ indices: [], values: [] }),
}));
vi.mock("@repo/rag/lib/workspace-documents/store", () => ({
	searchMultipleWorkspaces: mocks.workspace,
}));
vi.mock("@repo/integrations/slack", () => ({ executeSlackTool: mocks.slack }));
vi.mock("@repo/integrations/microsoft", () => ({
	executeMicrosoftTeamsTool: mocks.teams,
	isMicrosoftAccessDeniedError: () => false,
	isMicrosoftNotConnectedError: () => false,
	TEAMS_TOOL_LIMITS: {
		EXCERPTS_PER_PASS: 8,
		MAX_EXCERPTS_MERGED: 16,
		MAX_CHARS_PER_EXCERPT: 400,
		EXTRACTOR_TIMEOUT_MS: 15000,
	},
}));

import { retrieveWorkspaceDocumentsActivity } from "../direct-chat/rag-retrieval";
import {
	listMeetingTranscriptsActivity,
	retrieveProjectContextsActivity,
} from "../project-metadata";
import { searchProjectSlackMessages } from "../search-project-slack-messages";
import { searchProjectTeamsMessages } from "../search-project-teams-messages";

const owner = { userId: "example-user", organizationId: "example-org" };

/** Longer than the Advisor tool proxy's 30-second heartbeat timeout. */
const SLOW_CALL_MS = 45_000;

/** The tool heartbeat's interval, the same as a turn-scoped activity's. */
const TOOL_HEARTBEAT_MS = 5_000;

/** One check-in up front, then one per tick while the call was running. */
const SLOW_CALL_HEARTBEATS = 1 + Math.floor(SLOW_CALL_MS / TOOL_HEARTBEAT_MS);

/**
 * A call that takes `SLOW_CALL_MS`. The clock is advanced from inside the
 * call, so the ticker fires while the activity is still running.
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

/** An activity environment running `activityType`, counting its heartbeats. */
function environment(activityType: string) {
	const env = new MockActivityEnvironment({ activityType });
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

const teamsChat = {
	id: "example-teams-context",
	metadata: {
		provider: "MICROSOFT_TEAMS",
		chatType: "chat",
		chatId: "example-chat",
		chatTopic: "Example chat",
	},
};

/**
 * The Advisor's built-in read tools, each run without a turn scope as a run
 * with no turn (a story automation, project setup) schedules them, with the
 * call that a slow answer would come from.
 */
const tools: Array<{
	activityType: string;
	slow: ReturnType<typeof vi.fn>;
	answer: () => unknown;
	run: (env: MockActivityEnvironment) => Promise<unknown>;
}> = [
	{
		activityType: "searchProjectSlackMessages",
		slow: mocks.slack,
		answer: () => ({ messages: [], count: 0 }),
		run: (env) =>
			runIn(env, searchProjectSlackMessages, {
				...owner,
				projectId: "example-project",
				query: "launch",
			}),
	},
	{
		activityType: "searchProjectTeamsMessages",
		slow: mocks.teams,
		answer: () => ({ messages: [], count: 0 }),
		run: (env) =>
			runIn(env, searchProjectTeamsMessages, {
				...owner,
				projectId: "example-project",
				query: "launch",
			}),
	},
	{
		activityType: "listMeetingTranscriptsActivity",
		slow: mocks.meetings,
		answer: () => ({ items: [], total: 0 }),
		run: (env) =>
			runIn(env, listMeetingTranscriptsActivity, {
				...owner,
				projectId: "example-project",
			}),
	},
	{
		activityType: "retrieveProjectContextsActivity",
		slow: mocks.project,
		answer: () => [],
		run: (env) =>
			runIn(
				env,
				retrieveProjectContextsActivity,
				"launch",
				"example-project",
				owner.userId,
				owner.organizationId,
				5,
			),
	},
	{
		activityType: "retrieveWorkspaceDocumentsActivity",
		slow: mocks.workspace,
		answer: () => [],
		run: (env) =>
			runIn(
				env,
				retrieveWorkspaceDocumentsActivity,
				"launch",
				owner.userId,
				owner.organizationId,
				["example-workspace"],
				undefined,
				5,
			),
	},
];

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	mocks.write.mockResolvedValue("stored");
	mocks.contexts.mockResolvedValue([slackChannel, teamsChat]);
	mocks.access.mockResolvedValue(true);
	mocks.filter.mockResolvedValue({
		allowed: ["example-workspace"],
		dropped: [],
	});

	mocks.chunks.mockResolvedValue([]);
	mocks.extract.mockResolvedValue({
		excerpts: [],
		totalScanned: 0,
		returned: 0,
		compressionRatio: 1,
		fallback: false,
		extractorLatencyMs: 1,
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("Advisor built-in read tools without a turn", () => {
	it.each(tools)(
		"$activityType heartbeats while its call takes longer than the heartbeat timeout",
		async ({ activityType, slow, answer, run }) => {
			slow.mockImplementation(slowCall(answer));
			const { env, heartbeats } = environment(activityType);

			await run(env);

			expect(slow).toHaveBeenCalled();
			expect(heartbeats()).toBeGreaterThanOrEqual(SLOW_CALL_HEARTBEATS);
			expect(vi.getTimerCount()).toBe(0);
		},
	);

	it.each(tools)(
		"$activityType does not heartbeat for another activity that calls it inline",
		async ({ slow, answer, run }) => {
			slow.mockImplementation(slowCall(answer));
			const { env, heartbeats } = environment(
				"executeDirectChatActivity",
			);

			await run(env);

			expect(slow).toHaveBeenCalled();
			expect(heartbeats()).toBe(0);
		},
	);
});

describe("searchProjectSlackMessages", () => {
	it("returns Slack's answer after a slow search", async () => {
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

		const result = await runIn(
			environment("searchProjectSlackMessages").env,
			searchProjectSlackMessages,
			{ ...owner, projectId: "example-project", query: "launch" },
		);

		expect(result.errors).toEqual([]);
		expect(result.totalCount).toBe(1);
	});

	it("gives Slack a 60-second deadline", async () => {
		const timeout = vi.spyOn(AbortSignal, "timeout");
		mocks.slack.mockResolvedValue({ messages: [], count: 0 });

		await runIn(new MockActivityEnvironment(), searchProjectSlackMessages, {
			...owner,
			projectId: "example-project",
			query: "launch",
		});

		expect(timeout).toHaveBeenCalledWith(60_000);
		const options = mocks.slack.mock.calls[0]?.[4] as {
			signal?: AbortSignal;
		};
		expect(options.signal).toBeInstanceOf(AbortSignal);
		expect(options.signal?.aborted).toBe(false);
	});

	it("says Slack did not answer in time when the deadline passes", async () => {
		const deadline = new AbortController();
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
		mocks.slack.mockImplementation(
			(
				_method: string,
				_args: unknown,
				_userId: string,
				_organizationId: string,
				options: { signal: AbortSignal },
			) => {
				deadline.abort(
					new DOMException(
						"The operation was aborted due to timeout",
						"TimeoutError",
					),
				);
				return Promise.reject(options.signal.reason);
			},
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

	it("does not blame the deadline for a timeout it did not cause", async () => {
		mocks.slack.mockRejectedValue(
			new DOMException("Upstream request timed out", "TimeoutError"),
		);

		const result = await runIn(
			new MockActivityEnvironment(),
			searchProjectSlackMessages,
			{ ...owner, projectId: "example-project", query: "launch" },
		);

		expect(result.errors).toEqual([
			"Failed to search Slack messages: Upstream request timed out",
		]);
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
	it("returns the listing after a slow read", async () => {
		mocks.meetings.mockImplementation(
			slowCall(() => ({ items: [], total: 0 })),
		);

		const result = await runIn(
			environment("listMeetingTranscriptsActivity").env,
			listMeetingTranscriptsActivity,
			{ ...owner, projectId: "example-project" },
		);

		expect(result.transcriptCount).toBe(0);
	});

	it("ends as cancelled when the turn is stopped, without waiting for the read", async () => {
		const env = new MockActivityEnvironment();
		// A read that never returns: only the cancellation can end the activity.
		mocks.meetings.mockImplementation(
			() =>
				new Promise(() => {
					env.cancel();
				}),
		);

		await expect(
			runIn(env, listMeetingTranscriptsActivity, {
				...owner,
				projectId: "example-project",
			}),
		).rejects.toBeInstanceOf(CancelledFailure);
		expect(mocks.write).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("stops heartbeating when the listing fails, and surfaces the failure", async () => {
		mocks.meetings.mockRejectedValue(new Error("database unavailable"));

		await expect(
			runIn(
				environment("listMeetingTranscriptsActivity").env,
				listMeetingTranscriptsActivity,
				{ ...owner, projectId: "example-project" },
			),
		).rejects.toThrow("database unavailable");
		expect(vi.getTimerCount()).toBe(0);
	});
});

// Exercise packing, cancellation and storage with an authorized context reader.
vi.mock("../shared/stella-context", () => ({
	canUseProjectSources: async () => true,
	checkProjectSources: async (_actor: unknown, results: unknown[]) => ({
		results,
		notes: new Map(),
	}),
}));
