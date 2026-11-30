/**
 * Tests for `searchChatProcedure` — the roadmap's AI search thread.
 *
 * The embedding ranking and the model turn are mocked at their module
 * boundaries; the candidate selection, the turn rules and the final-turn guard
 * run for real.
 */

const { handlers, uses } = vi.hoisted(() => ({
	handlers: {} as Record<string, (...args: unknown[]) => unknown>,
	uses: [] as unknown[],
}));

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockAnswerRoadmapSearchTurn = vi.fn();
const mockRankStoriesBySimilarity = vi.fn();
const mockHasProjectAccess = vi.fn(async () => true);
const mockGetProjectTenantId = vi.fn();
const mockListSearchableStories = vi.fn();

vi.mock("@repo/ai", () => {
	class AIProviderNotConfiguredError extends Error {
		constructor(message: string) {
			super(message);
			this.name = "AIProviderNotConfiguredError";
		}
	}
	return {
		AIProviderNotConfiguredError,
		answerRoadmapSearchTurn: (...a: unknown[]) =>
			mockAnswerRoadmapSearchTurn(...a),
	};
});

vi.mock("@repo/ai/lib/find-usage-limit-error", () => ({
	findAiUsageLimitError: () => undefined,
}));

vi.mock("../../../../../lib/chatgpt-plan-errors", () => ({
	rethrowChatGptPlanRefusal: () => undefined,
}));

