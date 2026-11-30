import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { implementationScopeHash } from "@repo/database/src/implementation-scope";

const mocks = vi.hoisted(() => ({
	count: vi.fn(),
	runs: vi.fn(),
	repository: vi.fn(),
	token: vi.fn(),
	read: vi.fn(),
	save: vi.fn(),
}));
vi.mock("@repo/database", async () => ({
	db: {
		codingRun: { count: mocks.count, findMany: mocks.runs },
		projectRepositoryIntegration: { findFirst: mocks.repository },
	},
	implementationScopeHash: (
		await import("@repo/database/src/implementation-scope")
	).implementationScopeHash,
	saveStoryImplementationCandidate: mocks.save,
	TERMINAL_DRAFTING_STAGES: ["DECLINED", "CLOSED"],
}));
vi.mock("@repo/connectors", () => ({ readGitHubPullRequestMerge: mocks.read }));
vi.mock("@repo/integrations/repo-auth", () => ({
	resolveFreshRepoToken: mocks.token,
}));

import { scanImplementationCandidates } from "../implementation-candidates";

function run(organizationId: string | null = "org") {
	const story = {
		projectId: "project",
		title: "Example feature",
		description: "Scope",
		acceptanceCriteria: "Result",
		kind: "FEATURE",
		lastEditedAt: null,
		createdAt: new Date("2026-11-01T00:00:00Z"),
	};
	return {
		id: "run",
		projectId: "project",
		storyId: "story",
		userId: "owner",
		organizationId,
		repositoryOwner: "example-org",
		repositoryName: "example-repo",
		repositoryUrl: "https://github.com/example-org/example-repo",
		pullRequestNumber: 42,
		pullRequestUrl: "https://github.com/example-org/example-repo/pull/42",
		implementationScopeHash: implementationScopeHash(story),
		createdAt: new Date("2026-11-10T00:00:00Z"),
		project: { organizationId, userId: "owner" },
		story,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-11-28T03:20:00Z"));
	mocks.count.mockResolvedValue(1);
	mocks.runs.mockResolvedValue([run()]);
	mocks.repository.mockResolvedValue({
		id: "repo",
		repositoryOwner: "example-org",
		repositoryName: "example-repo",
		repositoryUrl: "https://github.com/example-org/example-repo",
		defaultBranch: "integration",
		configuredByUserId: "configurer",
	});
	mocks.token.mockResolvedValue({ token: "synthetic-token" });
	mocks.read.mockResolvedValue({
		ok: true,
		merge: {
			pullRequestNumber: 42,
			pullRequestUrl: run().pullRequestUrl,
			baseBranch: "integration",
			mergeCommitSha: "a".repeat(40),
			mergedAt: "2026-11-20T00:00:00Z",
		},
	});
});
afterEach(() => vi.useRealTimers());

describe("scheduled implementation candidate evidence", () => {
	it("qualifies an exact current scope and provider-confirmed integration merge", async () => {
		expect(await scanImplementationCandidates()).toEqual({
			checked: 1,
			candidates: 1,
			unavailable: 0,
		});
		expect(mocks.token).toHaveBeenCalledWith({
			integrationId: "repo",
			projectId: "project",
			userId: "configurer",
			organizationId: "org",
			expectedRepository: {
				url: "https://github.com/example-org/example-repo",
				organizationId: "org",
			},
		});
		expect(mocks.save).toHaveBeenCalledWith(
			expect.objectContaining({
				storyId: "story",
				projectId: "project",
				integrationBranch: "integration",
				scopeHash: run().implementationScopeHash,
				mergeCommitSha: "a".repeat(40),
			}),
		);
		expect(mocks.runs.mock.calls[0][0]).toMatchObject({
			take: 50,
			where: {
				kind: "IMPLEMENT",
				storyTaskId: null,
				implementationScopeHash: { not: null },
				project: {
					status: "ACTIVE",
					deletedAt: null,
					organization: { deletedAt: null },
				},
			},
		});
		expect(mocks.repository.mock.calls[0][0].where.project).toEqual({
			organizationId: "org",
			status: "ACTIVE",
			deletedAt: null,
			organization: { deletedAt: null },
		});
	});

	it("does not infer the destination from the coding run or accept another branch", async () => {
		mocks.read.mockResolvedValue({
			ok: true,
			merge: { baseBranch: "feature/other" },
		});
		expect(await scanImplementationCandidates()).toMatchObject({
			candidates: 0,
		});
		expect(mocks.save).not.toHaveBeenCalled();
	});

	it("preserves tenant scope and refuses a cross-project or cross-organization run", async () => {
		const record = run();
		mocks.runs.mockResolvedValue([
			{
				...record,
				project: { ...record.project, organizationId: "other-org" },
			},
		]);
		await scanImplementationCandidates();
		expect(mocks.read).not.toHaveBeenCalled();
		expect(mocks.save).not.toHaveBeenCalled();
		mocks.runs.mockResolvedValue([
			{
				...record,
				story: { ...record.story, projectId: "other-project" },
			},
		]);
		await scanImplementationCandidates();
		expect(mocks.read).not.toHaveBeenCalled();
	});

	it("fails closed when the run has no organization", async () => {
		mocks.runs.mockResolvedValue([run(null)]);
		await scanImplementationCandidates();
		expect(mocks.repository).not.toHaveBeenCalled();
		expect(mocks.token).not.toHaveBeenCalled();
		expect(mocks.save).not.toHaveBeenCalled();
	});

	it("skips edited scope and a general issue link", async () => {
		const record = run();
		mocks.runs.mockResolvedValue([
			{
				...record,
				story: { ...record.story, acceptanceCriteria: "New result" },
			},
			{
				...record,
				pullRequestUrl:
					"https://github.com/example-org/example-repo/issues/42",
			},
		]);
		await scanImplementationCandidates();
		expect(mocks.read).not.toHaveBeenCalled();
	});

	it("reports a provider failure without altering the work item or earlier evidence", async () => {
		mocks.read.mockResolvedValue({ ok: false, outcome: "unauthorized" });
		expect(await scanImplementationCandidates()).toEqual({
			checked: 1,
			candidates: 0,
			unavailable: 1,
		});
		expect(mocks.save).not.toHaveBeenCalled();
	});

	it("finishes an empty scan without provider reads or writes", async () => {
		mocks.count.mockResolvedValue(0);
		expect(await scanImplementationCandidates()).toEqual({
			checked: 0,
			candidates: 0,
			unavailable: 0,
		});
		expect(mocks.runs).not.toHaveBeenCalled();
		expect(mocks.read).not.toHaveBeenCalled();
		expect(mocks.save).not.toHaveBeenCalled();
	});
});
