import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readGitHubPullRequestMerge } from "../repository-pull-requests";

const fetchMock = vi.fn();
const input = {
	token: "synthetic-token",
	owner: "example-org",
	repo: "example-repo",
	repositoryUrl: "https://github.com/example-org/example-repo",
	pullRequestNumber: 42,
};
const merged = {
	number: 42,
	merged: true,
	merged_at: "2026-11-20T11:00:00Z",
	merge_commit_sha: "a".repeat(40),
	base: {
		ref: "integration",
		repo: { full_name: "example-org/example-repo" },
	},
	html_url: "https://untrusted.example/42",
};

beforeEach(() => {
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockResolvedValue(new Response(JSON.stringify(merged)));
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

describe("GitHub implementation merge evidence", () => {
	it("reads an exact PR and constructs its evidence URL from the connected repository", async () => {
		const result = await readGitHubPullRequestMerge(input);
		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.github.com/repos/example-org/example-repo/pulls/42",
			expect.objectContaining({ signal: expect.any(AbortSignal) }),
		);
		expect(result).toEqual({
			ok: true,
			merge: {
				pullRequestNumber: 42,
				pullRequestUrl: `${input.repositoryUrl}/pull/42`,
				baseBranch: "integration",
				mergeCommitSha: merged.merge_commit_sha,
				mergedAt: merged.merged_at,
			},
		});
	});

	it.each([
		{ ...merged, number: 43 },
		{
			...merged,
			base: { ref: "integration", repo: { full_name: "other/repo" } },
		},
		{ ...merged, merge_commit_sha: null },
		{ ...merged, merged_at: "invalid" },
		{ ...merged, base: null },
	])("refuses incomplete or mismatched provider evidence", async (body) => {
		fetchMock.mockResolvedValue(new Response(JSON.stringify(body)));
		expect(await readGitHubPullRequestMerge(input)).toEqual({
			ok: false,
			outcome: "unreachable",
		});
	});

	it("does not interpret a closed, unmerged PR as implementation", async () => {
		fetchMock.mockResolvedValue(
			new Response(
				JSON.stringify({ number: 42, merged: false, state: "closed" }),
			),
		);
		expect(await readGitHubPullRequestMerge(input)).toEqual({
			ok: true,
			merge: null,
		});
	});

	it("returns an explicit unavailable result for an authorization failure", async () => {
		fetchMock.mockResolvedValue(new Response("", { status: 403 }));
		expect(await readGitHubPullRequestMerge(input)).toEqual({
			ok: false,
			outcome: "unauthorized",
		});
	});

	it("refuses an invalid PR number before sending the credential", async () => {
		expect(
			await readGitHubPullRequestMerge({
				...input,
				pullRequestNumber: -1,
			}),
		).toEqual({ ok: false, outcome: "unreachable" });
		expect(fetchMock).not.toHaveBeenCalled();
	});
});
