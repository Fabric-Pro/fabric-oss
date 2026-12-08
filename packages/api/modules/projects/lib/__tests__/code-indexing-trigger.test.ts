/**
 * Tests for the per-repo code-indexing trigger. Locks the contract that makes
 * multi-repo indexing + per-repo persistence work:
 *   - gated off unless the project's code search mode is RAG
 *   - repositories left out of code search are never indexed
 *   - one workflow started per ACTIVE integration (multi-repo)
 *   - a single integration can be targeted (manual re-index / push)
 *   - a repo without a usable token is skipped, not fatal
 *   - the legacy null-integration OAuth fallback still starts a run
 *   - cancel reads the INDEXING row's workflowId and cancels it
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const legacyCredential = vi.hoisted(() => vi.fn());
const rowToken = vi.hoisted(() => vi.fn());

vi.mock("@repo/integrations/repo-auth", async (original) => {
	const actual =
		await original<typeof import("@repo/integrations/repo-auth")>();
	rowToken.mockImplementation(actual.resolveFreshRepoTokenForRow);
	return {
		...actual,
		resolveLegacyCodeIndexCredential: legacyCredential,
		resolveFreshRepoTokenForRow: rowToken,
	};
});

// `workflow.start` resolves to a WorkflowHandle; the Job Hub row records
// its firstExecutionRunId.
const mockStart = vi.fn(async () => ({
	firstExecutionRunId: "run-1",
}));
const mockGetHandle = vi.fn();
const mockGetTemporalClient = vi.fn(async () => ({
	workflow: { start: mockStart, getHandle: mockGetHandle },
}));

const mockRagFindUnique = vi.fn();
const mockProjectFindUnique = vi.fn();
const mockGetProjectReposForCodeSearch = vi.fn();
const mockGetProjectCodeIndexes = vi.fn();
const mockParseRepoUrl = vi.fn();
const mockDecryptApiKey = vi.fn((v: string) => `dec(${v})`);
const mockFailBackgroundJob = vi.fn(async () => undefined);

vi.mock("@repo/database", () => ({
	// Job Hub telemetry — the trigger now opens a BackgroundJob row before
	// starting each workflow. Stubbed so these tests keep asserting the start
	// behavior, not the bookkeeping.
	createBackgroundJob: vi.fn(async () => "job-1"),
	failBackgroundJob: (...a: unknown[]) => mockFailBackgroundJob(...(a as [])),
	seedSteps: (keys: string[]) =>
		keys.map((key) => ({ key, status: "pending" })),
	db: {
		projectRagSettings: {
			findUnique: (...a: unknown[]) => mockRagFindUnique(...a),
		},
		project: {
			findUnique: (...a: unknown[]) => mockProjectFindUnique(...a),
		},
	},
	getProjectReposForCodeSearch: (...a: unknown[]) =>
		mockGetProjectReposForCodeSearch(...a),
	getProjectCodeIndexes: (...a: unknown[]) => mockGetProjectCodeIndexes(...a),
	parseRepoUrl: (...a: unknown[]) => mockParseRepoUrl(...a),
}));

vi.mock("@repo/utils", () => ({
	decryptApiKey: (...a: unknown[]) => mockDecryptApiKey(...(a as [string])),
}));

vi.mock("@repo/temporal", () => ({
	getTemporalClient: () => mockGetTemporalClient(),
}));

vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (o: unknown) => o,
}));

async function load() {
	return import("../code-indexing-trigger");
}

function repo(id: string, over: Record<string, unknown> = {}) {
	return {
		integrationId: id,
		provider: "GITHUB",
		owner: "acme",
		repo: id,
		branch: "main",
		repositoryUrl: `https://github.com/acme/${id}`,
		encryptedAccessToken: `tok-${id}`,
		encryptedPat: null,
		includedInCodeSearch: true,
		...over,
	};
}

const baseOpts = {
	projectId: "proj-1",
	userId: "user-1",
	organizationId: null,
};

beforeEach(() => {
	vi.clearAllMocks();
	mockRagFindUnique.mockResolvedValue({ codeSearchMode: "RAG" });
	// The trigger derives the tenant from the project itself.
	mockProjectFindUnique.mockResolvedValue({ organizationId: null });
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("startCodeIndexingForProject", () => {
	it.each(["OFF", "CODE_SEARCH"])(
		"no-ops when the code search mode is %s",
		async (mode) => {
			mockRagFindUnique.mockResolvedValue({ codeSearchMode: mode });
			const { startCodeIndexingForProject } = await load();
			const result = await startCodeIndexingForProject(baseOpts);
			expect(result.disabledReason).toBe("code-search-disabled");
			expect(mockStart).not.toHaveBeenCalled();
		},
	);

	it("never indexes a repository left out of code search", async () => {
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("a"),
			repo("b", { includedInCodeSearch: false }),
		]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject(baseOpts);
		expect(result.started).toBe(1);
		expect(
			mockStart.mock.calls.map((c) => c[1].args[0].integrationId),
		).toEqual(["a"]);
	});

	it("does not fall back to the legacy repository when every one is left out", async () => {
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("a", { includedInCodeSearch: false }),
		]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject(baseOpts);
		expect(result.started).toBe(0);
		expect(mockProjectFindUnique).toHaveBeenCalledTimes(1);
		expect(mockStart).not.toHaveBeenCalled();
	});

	it("starts one workflow per ACTIVE integration (multi-repo)", async () => {
		vi.stubEnv("CODE_INDEXING_OMIT_REPO_TOKEN", "false");
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("a"),
			repo("b"),
		]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject(baseOpts);
		expect(result.started).toBe(2);
		expect(mockStart).toHaveBeenCalledTimes(2);
		// Each start carries its own integrationId + workflowId.
		const ids = mockStart.mock.calls.map((c) => c[1].args[0].integrationId);
		expect(ids).toEqual(["a", "b"]);
		for (const [, options] of mockStart.mock.calls) {
			expect(options.args[0]).not.toHaveProperty("token");
		}
		// Stable per-repo workflow id (no timestamp) + supersede policy.
		const wfIds = mockStart.mock.calls.map((c) => c[1].workflowId);
		expect(wfIds).toEqual(["code-index-proj-1-a", "code-index-proj-1-b"]);
		expect(mockStart.mock.calls[0][1].workflowIdConflictPolicy).toBe(
			"TERMINATE_EXISTING",
		);
	});

	it("targets a single integration when repositoryIntegrationId is given", async () => {
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("a"),
			repo("b"),
		]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject({
			...baseOpts,
			repositoryIntegrationId: "b",
		});
		expect(result.started).toBe(1);
		expect(mockStart).toHaveBeenCalledTimes(1);
		expect(mockStart.mock.calls[0][1].args[0].integrationId).toBe("b");
	});

	it("starts a Bitbucket repository like any other provider", async () => {
		rowToken.mockResolvedValueOnce({
			token: "bb-token",
			username: "dev@example.com",
		});
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("bb", {
				provider: "BITBUCKET",
				repositoryUrl: "https://bitbucket.org/example-ws/bb",
			}),
		]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject(baseOpts);
		expect(result.started).toBe(1);
		expect(result.skipped).toEqual([]);
		expect(mockStart.mock.calls[0][1].args[0]).toMatchObject({
			integrationId: "bb",
			provider: "BITBUCKET",
			repositoryUrl: "https://bitbucket.org/example-ws/bb",
		});
	});

	it("skips a repo with no usable token instead of failing", async () => {
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("a", { encryptedAccessToken: null, encryptedPat: null }),
			repo("b"),
		]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject(baseOpts);
		expect(result.started).toBe(1);
		expect(result.skipped).toEqual([
			{ repositoryIntegrationId: "a", reason: "no-token" },
		]);
	});

	it("skips a per-repo start whose URL carries credentials", async () => {
		const repositoryUrl = new URL(
			"https://github.com/example-org/example-repo",
		);
		repositoryUrl.username = "example-user";
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("a", {
				repositoryUrl: repositoryUrl.href,
			}),
		]);
		const { startCodeIndexingForProject } = await load();
		expect(await startCodeIndexingForProject(baseOpts)).toEqual({
			started: 0,
			skipped: [
				{
					repositoryIntegrationId: "a",
					reason: "invalid-repository-url",
				},
			],
		});
		expect(mockStart).not.toHaveBeenCalled();
	});

	it("does not fall back to legacy when a missing integration is targeted", async () => {
		mockGetProjectReposForCodeSearch.mockResolvedValue([repo("a")]);
		const { startCodeIndexingForProject } = await load();
		const result = await startCodeIndexingForProject({
			...baseOpts,
			repositoryIntegrationId: "does-not-exist",
		});
		expect(result.started).toBe(0);
		// No workflow started, and the legacy fallback is not entered.
		expect(mockStart).not.toHaveBeenCalled();
		expect(legacyCredential).not.toHaveBeenCalled();
	});

	function setLegacyProject(
		repositoryUrl = "https://github.com/acme/legacy",
	) {
		mockGetProjectReposForCodeSearch.mockResolvedValue([]);
		mockProjectFindUnique.mockResolvedValue({
			organizationId: "org-1",
			repositoryUrl,
		});
		mockParseRepoUrl.mockReturnValue({
			provider: "GITHUB",
			owner: "acme",
			name: "legacy",
		});
		legacyCredential.mockResolvedValue({
			status: "resolved",
			token: "legacy-token",
		});
	}

	it.each([undefined, "false", "true", "FALSE"])(
		"starts legacy OAuth with rollback value %s",
		async (value) => {
			vi.stubEnv("CODE_INDEXING_OMIT_REPO_TOKEN", value);
			setLegacyProject();
			const { startCodeIndexingForProject } = await load();
			const result = await startCodeIndexingForProject(baseOpts);
			expect(result.started).toBe(1);
			const arg = mockStart.mock.calls[0][1].args[0];
			// Legacy row = no integrationId.
			expect(arg.integrationId).toBeUndefined();
			if (value === "false") {
				expect(arg.token).toBe("legacy-token");
			} else {
				expect(arg).not.toHaveProperty("token");
			}
			expect(mockStart.mock.calls[0][1].workflowId).toBe(
				"code-index-proj-1-legacy",
			);
		},
	);

	it.each(["missing", "not-member"])(
		"does not start a legacy repo with credential status %s",
		async (status) => {
			setLegacyProject();
			legacyCredential.mockResolvedValue({ status });
			const { startCodeIndexingForProject } = await load();
			expect(await startCodeIndexingForProject(baseOpts)).toEqual({
				started: 0,
				skipped: [],
			});
			expect(mockStart).not.toHaveBeenCalled();
		},
	);

	it("does not start a legacy repo whose stored URL carries credentials", async () => {
		setLegacyProject("https://example-user@example.com/example-repo");
		const { startCodeIndexingForProject } = await load();
		expect((await startCodeIndexingForProject(baseOpts)).started).toBe(0);
		expect(legacyCredential).not.toHaveBeenCalled();
		expect(mockStart).not.toHaveBeenCalled();
	});

	it("does not start a legacy repo without an organization", async () => {
		setLegacyProject();
		mockProjectFindUnique.mockResolvedValue({
			organizationId: null,
			repositoryUrl: "https://github.com/example-org/example-repo",
		});
		const { startCodeIndexingForProject } = await load();
		expect((await startCodeIndexingForProject(baseOpts)).started).toBe(0);
		expect(legacyCredential).not.toHaveBeenCalled();
	});

	it("does not start a legacy repo whose organization changed during the request", async () => {
		setLegacyProject();
		mockProjectFindUnique.mockResolvedValueOnce({
			organizationId: "other-org",
		});
		const { startCodeIndexingForProject } = await load();
		expect((await startCodeIndexingForProject(baseOpts)).started).toBe(0);
		expect(legacyCredential).not.toHaveBeenCalled();
	});

	it("does not start a legacy project with no saved URL", async () => {
		setLegacyProject("");
		const { startCodeIndexingForProject } = await load();
		expect((await startCodeIndexingForProject(baseOpts)).started).toBe(0);
		expect(legacyCredential).not.toHaveBeenCalled();
	});
});

// Fizzy #2939: a workflow started with `planEligible: true` runs every AI
// step on the starting member's own ChatGPT plan. Indexing is bulk work — its
// summaries would burn the member's plan window — so it must never carry the
// flag, not even when a person's click inside a browser request starts it.
describe("startCodeIndexingForProject — never on a member's ChatGPT plan", () => {
	it("starts indexing without planEligible, even inside a person's request", async () => {
		const { runWithAiInteractiveContext } = await import(
			"@repo/ai/lib/chatgpt-plan/interactive-context"
		);
		mockGetProjectReposForCodeSearch.mockResolvedValue([repo("a")]);
		const { startCodeIndexingForProject } = await load();
		await runWithAiInteractiveContext({ userId: baseOpts.userId }, () =>
			startCodeIndexingForProject(baseOpts),
		);
		expect(mockStart).toHaveBeenCalledTimes(1);
		expect(mockStart.mock.calls[0][1].args[0]).not.toHaveProperty(
			"planEligible",
		);
	});
});

describe("cancelCodeIndexingForRepo", () => {
	it("cancels the INDEXING row's workflow for the given repo", async () => {
		const cancel = vi.fn(async () => {});
		const result = vi.fn(async () => {});
		mockGetHandle.mockReturnValue({ cancel, result });
		mockGetProjectCodeIndexes.mockResolvedValue([
			{
				repositoryIntegrationId: "a",
				status: "INDEXING",
				workflowId: "wf-a",
			},
			{
				repositoryIntegrationId: "b",
				status: "READY",
				workflowId: "wf-b",
			},
		]);
		const { cancelCodeIndexingForRepo } = await load();
		await cancelCodeIndexingForRepo({
			projectId: "proj-1",
			repositoryIntegrationId: "a",
		});
		expect(mockGetHandle).toHaveBeenCalledWith("wf-a");
		expect(cancel).toHaveBeenCalled();
	});

	it("closes the Job Hub row even when no INDEXING row exists yet", async () => {
		// The API opens the job row the moment `workflow.start` returns, while
		// INDEXING is written later by the worker. Cancelling in that window
		// used to hit the early return and leave the job RUNNING until the
		// watchdog mislabelled it "Timed out".
		mockGetProjectCodeIndexes.mockResolvedValue([]);
		const { cancelCodeIndexingForRepo } = await load();

		await cancelCodeIndexingForRepo({
			projectId: "proj-1",
			repositoryIntegrationId: "a",
		});

		expect(mockFailBackgroundJob).toHaveBeenCalledWith(
			expect.objectContaining({
				workflowId: "code-index-proj-1-a",
				sourceId: "a",
			}),
			expect.objectContaining({ errorClass: "Cancelled" }),
		);
	});

	it("gives the cancelled job a reason a user can read", async () => {
		mockGetProjectCodeIndexes.mockResolvedValue([]);
		const { cancelCodeIndexingForRepo } = await load();

		await cancelCodeIndexingForRepo({
			projectId: "proj-1",
			repositoryIntegrationId: null,
		});

		// FR6: the panel renders this verbatim.
		expect(mockFailBackgroundJob).toHaveBeenCalledWith(
			expect.objectContaining({ workflowId: "code-index-proj-1-legacy" }),
			expect.objectContaining({
				error: expect.stringContaining("Cancelled"),
			}),
		);
	});

	it("no-ops when the repo has no INDEXING row", async () => {
		mockGetProjectCodeIndexes.mockResolvedValue([
			{
				repositoryIntegrationId: "a",
				status: "READY",
				workflowId: "wf-a",
			},
		]);
		const { cancelCodeIndexingForRepo } = await load();
		await cancelCodeIndexingForRepo({
			projectId: "proj-1",
			repositoryIntegrationId: "a",
		});
		expect(mockGetHandle).not.toHaveBeenCalled();
	});
});

describe("startCodeIndexingForUnindexedRepos", () => {
	it("indexes only included repositories without a usable index", async () => {
		mockGetProjectReposForCodeSearch.mockResolvedValue([
			repo("ready"),
			repo("failed"),
			repo("new"),
			repo("left-out", { includedInCodeSearch: false }),
		]);
		mockGetProjectCodeIndexes.mockResolvedValue([
			{ repositoryIntegrationId: "ready", status: "READY" },
			{ repositoryIntegrationId: "failed", status: "FAILED" },
		]);
		const { startCodeIndexingForUnindexedRepos } = await load();
		const started = await startCodeIndexingForUnindexedRepos(baseOpts);
		expect(started).toBe(2);
		expect(
			mockStart.mock.calls.map((c) => c[1].args[0].integrationId),
		).toEqual(["failed", "new"]);
	});
});
