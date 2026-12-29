import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	connections: vi.fn(),
	access: vi.fn(),
	scope: vi.fn(),
	findFirst: vi.fn(),
	member: vi.fn(),
	search: vi.fn(),
	fetch: vi.fn(),
	refresh: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getProjectAccessContext: h.access,
	getDataConnections: h.connections,
	getFederatedSearchConnections: h.connections,
	getFederatedGitHubSearchScope: h.scope,
	canUseWorkflowIntegrations: h.member,
	db: { workflowIntegration: { findFirst: h.findFirst } },
}));
vi.mock("@repo/utils", () => ({
	decryptApiKey: (value: string) => value,
}));
vi.mock("@repo/database/prisma/queries/lib/refresh-lock", () => ({
	withRefreshLock: async (
		_key: string,
		callback: (tx: unknown, assertBudget: () => void) => Promise<unknown>,
	) =>
		callback({ workflowIntegration: { findFirst: h.findFirst } }, () => {}),
}));
vi.mock("@repo/utils/oauth-refresh", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/utils/oauth-refresh")>()),
	refreshOAuthToken: h.refresh,
}));
vi.mock("@repo/rag", () => ({
	projectSearch: h.search,
	formatUnifiedResultsForPrompt: () => "Other knowledge result",
}));

import type { HandlerContext } from "../types";
import { UnifiedSearchHandler } from "../unified-search-handler";

const context: HandlerContext = {
	input: {
		userId: "member-b",
		organizationId: "example-org",
		projectId: "example-project",
		message: "example",
		systemPrompt: "",
		variables: {},
		executionMode: "iterative",
		totalSteps: 1,
		stepIndex: 1,
		previousStepResults: [],
		step: {
			id: "example-step",
			app: "unified_search",
			description: "Search knowledge",
			type: "api",
			status: "in_progress",
			order: 1,
			inputs: {
				query: "example",
				sources: ["project-context", "connector"],
			},
		},
	},
	variables: {},
	toolCalls: [],
	startTime: 0,
};

const slackConnection = {
	id: "slack-connection",
	provider: "SLACK",
	status: "CONNECTED",
	externalWorkspaceId: "T-example",
	organizationId: "example-org",
	name: "Example Slack",
	userId: "member-a",
	credentials: { user_access_token: "xoxp-member-a" },
};
const githubConnection = {
	...slackConnection,
	id: "github-connection",
	provider: "GITHUB",
	accessToken: "github-member-a",
};
const baseGrant = {
	id: "example-grant",
	userId: "member-b",
	organizationId: "example-org",
	provider: "SLACK",
	workflowId: null as string | null,
	isActive: true,
	name: "Example Slack sign-in",
	usageScope: "PERSONAL",
	credentials: JSON.stringify({
		team_id: "T-example",
		user_access_token: "xoxp-member-b",
	}),
};

function grant(row: Partial<typeof baseGrant> = {}) {
	const candidate = { ...baseGrant, ...row };
	h.findFirst.mockImplementation(async ({ where }) => {
		const { NOT, ...fields } = where;
		return Object.entries(fields).every(
			([key, value]) =>
				candidate[key as keyof typeof candidate] === value,
		) && candidate.name !== NOT?.name
			? candidate
			: null;
	});
}

function search(input = context.input) {
	return new UnifiedSearchHandler().execute({ ...context, input });
}

