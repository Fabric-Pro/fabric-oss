/**
 * `POST /api/internal/code-search` used to call `hasProjectAccess` and then
 * re-fetch the same `Project` row a second time, re-selecting
 * `organizationId` alongside the repo fields it actually needs
 * (`repositoryUrl`/`repositoryOwner`/`repositoryName`/`defaultBranch`).
 * `getProjectAccessContext` now resolves the access decision and
 * `organizationId` in one query; the route still fetches the repo fields
 * separately (they aren't part of the access context), but no longer
 * re-selects `organizationId` there.
 *
 * These tests pin the three responses that must survive unchanged, in the
 * same order: 403 no access, 404 project not found (from the now-narrower
 * repo-info fetch), 403 tenant-XOR mismatch.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "signed.ai.token";
const PROJECT_ID = "project-1";
const USER_ID = "user-1";
const ORG_ID = "org-1";

const verifyAIToken = vi.fn();
vi.mock("@repo/ai-token", () => ({
	AI_TOKEN_HEADER: "X-AI-Token",
	verifyAIToken: (token: string) => verifyAIToken(token),
}));

const getProjectAccessContext = vi.fn();
const projectFindUnique = vi.fn();
const getProjectReposForCodeSearch = vi.fn();
const getProjectUnhealthyRepos = vi.fn();
const parseRepoUrl = vi.fn();
const workflowIntegrationFindFirst = vi.fn();
vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: (args: unknown) => projectFindUnique(args) },
		workflowIntegration: {
			findFirst: (args: unknown) => workflowIntegrationFindFirst(args),
		},
	},
	getProjectAccessContext: (projectId: string, userId: string) =>
		getProjectAccessContext(projectId, userId),
	getProjectReposForCodeSearch: (projectId: string) =>
		getProjectReposForCodeSearch(projectId),
	getProjectUnhealthyRepos: (projectId: string) =>
		getProjectUnhealthyRepos(projectId),
	parseRepoUrl: (url: string) => parseRepoUrl(url),
}));

// The repository-read permission has its own suite next to the route; these
// cases are about tenancy, so the permission always holds here.
vi.mock("@repo/api/orpc/procedures", () => ({
	userHasProjectPermission: vi.fn(async () => true),
	Permissions: { REPOSITORY_READ: "repository:read" },
}));

const searchRepositoryCode = vi.fn();
const getRepositoryFile = vi.fn();
const listRepositoryStructure = vi.fn();
vi.mock("@repo/connectors", () => ({
	getRepositoryFile: (...args: unknown[]) => getRepositoryFile(...args),
	listRepositoryStructure: (...args: unknown[]) =>
		listRepositoryStructure(...args),
	// The connector answers `{ results, error? }`; cases written with a bare
	// results array are wrapped so they keep their meaning.
	searchRepositoryCode: async (...args: unknown[]) => {
		const answer = await searchRepositoryCode(...args);
		return Array.isArray(answer) ? { results: answer } : answer;
	},
}));

const getGitHubAccessToken = vi.fn();
vi.mock("@repo/integrations", () => ({
	getGitHubAccessToken: (...args: unknown[]) => getGitHubAccessToken(...args),
}));

const resolveFreshRepoTokenForRow = vi.fn();
vi.mock("@repo/integrations/repo-auth", () => ({
	resolveFreshRepoTokenForRow: (...args: unknown[]) =>
		resolveFreshRepoTokenForRow(...args),
}));

vi.mock("@repo/utils", () => ({
	decryptApiKey: vi.fn(),
}));

function makeRepo(
	overrides: {
		integrationId?: string;
		provider?: "GITHUB" | "AZURE_DEVOPS" | "BITBUCKET";
		owner?: string;
		repo?: string;
		branch?: string;
		roleTag?: string | null;
		repositoryUrl?: string;
		includedInCodeSearch?: boolean;
	} = {},
) {
	const provider = overrides.provider ?? "GITHUB";
	const owner = overrides.owner ?? "acme";
	const repo = overrides.repo ?? "payments-service";
	const defaultUrl =
		provider === "AZURE_DEVOPS"
			? `https://dev.azure.com/${owner}/project/_git/${repo}`
			: provider === "BITBUCKET"
				? `https://bitbucket.org/${owner}/${repo}`
				: `https://github.com/${owner}/${repo}`;
	return {
		integrationId: "int-1",
		provider,
		owner,
		repo,
		branch: "main",
		roleTag: null,
		repositoryUrl: defaultUrl,
		...overrides,
	};
}

async function loadRoute() {
	const { POST } = await import(
		"../../../app/api/internal/code-search/route"
	);
	return POST;
}

function callRoute(
	handler: (req: Request) => Promise<Response>,
	body: unknown,
	token: string | null = TOKEN,
) {
	const headers = new Headers({ "content-type": "application/json" });
	if (token) {
		headers.set("X-AI-Token", token);
	}
	return handler(
		new Request("https://example.test/api/internal/code-search", {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		}),
	);
}

async function callPost(body: unknown, token: string | null = TOKEN) {
	const POST = await loadRoute();
	return callRoute(POST, body, token);
}

describe("POST /api/internal/code-search", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		verifyAIToken.mockResolvedValue({
			valid: true,
			claims: { sub: USER_ID, org: ORG_ID },
		});
		getProjectAccessContext.mockResolvedValue({ organizationId: ORG_ID });
		projectFindUnique.mockResolvedValue({
			repositoryUrl: null,
			repositoryOwner: null,
			repositoryName: null,
			defaultBranch: null,
		});
		getProjectReposForCodeSearch.mockResolvedValue([]);
		getProjectUnhealthyRepos.mockResolvedValue([]);
		resolveFreshRepoTokenForRow.mockResolvedValue({
			token: "valid-token",
			stale: false,
		});
	});

	const body = { projectId: PROJECT_ID, action: "search", query: "foo" };

	it("403s a valid token for a user without access to the project", async () => {
		getProjectAccessContext.mockResolvedValue(null);
		const response = await callPost(body);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: "You do not have access to this project",
		});
		expect(projectFindUnique).not.toHaveBeenCalled();
	});

	it("404s when the repo-info fetch finds the project gone", async () => {
		projectFindUnique.mockResolvedValue(null);
		const response = await callPost(body);

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "Project not found" });
	});

	it("403s a valid token whose org does not match the project's org (tenant mismatch)", async () => {
		getProjectAccessContext.mockResolvedValue({
			organizationId: "org-other",
		});
		const response = await callPost(body);

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: "Tenant context mismatch",
		});
	});

	it("resolves access with a single call and never re-selects organizationId in the repo-info fetch", async () => {
		await callPost(body);

		expect(getProjectAccessContext).toHaveBeenCalledTimes(1);
		expect(getProjectAccessContext).toHaveBeenCalledWith(
			PROJECT_ID,
			USER_ID,
		);
		expect(projectFindUnique).toHaveBeenCalledTimes(1);
		const selectArg = projectFindUnique.mock.calls[0][0]?.select;
		expect(selectArg).not.toHaveProperty("organizationId");
		expect(selectArg).toEqual({
			repositoryUrl: true,
			repositoryOwner: true,
			repositoryName: true,
			defaultBranch: true,
		});
	});

	describe("search passes the connector's error through", () => {
		beforeEach(() => {
			getProjectReposForCodeSearch.mockResolvedValue([
				makeRepo({ owner: "example-org", repo: "example-repo" }),
			]);
		});

		it("a failed search is HTTP 200 with the connector's error beside empty results", async () => {
			const error = {
				kind: "rate_limited",
				status: 429,
				message:
					"The repository provider rate-limited the request (HTTP 429); try again shortly.",
			};
			searchRepositoryCode.mockResolvedValue({ results: [], error });

			const response = await callPost(body);

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				results: [],
				totalCount: 0,
				error,
			});
		});

		it("a successful search carries no error key", async () => {
			searchRepositoryCode.mockResolvedValue({
				results: [
					{
						filePath: "src/a.ts",
						fileName: "a.ts",
						repository: "example-org/example-repo",
						matchedSnippets: [],
					},
				],
			});

			const response = await callPost(body);

			expect(response.status).toBe(200);
			const json = await response.json();
			expect(json).toMatchObject({ totalCount: 1 });
			expect(json.results[0]).toMatchObject({ filePath: "src/a.ts" });
			expect(json).not.toHaveProperty("error");
		});
	});

	it("searches across multiple active repositories and attributes each result with repository and roleTag", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "payments-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "orders-service",
				roleTag: "New",
			}),
		]);

		searchRepositoryCode.mockImplementation(async ({ repo }) => {
			if (repo === "payments-service") {
				return [
					{
						filePath: "Controllers/PaymentsController.cs",
						fileName: "PaymentsController.cs",
						matchedSnippets: ["ProcessPayment(...)"],
					},
				];
			}
			return [
				{
					filePath: "Controllers/OrdersController.cs",
					fileName: "OrdersController.cs",
					matchedSnippets: ["CreateOrder(...)"],
				},
			];
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "Controller",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.totalCount).toBe(2);
		expect(data.repositoriesSearched).toEqual([
			{
				repository: "acme/payments-service",
				roleTag: "Legacy",
				matchesFound: 1,
			},
			{
				repository: "acme/orders-service",
				roleTag: "New",
				matchesFound: 1,
			},
		]);
		expect(data.results).toEqual([
			{
				filePath: "Controllers/PaymentsController.cs",
				fileName: "PaymentsController.cs",
				matchedSnippets: ["ProcessPayment(...)"],
				repository: "acme/payments-service",
				roleTag: "Legacy",
			},
			{
				filePath: "Controllers/OrdersController.cs",
				fileName: "OrdersController.cs",
				matchedSnippets: ["CreateOrder(...)"],
				repository: "acme/orders-service",
				roleTag: "New",
			},
		]);
	});

	it("filters search to a specific repository when 'repository' parameter is provided", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "payments-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "orders-service",
				roleTag: "New",
			}),
		]);

		searchRepositoryCode.mockResolvedValue([
			{
				filePath: "Controllers/PaymentsController.cs",
				fileName: "PaymentsController.cs",
				matchedSnippets: ["ProcessPayment(...)"],
			},
		]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "Controller",
			repository: "Legacy",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.totalCount).toBe(1);
		expect(data.repositoriesSearched).toEqual([
			{
				repository: "acme/payments-service",
				roleTag: "Legacy",
				matchesFound: 1,
			},
		]);
		expect(searchRepositoryCode).toHaveBeenCalledTimes(1);
		expect(searchRepositoryCode).toHaveBeenCalledWith(
			expect.objectContaining({
				repo: "payments-service",
			}),
		);
	});

	it("returns 200 with empty content when get-file resolves a 0-byte file", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({ repo: "payments-service", roleTag: "Legacy" }),
		]);
		getRepositoryFile.mockResolvedValue({
			content: "",
			size: 0,
			isBinary: false,
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "src/__init__.py",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.file).toEqual({
			content: "",
			size: 0,
			isBinary: false,
			repository: "acme/payments-service",
			roleTag: "Legacy",
		});
	});

	it("returns 200 with isBinary: true when get-file resolves a binary file", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({ repo: "payments-service", roleTag: "Legacy" }),
		]);
		getRepositoryFile.mockResolvedValue({
			content: "",
			size: 1024,
			isBinary: true,
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "assets/logo.png",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.file).toEqual({
			content: "",
			size: 1024,
			isBinary: true,
			repository: "acme/payments-service",
			roleTag: "Legacy",
		});
	});

	it("ignores model-supplied branch in get-file and uses configured creds.branch", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				repo: "payments-service",
				branch: "configured-default",
				roleTag: "Legacy",
			}),
		]);
		getRepositoryFile.mockResolvedValue({
			content: "export const config = {};",
			size: 26,
			isBinary: false,
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "src/config.ts",
			branch: "hallucinated-main",
		});

		expect(response.status).toBe(200);
		expect(getRepositoryFile).toHaveBeenCalledWith(
			expect.objectContaining({
				branch: "configured-default",
			}),
		);
	});

	it("defensively handles unexpected connector rejections during search and curates them into failedRepositories", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "payments-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "orders-service",
				roleTag: "New",
			}),
		]);

		searchRepositoryCode.mockImplementation(async ({ repo }) => {
			if (repo === "payments-service") {
				return [
					{
						filePath: "Controllers/PaymentsController.cs",
						fileName: "PaymentsController.cs",
						matchedSnippets: ["ProcessPayment(...)"],
						score: 1.0,
					},
				];
			}
			throw new Error("connect ETIMEDOUT 10.0.3.15:443");
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "Controller",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.repositoriesSearched).toEqual([
			{
				repository: "acme/payments-service",
				roleTag: "Legacy",
				matchesFound: 1,
			},
		]);
		expect(data.failedRepositories).toEqual([
			{
				repository: "acme/orders-service",
				roleTag: "New",
				error: "Failed to connect to repository endpoint",
			},
		]);
		expect(data.results).toHaveLength(1);
		expect(data.results[0].repository).toBe("acme/payments-service");
	});

	it("does not report repository as unavailable when Strategy 2 fallback successfully resolves it", async () => {
		getProjectUnhealthyRepos.mockResolvedValue([
			{
				repositoryOwner: "acme",
				repositoryName: "legacy-service",
				roleTag: "Legacy",
				status: "TOKEN_EXPIRED",
			},
		]);
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({ repo: "legacy-service", roleTag: "Legacy" }),
		]);
		resolveFreshRepoTokenForRow.mockResolvedValue({
			token: "stale-token",
			stale: true,
		});
		getGitHubAccessToken.mockResolvedValue("user-oauth-token");
		searchRepositoryCode.mockResolvedValue([
			{
				filePath: "index.ts",
				fileName: "index.ts",
				matchedSnippets: ["hello"],
				score: 1.0,
			},
		]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "hello",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.unavailableRepositories).toBeUndefined();
		expect(data.repositoriesSearched).toEqual([
			{
				repository: "acme/legacy-service",
				roleTag: "Legacy",
				matchesFound: 1,
			},
		]);
	});

	it("falls back to Strategy 2 (user OAuth) when a repo token is stale", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({ repo: "legacy-service", roleTag: "Legacy" }),
		]);
		resolveFreshRepoTokenForRow.mockResolvedValue({
			token: "stale-token",
			stale: true,
		});
		getGitHubAccessToken.mockResolvedValue("user-oauth-token");
		searchRepositoryCode.mockResolvedValue([
			{
				filePath: "src/index.ts",
				fileName: "index.ts",
				matchedSnippets: ["app.listen()"],
			},
		]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "listen",
		});

		expect(response.status).toBe(200);
		expect(getGitHubAccessToken).toHaveBeenCalledWith(USER_ID, ORG_ID);
		expect(searchRepositoryCode).toHaveBeenCalledWith(
			expect.objectContaining({
				token: "user-oauth-token",
			}),
		);
	});

	it("reports unavailableRepositories when a stale token cannot be recovered via Strategy 2", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "legacy-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "new-service",
				roleTag: "New",
			}),
		]);
		resolveFreshRepoTokenForRow.mockImplementation(async (repo) => {
			if (repo.repo === "legacy-service") {
				return { token: "stale-token", stale: true };
			}
			return { token: "fresh-token", stale: false };
		});
		getGitHubAccessToken.mockResolvedValue(null);
		searchRepositoryCode.mockResolvedValue([]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "test",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.repositoriesSearched).toEqual([
			{ repository: "acme/new-service", roleTag: "New", matchesFound: 0 },
		]);
		expect(data.unavailableRepositories).toEqual([
			{
				repository: "acme/legacy-service",
				roleTag: "Legacy",
				reason: "Repository token expired and refresh failed; user OAuth fallback unavailable",
			},
		]);
	});

	it("returns 404 when requested repository filter matches no connected repositories", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({ repo: "payments-service", roleTag: "Legacy" }),
		]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "Controller",
			repository: "NonExistentRepo",
		});

		expect(response.status).toBe(404);
		const data = await response.json();
		expect(data.error).toContain(
			'No connected repository matches "NonExistentRepo"',
		);
		expect(data.error).toContain("acme/payments-service [Role: Legacy]");
	});

	it("returns 200 with partial structures and reports failedRepositories when one repo fails in list-structure", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "payments-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "orders-service",
				roleTag: "New",
			}),
		]);

		listRepositoryStructure.mockImplementation(async ({ repo }) => {
			if (repo === "payments-service") {
				return { files: ["src/index.ts"], directories: ["src"] };
			}
			throw new Error("getaddrinfo ENOTFOUND git.internal.example");
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "list-structure",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.structures).toHaveLength(1);
		expect(data.structures[0].repository).toBe("acme/payments-service");
		expect(data.failedRepositories).toEqual([
			{
				repository: "acme/orders-service",
				roleTag: "New",
				error: "Failed to connect to repository endpoint",
			},
		]);
		expect(data.failedRepositories[0].error).not.toContain(
			"git.internal.example",
		);
	});

	it("fetches up to requestedMax per repo, merges and trims results to requestedMax", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "repo-a",
				roleTag: "A",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "repo-b",
				roleTag: "B",
			}),
		]);

		searchRepositoryCode.mockImplementation(async ({ maxResults }) => {
			expect(maxResults).toBe(10);
			return Array.from({ length: 8 }, (_, i) => ({
				filePath: `file-${i}.ts`,
				fileName: `file-${i}.ts`,
				matchedSnippets: ["snippet"],
				score: 1.0 - i * 0.1,
			}));
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "test",
			maxResults: 10,
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.results).toHaveLength(10);
		expect(data.totalCount).toBe(10);
	});

	it("interleaves results fairly across providers so unscored ADO hits are not starved by GitHub scored hits", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-gh",
				provider: "GITHUB",
				owner: "example-org",
				repo: "new-svc",
				roleTag: "New",
			}),
			makeRepo({
				integrationId: "int-ado",
				provider: "AZURE_DEVOPS",
				owner: "example-org",
				repo: "legacy-svc",
				roleTag: "Legacy",
			}),
		]);

		searchRepositoryCode.mockImplementation(async ({ repo }) => {
			if (repo === "new-svc") {
				// GitHub returns 10 scored hits
				return Array.from({ length: 10 }, (_, i) => ({
					filePath: `src/new-${i}.ts`,
					fileName: `new-${i}.ts`,
					matchedSnippets: ["new snippet"],
					score: 1.0 - i * 0.05,
				}));
			}
			// ADO returns 5 unscored hits (score undefined)
			return Array.from({ length: 5 }, (_, i) => ({
				filePath: `src/legacy-${i}.cs`,
				fileName: `legacy-${i}.cs`,
				matchedSnippets: ["legacy snippet"],
			}));
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "service",
			maxResults: 10,
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.totalCount).toBe(10);

		// Both repositories must be present in the returned trimmed results
		const repos = data.results.map(
			(r: { repository: string }) => r.repository,
		);
		expect(repos).toContain("example-org/new-svc");
		expect(repos).toContain("example-org/legacy-svc");
		expect(data.repositoriesSearched).toEqual([
			{
				repository: "example-org/new-svc",
				roleTag: "New",
				matchesFound: 10,
			},
			{
				repository: "example-org/legacy-svc",
				roleTag: "Legacy",
				matchesFound: 5,
			},
		]);
	});

	it("captures integrations in unhealthy states into unavailableRepositories with curated status reasons", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				owner: "example-org",
				repo: "legacy-svc",
				roleTag: "Legacy",
			}),
		]);
		getProjectUnhealthyRepos.mockResolvedValue([
			{
				repositoryOwner: "example-org",
				repositoryName: "new-svc",
				roleTag: "New",
				status: "TOKEN_EXPIRED",
			},
		]);
		searchRepositoryCode.mockResolvedValue([]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "test",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.unavailableRepositories).toEqual([
			{
				repository: "example-org/new-svc",
				roleTag: "New",
				reason: "Repository connection status is TOKEN_EXPIRED — reconnect required",
			},
		]);
	});

	it("captures unavailable repositories in 404 when ALL connected repositories are in unhealthy states", async () => {
		// All integrations are unhealthy, so getProjectReposForCodeSearch returns empty
		getProjectReposForCodeSearch.mockResolvedValue([]);
		getProjectUnhealthyRepos.mockResolvedValue([
			{
				repositoryOwner: "example-org",
				repositoryName: "legacy-svc",
				roleTag: "Legacy",
				status: "TOKEN_EXPIRED",
			},
			{
				repositoryOwner: "example-org",
				repositoryName: "new-svc",
				roleTag: "New",
				status: "ERROR",
			},
		]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "test",
		});

		expect(response.status).toBe(404);
		const data = await response.json();
		expect(data.unavailableRepositories).toEqual([
			{
				repository: "example-org/legacy-svc",
				roleTag: "Legacy",
				reason: "Repository connection status is TOKEN_EXPIRED — reconnect required",
			},
			{
				repository: "example-org/new-svc",
				roleTag: "New",
				reason: "Repository connection status is ERROR — check repository settings or reconnect",
			},
		]);
		expect(data.error).toContain(
			"Unavailable repositories: example-org/legacy-svc [Role: Legacy] (Repository connection status is TOKEN_EXPIRED — reconnect required), example-org/new-svc [Role: New] (Repository connection status is ERROR — check repository settings or reconnect)",
		);
	});

	it("supports one untagged repository alongside two tagged repositories and partial/unavailable access", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-core",
				owner: "example-org",
				repo: "core-svc",
				roleTag: null,
			}),
			makeRepo({
				integrationId: "int-legacy",
				owner: "example-org",
				repo: "legacy-svc",
				roleTag: "Legacy",
			}),
		]);
		getProjectUnhealthyRepos.mockResolvedValue([
			{
				repositoryOwner: "example-org",
				repositoryName: "new-svc",
				roleTag: "New",
				status: "TOKEN_EXPIRED",
			},
		]);

		searchRepositoryCode.mockImplementation(async ({ repo }) => {
			if (repo === "core-svc") {
				return [
					{
						filePath: "src/core.ts",
						fileName: "core.ts",
						matchedSnippets: ["core snippet"],
						score: 0.9,
					},
				];
			}
			return [
				{
					filePath: "src/legacy.ts",
					fileName: "legacy.ts",
					matchedSnippets: ["legacy snippet"],
					score: 0.8,
				},
			];
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "service",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.results).toHaveLength(2);

		// Untagged repository has roleTag undefined; tagged has roleTag Legacy
		const coreResult = data.results.find(
			(r: { repository: string }) =>
				r.repository === "example-org/core-svc",
		);
		const legacyResult = data.results.find(
			(r: { repository: string }) =>
				r.repository === "example-org/legacy-svc",
		);
		expect(coreResult.roleTag).toBeUndefined();
		expect(legacyResult.roleTag).toBe("Legacy");

		expect(data.repositoriesSearched).toEqual([
			{
				repository: "example-org/core-svc",
				roleTag: undefined,
				matchesFound: 1,
			},
			{
				repository: "example-org/legacy-svc",
				roleTag: "Legacy",
				matchesFound: 1,
			},
		]);

		expect(data.unavailableRepositories).toEqual([
			{
				repository: "example-org/new-svc",
				roleTag: "New",
				reason: "Repository connection status is TOKEN_EXPIRED — reconnect required",
			},
		]);
	});

	it("distinguishes multiple untagged repositories by repository identity", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-backend",
				owner: "example-org",
				repo: "backend",
				roleTag: null,
			}),
			makeRepo({
				integrationId: "int-frontend",
				owner: "example-org",
				repo: "frontend",
				roleTag: null,
			}),
		]);

		searchRepositoryCode.mockImplementation(async ({ repo }) => {
			if (repo === "backend") {
				return [
					{
						filePath: "server.ts",
						fileName: "server.ts",
						matchedSnippets: ["server"],
						score: 0.95,
					},
					{
						filePath: "api.ts",
						fileName: "api.ts",
						matchedSnippets: ["api"],
						score: 0.85,
					},
				];
			}
			return [
				{
					filePath: "app.tsx",
					fileName: "app.tsx",
					matchedSnippets: ["app"],
					score: 0.9,
				},
				{
					filePath: "index.tsx",
					fileName: "index.tsx",
					matchedSnippets: ["index"],
					score: 0.8,
				},
			];
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "entrypoint",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.results).toHaveLength(4);

		expect(data.repositoriesSearched).toEqual([
			{
				repository: "example-org/backend",
				roleTag: undefined,
				matchesFound: 2,
			},
			{
				repository: "example-org/frontend",
				roleTag: undefined,
				matchesFound: 2,
			},
		]);

		// Both repos are clearly distinguishable by repository name even with no roleTag
		const backendHits = data.results.filter(
			(r: { repository: string }) =>
				r.repository === "example-org/backend",
		);
		const frontendHits = data.results.filter(
			(r: { repository: string }) =>
				r.repository === "example-org/frontend",
		);
		expect(backendHits).toHaveLength(2);
		expect(frontendHits).toHaveLength(2);
		expect(
			backendHits.every(
				(r: { roleTag?: string }) => r.roleTag === undefined,
			),
		).toBe(true);
		expect(
			frontendHits.every(
				(r: { roleTag?: string }) => r.roleTag === undefined,
			),
		).toBe(true);
	});

	it("reports unavailable status when a targeted repository is connected but unavailable", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-legacy",
				owner: "example-org",
				repo: "legacy-svc",
				roleTag: "Legacy",
			}),
		]);
		getProjectUnhealthyRepos.mockResolvedValue([
			{
				repositoryOwner: "example-org",
				repositoryName: "new-svc",
				roleTag: "New",
				status: "TOKEN_EXPIRED",
			},
		]);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "test",
			repository: "New",
		});

		expect(response.status).toBe(404);
		const data = await response.json();
		expect(data.error).toBe(
			'Repository "New" is connected but currently unavailable: Repository connection status is TOKEN_EXPIRED — reconnect required',
		);
		expect(data.unavailableRepositories).toEqual([
			{
				repository: "example-org/new-svc",
				roleTag: "New",
				reason: "Repository connection status is TOKEN_EXPIRED — reconnect required",
			},
		]);
	});

	it("returns 404 and reports failedRepositories without exposing raw error message when get-file targets fail", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-backend",
				owner: "example-org",
				repo: "backend",
				roleTag: "Backend",
			}),
		]);

		getRepositoryFile.mockRejectedValue(
			new Error(
				"request to https://git.internal.example:8443/api/v4/x failed, reason: self signed certificate",
			),
		);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "src/secret.ts",
		});

		expect(response.status).toBe(404);
		const data = await response.json();
		// Security hygiene: raw error with internal URL/port is NOT exposed to client
		expect(data.error).toBe(
			"Could not read src/secret.ts from any connected repository. This is a read failure, not proof that the file does not exist.",
		);
		expect(data.error).not.toContain("git.internal.example");
		expect(data.error).not.toContain("8443");
		// Failed repository is tracked for honest coverage with curated error
		expect(data.failedRepositories).toEqual([
			{
				repository: "example-org/backend",
				roleTag: "Backend",
				error: "Network or TLS certificate verification failed",
			},
		]);
	});

	it("returns 200 with resolved file and reports failedRepositories when one target fails in get-file", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-failing",
				owner: "example-org",
				repo: "failing-svc",
				roleTag: "Failing",
			}),
			makeRepo({
				integrationId: "int-healthy",
				owner: "example-org",
				repo: "healthy-svc",
				roleTag: "Healthy",
			}),
		]);

		getRepositoryFile
			.mockRejectedValueOnce(
				new Error("connect ECONNREFUSED 10.0.3.14:8443"),
			)
			.mockResolvedValueOnce({
				path: "src/index.ts",
				content: "export const ok = true;",
				size: 24,
				encoding: "utf-8",
				isBinary: false,
				isTruncated: false,
			});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "src/index.ts",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.file).toEqual({
			path: "src/index.ts",
			content: "export const ok = true;",
			size: 24,
			encoding: "utf-8",
			isBinary: false,
			isTruncated: false,
			repository: "example-org/healthy-svc",
			roleTag: "Healthy",
		});
		// Honest coverage: reports that failing-svc could not be read
		expect(data.failedRepositories).toEqual([
			{
				repository: "example-org/failing-svc",
				roleTag: "Failing",
				error: "Failed to connect to repository endpoint",
			},
		]);
		expect(data.failedRepositories[0].error).not.toContain("10.0.3.14");
		expect(data.failedRepositories[0].error).not.toContain("8443");
	});

	it("returns all matching files across connected repositories in multi-repo setup", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				owner: "example-org",
				repo: "payments-legacy",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				owner: "example-org",
				repo: "orders-new",
				roleTag: "New",
			}),
		]);

		getRepositoryFile
			.mockResolvedValueOnce({
				path: "src/auth.ts",
				content: "export const auth = true;",
				size: 25,
				encoding: "utf-8",
				isBinary: false,
				isTruncated: false,
			})
			.mockResolvedValueOnce({
				path: "src/auth.ts",
				content: "export const auth = 'rs256';",
				size: 28,
				encoding: "utf-8",
				isBinary: false,
				isTruncated: false,
			});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "src/auth.ts",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.files).toHaveLength(2);
		expect(data.files[0].repository).toBe("example-org/payments-legacy");
		expect(data.files[0].roleTag).toBe("Legacy");
		expect(data.files[1].repository).toBe("example-org/orders-new");
		expect(data.files[1].roleTag).toBe("New");
		expect(data.file.repository).toBe("example-org/payments-legacy");
	});

	it("filters get-file to a single repository when repository filter is explicitly provided", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				owner: "example-org",
				repo: "payments-legacy",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				owner: "example-org",
				repo: "orders-new",
				roleTag: "New",
			}),
		]);

		getRepositoryFile.mockResolvedValueOnce({
			path: "src/auth.ts",
			content: "export const auth = true;",
			size: 25,
			encoding: "utf-8",
			isBinary: false,
			isTruncated: false,
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "src/auth.ts",
			repository: "Legacy",
		});

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.files).toHaveLength(1);
		expect(data.files[0].repository).toBe("example-org/payments-legacy");
		expect(data.file.repository).toBe("example-org/payments-legacy");
	});

	it("caps concurrency at 2 when searching across multiple connected repositories", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				owner: "example-org",
				repo: "repo-1",
			}),
			makeRepo({
				integrationId: "int-2",
				owner: "example-org",
				repo: "repo-2",
			}),
			makeRepo({
				integrationId: "int-3",
				owner: "example-org",
				repo: "repo-3",
			}),
			makeRepo({
				integrationId: "int-4",
				owner: "example-org",
				repo: "repo-4",
			}),
		]);

		let inFlight = 0;
		let maxInFlight = 0;

		searchRepositoryCode.mockImplementation(async () => {
			inFlight++;
			maxInFlight = Math.max(maxInFlight, inFlight);
			// Yield to event loop to allow concurrent tasks to run
			await new Promise((resolve) => setTimeout(resolve, 10));
			inFlight--;
			return [];
		});

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "test query",
		});

		expect(response.status).toBe(200);
		expect(maxInFlight).toBeLessThanOrEqual(2);
		expect(searchRepositoryCode).toHaveBeenCalledTimes(4);
	});
	it("reports a repository whose search fails as failed, beside the other repository's results", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "payments-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "orders-service",
				roleTag: "New",
			}),
		]);
		searchRepositoryCode.mockImplementation(async ({ repo }) =>
			repo === "payments-service"
				? {
						results: [],
						error: {
							kind: "forbidden",
							status: 403,
							message: "Access denied (HTTP 403).",
						},
					}
				: {
						results: [
							{
								filePath: "Controllers/OrdersController.cs",
								fileName: "OrdersController.cs",
								matchedSnippets: [],
							},
						],
					},
		);

		const response = await callPost(body);

		expect(response.status).toBe(200);
		const json = await response.json();
		expect(json.totalCount).toBe(1);
		expect(json).not.toHaveProperty("error");
		expect(json.repositoriesSearched).toEqual([
			{
				repository: "acme/orders-service",
				roleTag: "New",
				matchesFound: 1,
			},
		]);
		expect(json.failedRepositories).toEqual([
			{
				repository: "acme/payments-service",
				roleTag: "Legacy",
				error: "Access denied (HTTP 403).",
			},
		]);
	});

	it("reports a denied file read in one repository as failed, not as a missing file", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-1",
				repo: "payments-service",
				roleTag: "Legacy",
			}),
			makeRepo({
				integrationId: "int-2",
				repo: "orders-service",
				roleTag: "New",
			}),
		]);
		getRepositoryFile.mockImplementation(async ({ repo }) =>
			repo === "payments-service"
				? {
						path: "README.md",
						content: "",
						size: 0,
						encoding: "none",
						isBinary: false,
						isTruncated: false,
						error: { kind: "forbidden", status: 403 },
					}
				: {
						path: "README.md",
						content: "",
						size: 0,
						encoding: "none",
						isBinary: false,
						isTruncated: false,
						error: { kind: "not_found", status: 404 },
					},
		);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "get-file",
			path: "README.md",
		});

		expect(response.status).toBe(404);
		const json = await response.json();
		expect(json.failedRepositories).toEqual([
			{
				repository: "acme/payments-service",
				roleTag: "Legacy",
				error: "Repository read failed (forbidden, HTTP 403)",
			},
		]);
	});

	it("searches GitHub and Bitbucket repositories together with role tags and passes Bitbucket email", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-gh",
				provider: "GITHUB",
				owner: "example-org",
				repo: "web-app",
				roleTag: "Frontend",
			}),
			makeRepo({
				integrationId: "int-bb",
				provider: "BITBUCKET",
				owner: "example-ws",
				repo: "billing-api",
				roleTag: "Billing",
			}),
		]);
		resolveFreshRepoTokenForRow.mockImplementation(
			async (row: { provider: string }) =>
				row.provider === "BITBUCKET"
					? {
							token: "bb-token",
							username: "dev@example.com",
							authMethod: "PAT",
							provider: "BITBUCKET",
						}
					: {
							token: "gh-token",
							authMethod: "OAUTH",
							provider: "GITHUB",
						},
		);
		searchRepositoryCode.mockImplementation(
			async (params: {
				provider: string;
				owner: string;
				repo: string;
			}) => ({
				results: [
					{
						filePath:
							params.provider === "BITBUCKET"
								? "src/invoice.ts"
								: "src/app.tsx",
						fileName:
							params.provider === "BITBUCKET"
								? "invoice.ts"
								: "app.tsx",
						repository: `${params.owner}/${params.repo}`,
						matchedSnippets: ["charge()"],
					},
				],
			}),
		);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "charge",
		});

		expect(response.status).toBe(200);
		const json = await response.json();
		expect(json.results).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					repository: "example-org/web-app",
					roleTag: "Frontend",
					filePath: "src/app.tsx",
				}),
				expect.objectContaining({
					repository: "example-ws/billing-api",
					roleTag: "Billing",
					filePath: "src/invoice.ts",
				}),
			]),
		);
		expect(searchRepositoryCode).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: "BITBUCKET",
				token: "bb-token",
				email: "dev@example.com",
				owner: "example-ws",
				repo: "billing-api",
			}),
		);
	});

	it("marks Bitbucket unavailable when credential or email is missing and skips switched-off Bitbucket repos", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-gh",
				provider: "GITHUB",
				owner: "example-org",
				repo: "web-app",
				roleTag: "Frontend",
			}),
			makeRepo({
				integrationId: "int-bb-missing",
				provider: "BITBUCKET",
				owner: "example-ws",
				repo: "billing-api",
				roleTag: "Billing",
			}),
			makeRepo({
				integrationId: "int-bb-off",
				provider: "BITBUCKET",
				owner: "example-ws",
				repo: "archived-svc",
				roleTag: "Archived",
				includedInCodeSearch: false,
			}),
		]);
		resolveFreshRepoTokenForRow.mockImplementation(
			async (row: { provider: string }) =>
				row.provider === "BITBUCKET"
					? {
							token: null,
							authMethod: null,
							provider: "BITBUCKET",
							credentialFault: "ABSENT",
						}
					: {
							token: "gh-token",
							authMethod: "OAUTH",
							provider: "GITHUB",
						},
		);
		searchRepositoryCode.mockResolvedValue({ results: [] });

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "charge",
		});

		expect(response.status).toBe(200);
		const json = await response.json();
		expect(json.unavailableRepositories).toEqual([
			{
				repository: "example-ws/billing-api",
				roleTag: "Billing",
				reason: "No Bitbucket connection available for this repository",
			},
		]);
		expect(searchRepositoryCode).toHaveBeenCalledTimes(1);
		expect(searchRepositoryCode).toHaveBeenCalledWith(
			expect.objectContaining({ repo: "web-app" }),
		);
		expect(getGitHubAccessToken).not.toHaveBeenCalled();
	});

	it("preserves connector search notice in repositoriesSearched even with zero matches", async () => {
		getProjectReposForCodeSearch.mockResolvedValue([
			makeRepo({
				integrationId: "int-gh",
				provider: "GITHUB",
				owner: "example-org",
				repo: "web-app",
			}),
			makeRepo({
				integrationId: "int-bb",
				provider: "BITBUCKET",
				owner: "example-ws",
				repo: "billing-api",
			}),
		]);
		resolveFreshRepoTokenForRow.mockImplementation(
			async (row: { provider: string }) =>
				row.provider === "BITBUCKET"
					? {
							token: "bb-token",
							username: "dev@example.com",
							authMethod: "PAT",
							provider: "BITBUCKET",
						}
					: {
							token: "gh-token",
							authMethod: "OAUTH",
							provider: "GITHUB",
						},
		);
		searchRepositoryCode.mockImplementation(
			async (params: { provider: string }) =>
				params.provider === "BITBUCKET"
					? {
							results: [],
							notice: "Bitbucket code search only covers the repository's default branch.",
						}
					: { results: [] },
		);

		const response = await callPost({
			projectId: PROJECT_ID,
			action: "search",
			query: "missing",
		});

		expect(response.status).toBe(200);
		const json = await response.json();
		expect(json.repositoriesSearched).toEqual([
			{
				repository: "example-org/web-app",
				matchesFound: 0,
			},
			{
				repository: "example-ws/billing-api",
				matchesFound: 0,
				notice: "Bitbucket code search only covers the repository's default branch.",
			},
		]);
	});

	describe("one repository failing does not hide the others", () => {
		const repos = ["a", "b", "c"].map((name) =>
			makeRepo({
				integrationId: `int-${name}`,
				owner: "example-org",
				repo: name,
			}),
		);
		const notFound = {
			path: "src/x.ts",
			content: "",
			size: 0,
			encoding: "none",
			isBinary: false,
			isTruncated: false,
			error: { kind: "not_found", message: "Not found (HTTP 404)." },
		};
		const getFile = () =>
			callPost({
				projectId: PROJECT_ID,
				action: "get-file",
				path: "src/x.ts",
			});

		beforeEach(() => {
			getProjectReposForCodeSearch.mockResolvedValue(repos);
		});

		it("keeps searching when one repository's connection lookup throws", async () => {
			resolveFreshRepoTokenForRow.mockImplementation(
				async (repo: { repo: string }) => {
					if (repo.repo === "a") {
						throw new Error(
							"db timeout for secret-host.example.com",
						);
					}
					return { token: "valid-token", stale: false };
				},
			);
			searchRepositoryCode.mockResolvedValue({ results: [] });
			const { logger } = await import("@repo/logs");
			const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

			const response = await callPost(body);
			expect(response.status).toBe(200);
			const data = await response.json();
			expect(
				searchRepositoryCode.mock.calls.map(([args]) => args.repo),
			).toEqual(["b", "c"]);
			expect(data.unavailableRepositories).toEqual([
				{
					repository: "example-org/a",
					reason: "Could not load this repository's connection; try again shortly",
				},
			]);
			expect(JSON.stringify(data)).not.toContain("secret-host");
			expect(warn).toHaveBeenCalledWith(
				"[Internal Code Search] Credential resolution failed",
				{ repository: "example-org/a", errorClass: "Error" },
			);
			expect(JSON.stringify(warn.mock.calls)).not.toContain(
				"secret-host",
			);
			warn.mockRestore();
		});

		it("only calls a file missing in the repositories that were read", async () => {
			getRepositoryFile
				.mockRejectedValueOnce(new Error("socket hang up"))
				.mockResolvedValue(notFound);
			const someRead = await getFile();
			expect(someRead.status).toBe(404);
			expect((await someRead.json()).error).toBe(
				"File not found: src/x.ts across connected repositories: example-org/b, example-org/c. Other connected repositories could not be read, so this is not proof that the file does not exist there.",
			);

			const allRead = await getFile();
			expect((await allRead.json()).error).toBe(
				"File not found: src/x.ts across connected repositories: example-org/a, example-org/b, example-org/c",
			);
		});

		it("says to try again when every connection lookup fails", async () => {
			resolveFreshRepoTokenForRow.mockRejectedValue(new Error("db down"));
			const response = await callPost(body);
			expect(response.status).toBe(404);
			const data = await response.json();
			expect(data.error).toMatch(
				/^Could not load the repository connections\./,
			);
			expect(data.error).toContain("Try again shortly.");
			expect(data.error).not.toContain("Connect a repository");
			expect(data.unavailableRepositories).toHaveLength(3);
		});

		it("keeps the other repositories when the OAuth fallback throws", async () => {
			resolveFreshRepoTokenForRow.mockResolvedValue({
				token: null,
				stale: false,
			});
			getGitHubAccessToken
				.mockRejectedValueOnce(new Error("oauth store down"))
				.mockResolvedValueOnce("fallback-token");
			searchRepositoryCode.mockResolvedValue({ results: [] });

			const response = await callPost(body);
			expect(response.status).toBe(200);
			const data = await response.json();
			expect(
				searchRepositoryCode.mock.calls.map(([args]) => args.repo),
			).toEqual(["b", "c"]);
			expect(data.unavailableRepositories).toEqual([
				{
					repository: "example-org/a",
					reason: "Could not load this repository's connection; try again shortly",
				},
			]);
			// A failed fallback is not cached, so the next repository tries again.
			expect(getGitHubAccessToken).toHaveBeenCalledTimes(2);
		});

		it("does not call a file missing when a repository is unavailable", async () => {
			resolveFreshRepoTokenForRow.mockImplementation(
				async (repo: { repo: string }) =>
					repo.repo === "a"
						? { token: null, stale: false }
						: { token: "valid-token", stale: false },
			);
			getRepositoryFile.mockResolvedValue(notFound);
			const data = await (await getFile()).json();
			expect(data.error).toBe(
				"File not found: src/x.ts across connected repositories: example-org/b, example-org/c. Other connected repositories could not be read, so this is not proof that the file does not exist there.",
			);
			expect(data.unavailableRepositories).toHaveLength(1);
		});
	});
});