vi.mock("../../../lib/rank-stories-by-similarity", () => ({
	SIMILARITY_QUERY_MAX_CHARS: 512,
	rankStoriesBySimilarity: (...a: unknown[]) =>
		mockRankStoriesBySimilarity(...a),
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@repo/database", async () => {
	const pure = await vi.importActual<
		typeof import("@repo/database/prisma/queries/projects/duplicate-detection")
	>("@repo/database/prisma/queries/projects/duplicate-detection");
	return {
		stripTemplateScaffolding: pure.stripTemplateScaffolding,
		hasProjectAccess: (...a: unknown[]) => mockHasProjectAccess(...a),
		getProjectTenantId: (...a: unknown[]) => mockGetProjectTenantId(...a),
		listSearchableStories: (...a: unknown[]) =>
			mockListSearchableStories(...a),
	};
});

vi.mock("../../../../../orpc/procedures", () => {
	const chainable: Record<string, unknown> = {};
	Object.assign(chainable, {
		use: (...args: unknown[]) => {
			uses.push(...args);
			return chainable;
		},
		route: () => chainable,
		input: () => chainable,
		output: () => chainable,
		handler: (fn: (...args: unknown[]) => unknown) => {
			handlers.searchChat = fn;
			return { _handler: fn };
		},
	});
	const Permissions = new Proxy({}, { get: (_t, p) => String(p) }) as Record<
		string,
		string
	>;
	return {
		tenantProtectedProcedure: chainable,
		Permissions,
		enforceAiRateLimit: vi.fn(),
		requireProjectPermission: (perm: string) => {
			uses.push({ requireProjectPermission: perm });
			return (c: unknown) => c;
		},
	};
});

import "../search-chat";

/** The shape `listSearchableStories` returns. Declared locally — importing
 * Prisma types would drag the client into the test process. */
type SearchableStory = {
	id: string;
	identifier: string;
	kind: string;
	createdAt: Date;
	updatedAt: Date;
	draftingStage: string;
	title: string;
	description: string | null;
	acceptanceCriteria: string | null;
	tasks: Array<{ title?: string | null; description?: string | null }>;
};

function makeStory(
	overrides: Partial<SearchableStory> & { id: string },
): SearchableStory {
	return {
		identifier: `F-${overrides.id}`,
		kind: "FEATURE",
		createdAt: new Date("2026-01-01T00:00:00Z"),
		updatedAt: new Date("2026-02-01T00:00:00Z"),
		draftingStage: "DRAFT",
		title: "Untitled",
		description: null,
		acceptanceCriteria: null,
		tasks: [],
		...overrides,
	};
}

type Message = { role: "user" | "assistant"; content: string };

type SearchChatResult = {
	reply: string;
	outcome: string;
	matches: Array<{
		storyId: string;
		identifier: string;
		title: string;
		closed: boolean;
	}>;
	turn: number;
	maxTurns: number;
	ended: boolean;
};

const ctx = {
	user: { id: "user-1" },
	session: { id: "session-1", activeOrganizationId: null },
};

function runTurn(messages: Message[]) {
	return handlers.searchChat({
		input: { projectId: "proj-1", messages },
		context: ctx,
	}) as Promise<SearchChatResult>;
}

/** A thread whose `turns`-th user message is the last one. */
function threadWithTurns(turns: number): Message[] {
	const messages: Message[] = [];
	for (let i = 1; i <= turns; i++) {
		messages.push({ role: "user", content: `login detail ${i}` });
		if (i < turns) {
			messages.push({ role: "assistant", content: "Which login?" });
		}
	}
	return messages;
}

async function errorFrom(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (err) {
		return err as { code?: string; message?: string };
	}
	throw new Error("expected the handler to throw");
}

function candidateIdsSent(): string[] {
	const call = mockAnswerRoadmapSearchTurn.mock.calls.at(-1)?.[0] as {
		candidates: Array<{ id: string }>;
	};
	return call.candidates.map((c) => c.id);
}

const STORIES = [
	makeStory({ id: "sso", title: "Sign-in with SSO" }),
	makeStory({ id: "export", title: "Billing export" }),
	makeStory({ id: "login", title: "Login page timeout", kind: "BUG" }),
	makeStory({
		id: "closed",
		title: "Old login screen",
		draftingStage: "CLOSED",
	}),
];

beforeEach(() => {
	vi.clearAllMocks();
	mockHasProjectAccess.mockResolvedValue(true);
	mockGetProjectTenantId.mockResolvedValue({
		organizationId: "org-project-owner",
	});
	mockListSearchableStories.mockResolvedValue(STORIES);
	mockRankStoriesBySimilarity.mockResolvedValue({
		results: [{ storyId: "sso", score: 0.8 }],
		coverage: { total: 4, embedded: 0, cached: 4, skipped: 0 },
	});
	mockAnswerRoadmapSearchTurn.mockResolvedValue({
		reply: "F-sso Sign-in with SSO looks like it.",
		storyIds: ["sso"],
		outcome: "results",
		usage: { inputTokens: 900, outputTokens: 40 },
	});
});

describe("searchChatProcedure — auth and input rules", () => {
	it("requires STORY_READ and project access", async () => {
		mockHasProjectAccess.mockResolvedValue(false);

		const err = await errorFrom(
			runTurn([{ role: "user", content: "login" }]),
		);

		expect(err.code).toBe("FORBIDDEN");
		expect(uses).toContainEqual({ requireProjectPermission: "STORY_READ" });
		expect(mockAnswerRoadmapSearchTurn).not.toHaveBeenCalled();
	});

	it("refuses a thread whose last message is not the person's", async () => {
		const err = await errorFrom(
			runTurn([
				{ role: "user", content: "login" },
				{ role: "assistant", content: "Which login?" },
			]),
		);

		expect(err.code).toBe("BAD_REQUEST");
		expect(mockAnswerRoadmapSearchTurn).not.toHaveBeenCalled();
	});

	it("refuses a fifth message from the person", async () => {
		const err = await errorFrom(runTurn(threadWithTurns(5)));

		expect(err.code).toBe("BAD_REQUEST");
		expect(mockListSearchableStories).not.toHaveBeenCalled();
	});

	it("bills the project's own tenant, never caller input", async () => {
		await runTurn([{ role: "user", content: "login" }]);

		expect(mockRankStoriesBySimilarity).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org-project-owner" }),
		);
		expect(mockAnswerRoadmapSearchTurn).toHaveBeenCalledWith(
			expect.objectContaining({
				organizationId: "org-project-owner",
				projectId: "proj-1",
				turn: 1,
				maxTurns: 4,
			}),
		);
	});
});