beforeEach(() => {
	vi.resetAllMocks();
	h.access.mockResolvedValue({ organizationId: "example-org" });
	vi.stubGlobal("fetch", h.fetch);
	h.fetch.mockImplementation(async () => Response.json({ ok: true }));
	h.member.mockResolvedValue(true);
	h.scope.mockResolvedValue({ owner: "example-owner" });
	h.connections.mockResolvedValue([slackConnection]);
	h.search.mockImplementation(async ({ federatedSearchFn }) => {
		const live = await federatedSearchFn?.("example", 5);
		return {
			results: [
				{
					source: {
						name: "Other knowledge",
						type: "project-context",
					},
				},
			],
			sourceCounts: {
				"project-context": 1,
				connector: live?.length ?? 0,
			},
			sourcesSearched: ["project-context"],
		};
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

it("sends member B's Slack user token when member A connected Slack", async () => {
	grant();
	await search();
	expect(h.fetch).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining("https://slack.com/api/search.messages?"),
		expect.objectContaining({
			headers: expect.objectContaining({
				Authorization: "Bearer xoxp-member-b",
			}),
		}),
	);
});

it("skips Slack without an own sign-in and keeps other search results", async () => {
	h.findFirst.mockResolvedValue(null);
	const result = await search();
	expect(result.handled).toBe(true);
	expect(h.fetch).not.toHaveBeenCalled();
	expect(result.output?.response).toBe("Other knowledge result");
});

describe.each(["SLACK", "GITHUB"])("%s sign-in boundary", (provider) => {
	it.each([
		["another organization", { organizationId: "other-org" }],
		[
			"another member's shared grant",
			{ userId: "member-a", usageScope: "ORGANIZATION_SHARED" },
		],
		["inactive", { isActive: false }],
		["workflow-specific", { workflowId: "example-workflow" }],
		["OAuth app", { name: `${provider}_OAUTH_APP` }],
	])("skips %s", async (_case, override) => {
		h.connections.mockResolvedValue([
			provider === "SLACK" ? slackConnection : githubConnection,
		]);
		grant({
			provider,
			...(provider === "GITHUB" && {
				credentials: JSON.stringify({
					access_token: "github-member-b",
				}),
			}),
			...override,
		});
		const result = await search();
		expect(result.handled).toBe(true);
		expect(h.fetch).not.toHaveBeenCalled();
	});
});

it("skips Slack with only a bot token", async () => {
	grant({ credentials: JSON.stringify({ access_token: "xoxb-member-b" }) });
	await search();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("skips Slack when the sign-in team differs from the opted-in workspace", async () => {
	grant({
		credentials: JSON.stringify({
			team_id: "T-other",
			user_access_token: "xoxp-member-b",
		}),
	});
	await search();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("allows a Slack sign-in with an unknown team", async () => {
	grant({
		credentials: JSON.stringify({ user_access_token: "xoxp-member-b" }),
	});
	await search();
	expect(h.fetch).toHaveBeenCalledOnce();
});

it("allows a Slack connection with an unknown workspace", async () => {
	h.connections.mockResolvedValue([
		{ ...slackConnection, externalWorkspaceId: null },
	]);
	grant();
	await search();
	expect(h.fetch).toHaveBeenCalledOnce();
});

it("treats a legacy Slack connection user ID as an unknown workspace", async () => {
	h.connections.mockResolvedValue([
		{ ...slackConnection, externalWorkspaceId: "U123EXAMPLE" },
	]);
	grant();
	await search();
	expect(h.fetch).toHaveBeenCalledOnce();
});

it("skips GitHub without an own sign-in even when the connection has a token", async () => {
	h.connections.mockResolvedValue([githubConnection]);
	h.findFirst.mockResolvedValue(null);
	await search();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("sends only member B's GitHub token", async () => {
	h.connections.mockResolvedValue([githubConnection]);
	grant({
		provider: "GITHUB",
		credentials: JSON.stringify({ access_token: "github-member-b" }),
	});
	await search();
	expect(h.fetch).toHaveBeenCalledTimes(2);
	for (const [url, options] of h.fetch.mock.calls) {
		expect(url).toMatch(
			/^https:\/\/api\.github\.com\/search\/(code|issues)\?/,
		);
		expect(options.headers.Authorization).toBe("Bearer github-member-b");
		expect(new URL(url).searchParams.get("q")).toBe(
			"example org:example-owner",
		);
	}
});

it("skips GitHub when the organization connection is no longer eligible", async () => {
	h.connections.mockResolvedValue([githubConnection]);
	h.scope.mockResolvedValue(null);
	grant({
		provider: "GITHUB",
		credentials: JSON.stringify({ access_token: "github-member-b" }),
	});
	const result = await search();
	expect(result.handled).toBe(true);
	expect(h.fetch).not.toHaveBeenCalled();
});

it("does not allow a different provider's grant to supply a Slack user token", async () => {
	grant({ provider: "GITHUB" });
	await search();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("does not allow a different provider's grant to supply a GitHub token", async () => {
	h.connections.mockResolvedValue([githubConnection]);
	grant({ credentials: JSON.stringify({ access_token: "example-token" }) });
	await search();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("skips sign-in lookup if connector search was not requested", async () => {
	await search({
		...context.input,
		step: {
			...context.input.step,
			inputs: { query: "example", sources: ["project-context"] },
		},
	});
	expect(h.connections).not.toHaveBeenCalled();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("skips GitHub when its expired token cannot be refreshed", async () => {
	vi.stubEnv("FABRIC_GITHUB_CLIENT_ID", "example-client");
	vi.stubEnv("FABRIC_GITHUB_CLIENT_SECRET", "example-secret");
	h.refresh.mockResolvedValue({
		ok: false,
		errorMessage: "Example refresh failure",
	});
	h.connections.mockResolvedValue([githubConnection]);
	grant({
		provider: "GITHUB",
		credentials: JSON.stringify({
			access_token: "github-expired",
			refresh_token: "github-refresh",
			expires_in: 60,
			token_obtained_at: "2020-01-01T00:00:00Z",
		}),
	});
	const result = await search();
	expect(result.handled).toBe(true);
	expect(h.refresh).toHaveBeenCalledWith(
		expect.objectContaining({ refreshToken: "github-refresh" }),
	);
	expect(h.fetch).not.toHaveBeenCalled();
});

it.each([
	["expired", "2020-01-01T00:00:00Z"],
	["an invalid issue time", "invalid"],
	["an unknown issue time", undefined],
])(
	"skips a GitHub token with a recorded lifetime and %s without refresh",
	async (_case, issuedAt) => {
		h.connections.mockResolvedValue([githubConnection]);
		grant({
			provider: "GITHUB",
			credentials: JSON.stringify({
				access_token: "github-unusable",
				expires_in: 60,
				token_obtained_at: issuedAt,
			}),
		});
		const result = await search();
		expect(result.handled).toBe(true);
		expect(h.fetch).not.toHaveBeenCalled();
	},
);

it("skips all federated connectors without an organization", async () => {
	await search({ ...context.input, organizationId: undefined });
	expect(h.connections).not.toHaveBeenCalled();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("skips all federated connectors if the searcher is no longer a member", async () => {
	h.member.mockResolvedValue(false);
	await search();
	expect(h.connections).not.toHaveBeenCalled();
	expect(h.fetch).not.toHaveBeenCalled();
});

it("checks project access before querying any credential or sending a search", async () => {
	const result = await search({
		...context.input,
		organizationId: "other-org",
	});
	expect(result.handled).toBe(false);
	expect(h.search).not.toHaveBeenCalled();
	expect(h.connections).not.toHaveBeenCalled();
	expect(h.findFirst).not.toHaveBeenCalled();
	expect(h.fetch).not.toHaveBeenCalled();
});
it("never expands an attachment list from tool arguments", async () => {
	await search({
		...context.input,
		workspaceIds: ["attached", "other"],
		step: {
			...context.input.step,
			inputs: {
				query: "example",
				workspaceIds: ["attached", "injected"],
			},
		},
	});
	expect(h.search).toHaveBeenCalledWith(
		expect.objectContaining({ workspaceIds: ["attached"] }),
	);
});

it("discards in-flight results when the project was revoked during search", async () => {
	h.access
		.mockResolvedValueOnce({ organizationId: "example-org" })
		.mockResolvedValueOnce(null);
	const result = await search();
	expect(h.search).toHaveBeenCalledOnce();
	expect(result.handled).toBe(false);
	expect(result.output).toBeUndefined();
	expect(result.shouldFallback).toBe(false);
});

it("discards live results after loss of organization membership", async () => {
	grant();
	h.member.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	const result = await search();
	expect(h.search).toHaveBeenCalledOnce();
	expect(result.output).toBeUndefined();
	expect(result.shouldFallback).toBe(false);
});

it("preserves partial coverage on successful planned searches without error details", async () => {
	h.search.mockResolvedValueOnce({
		results: [
			{
				source: { name: "Minutes", type: "project-context" },
				relevance: 0.75,
			},
		],
		sourceErrors: { connector: "private diagnostic" },
		sourceCounts: { "project-context": 1 },
		sourcesSearched: ["project-context", "connector"],
	});
	const calls = (await search()).output?.toolCalls;
	expect(calls).toMatchObject([
		{
			status: "success",
			result: {
				totalResults: 1,
				unavailableSources: ["connector"],
				sources: [{ title: "Minutes" }],
			},
		},
	]);
	expect(JSON.stringify(calls)).not.toContain("private diagnostic");
});

it.each(["SLACK", "GITHUB"])(
	"reports gaps in live %s search while keeping other hits",
	async (provider) => {
		if (provider === "GITHUB") {
			h.connections.mockResolvedValue([githubConnection]);
			grant({
				provider,
				credentials: JSON.stringify({ access_token: "example-token" }),
			});
		} else {
			grant();
		}
		h.fetch.mockResolvedValueOnce(
			new Response("private diagnostic", { status: 503 }),
		);
		const result = await search();
		expect(result.output?.toolCalls).toMatchObject([
			{
				status: "success",
				result: { unavailableSources: ["connector"], totalResults: 1 },
			},
		]);
		expect(JSON.stringify(result.output)).not.toContain(
			"private diagnostic",
		);
	},
);
vi.mock("../../../../shared/stella-context", () => ({
	canUseProjectSources: async () => true,
	checkProjectSources: vi.fn(),
}));