describe("searchChatProcedure — candidates", () => {
	it("offers the embedding matches, then the title-word matches", async () => {
		await runTurn([
			{ role: "user", content: "the login" },
			{ role: "assistant", content: "Which one?" },
			{ role: "user", content: "with a timeout" },
		]);

		// Embedding ranking sees everything the person has written.
		expect(mockRankStoriesBySimilarity).toHaveBeenCalledWith(
			expect.objectContaining({
				query: "the login\nwith a timeout",
				stories: STORIES,
			}),
		);
		// "login" + "timeout" both hit the bug's title, so it leads the
		// title matches; "the" and "with" are stop words.
		expect(candidateIdsSent()).toEqual(["sso", "login", "closed"]);
	});

	it("falls back to title matches alone when the embedding ranking refuses", async () => {
		mockRankStoriesBySimilarity.mockRejectedValue(
			Object.assign(new Error("No embedding provider configured"), {
				code: "PRECONDITION_FAILED",
			}),
		);

		const result = await runTurn([{ role: "user", content: "billing" }]);

		expect(candidateIdsSent()).toEqual(["export"]);
		expect(result.matches).toEqual([]);
	});

	it("caps the ranking input at the ranking's query limit", async () => {
		await runTurn([{ role: "user", content: "x".repeat(2_000) }]);

		const call = mockRankStoriesBySimilarity.mock.calls[0]?.[0] as {
			query: string;
		};
		expect(call.query).toHaveLength(512);
	});

	it("shows the model a plain-text excerpt of a TipTap description, and the closed flag", async () => {
		mockListSearchableStories.mockResolvedValue([
			makeStory({
				id: "sso",
				title: "Sign-in with SSO",
				draftingStage: "CLOSED",
				description: JSON.stringify({
					type: "doc",
					content: [
						{
							type: "heading",
							content: [{ type: "text", text: "Overview" }],
						},
						{
							type: "paragraph",
							content: [
								{
									type: "text",
									text: "Members of example-org sign in",
								},
								{
									type: "text",
									text: " with their identity provider.",
								},
							],
						},
					],
				}),
			}),
		]);

		await runTurn([{ role: "user", content: "sso" }]);

		const call = mockAnswerRoadmapSearchTurn.mock.calls[0]?.[0] as {
			candidates: Array<{ excerpt: string; closed: boolean }>;
		};
		expect(call.candidates[0]?.excerpt).toBe(
			"Overview Members of example-org sign in with their identity provider.",
		);
		expect(call.candidates[0]?.closed).toBe(true);
	});

	it("answers without a model call when nothing is a candidate", async () => {
		mockRankStoriesBySimilarity.mockResolvedValue({
			results: [],
			coverage: { total: 4, embedded: 0, cached: 4, skipped: 0 },
		});

		const result = await runTurn([{ role: "user", content: "kubernetes" }]);

		expect(mockAnswerRoadmapSearchTurn).not.toHaveBeenCalled();
		// Before the final turn the person can still describe it differently.
		expect(result).toMatchObject({
			outcome: "no_match",
			matches: [],
			ended: false,
		});
		expect(result.reply).toContain("Try describing it in other words");
	});

	it("ends the thread when nothing is a candidate on the final turn", async () => {
		mockRankStoriesBySimilarity.mockResolvedValue({
			results: [],
			coverage: { total: 4, embedded: 0, cached: 4, skipped: 0 },
		});
		const messages = threadWithTurns(4).map((m) =>
			m.role === "user" ? { ...m, content: "kubernetes" } : m,
		);

		const result = await runTurn(messages);

		expect(mockAnswerRoadmapSearchTurn).not.toHaveBeenCalled();
		expect(result).toMatchObject({ outcome: "no_match", ended: true });
		expect(result.reply).toContain("couldn't find a confident match");
	});
});

describe("searchChatProcedure — the answer", () => {
	it("returns matches with their identity and closed flag", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "Two fit.",
			storyIds: ["closed", "sso"],
			outcome: "results",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn([{ role: "user", content: "login" }]);

		expect(result).toEqual({
			reply: "Two fit.",
			outcome: "results",
			matches: [
				{
					storyId: "closed",
					identifier: "F-closed",
					title: "Old login screen",
					closed: true,
				},
				{
					storyId: "sso",
					identifier: "F-sso",
					title: "Sign-in with SSO",
					closed: false,
				},
			],
			turn: 1,
			maxTurns: 4,
			ended: false,
		});
	});

	it("drops ids that were not offered as candidates", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "Found it.",
			storyIds: ["sso", "export", "not-a-story"],
			outcome: "results",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		// "export" exists in the project but was not a candidate for "sso".
		const result = await runTurn([{ role: "user", content: "sso" }]);

		expect(result.matches.map((m) => m.storyId)).toEqual(["sso"]);
	});

	it("keeps the thread open on a clarifying question before the final turn", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "Do you mean SSO or the password page?",
			storyIds: [],
			outcome: "clarify",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn(threadWithTurns(3));

		expect(result).toMatchObject({
			reply: "Do you mean SSO or the password page?",
			outcome: "clarify",
			matches: [],
			turn: 3,
			ended: false,
		});
	});

	it("ends the final turn with a plain no-match instead of another question", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "Was it created this year?",
			storyIds: [],
			outcome: "clarify",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn(threadWithTurns(4));

		expect(result.outcome).toBe("no_match");
		expect(result.reply).toContain("couldn't find a confident match");
		expect(result.reply).toContain("new search");
		expect(result.ended).toBe(true);
		expect(result.turn).toBe(4);
	});

	it("keeps the model's own no-match statement on the final turn", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "None of these items is a confident match.",
			storyIds: [],
			outcome: "no_match",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn(threadWithTurns(4));

		expect(result.outcome).toBe("no_match");
		expect(result.reply).toBe("None of these items is a confident match.");
	});

	it("keeps the thread open on a no-match before the final turn", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "Nothing fits yet. What does it change?",
			storyIds: [],
			outcome: "no_match",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn(threadWithTurns(2));

		expect(result).toMatchObject({ outcome: "no_match", ended: false });
	});

	it("shortens a reply that would not fit back into the next turn", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "x".repeat(3_000),
			storyIds: ["sso"],
			outcome: "results",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn([{ role: "user", content: "sso" }]);

		expect(result.reply).toHaveLength(2_000);
	});

	it("does not end the final turn on a question even when it has matches", async () => {
		mockAnswerRoadmapSearchTurn.mockResolvedValue({
			reply: "F-sso fits. Anything else?",
			storyIds: ["sso"],
			outcome: "results_and_clarify",
			usage: { inputTokens: 1, outputTokens: 1 },
		});

		const result = await runTurn(threadWithTurns(4));

		expect(result.outcome).toBe("results");
		expect(result.ended).toBe(true);
	});

	it("maps a tenant with no AI provider to PRECONDITION_FAILED with the resolver's message", async () => {
		const { AIProviderNotConfiguredError } = await import("@repo/ai");
		mockAnswerRoadmapSearchTurn.mockRejectedValue(
			new AIProviderNotConfiguredError(
				"No AI provider configured. Please configure one in Settings → AI Providers.",
			),
		);

		const err = await errorFrom(
			runTurn([{ role: "user", content: "sso" }]),
		);

		expect(err.code).toBe("PRECONDITION_FAILED");
		expect(err.message).toBe(
			"No AI provider configured. Please configure one in Settings → AI Providers.",
		);
	});

	it("maps any other generation failure to INTERNAL_SERVER_ERROR", async () => {
		mockAnswerRoadmapSearchTurn.mockRejectedValue(
			new Error("gateway timeout"),
		);

		const err = await errorFrom(
			runTurn([{ role: "user", content: "sso" }]),
		);

		expect(err.code).toBe("INTERNAL_SERVER_ERROR");
	});
});
