import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCompareRepositoryCommits = vi.fn();

vi.mock("@repo/connectors", () => ({
	compareRepositoryCommits: (...a: unknown[]) =>
		mockCompareRepositoryCommits(...a),
	parseAdoRepositoryUrl: () => null,
}));

const { compareIndexedCommitToHead } = await import("../repo-compare");

beforeEach(() => {
	vi.clearAllMocks();
	mockCompareRepositoryCommits.mockResolvedValue({ status: "identical" });
});

describe("compareIndexedCommitToHead", () => {
	it("passes the Bitbucket account email beside the token", async () => {
		await compareIndexedCommitToHead({
			repo: {
				provider: "BITBUCKET",
				repositoryOwner: "example-ws",
				repositoryName: "widgets",
				repositoryUrl: "https://bitbucket.org/example-ws/widgets",
				azureOrganization: null,
			},
			token: "bb-token",
			email: "dev@example.com",
			base: "base-sha",
			head: "main",
		});

		expect(mockCompareRepositoryCommits).toHaveBeenCalledWith({
			provider: "BITBUCKET",
			token: "bb-token",
			email: "dev@example.com",
			owner: "example-ws",
			repo: "widgets",
			base: "base-sha",
			head: "main",
			azureProject: undefined,
		});
	});

	it("sends no email when the caller has none", async () => {
		await compareIndexedCommitToHead({
			repo: {
				provider: "GITHUB",
				repositoryOwner: "example-org",
				repositoryName: "widgets",
				repositoryUrl: "https://github.com/example-org/widgets",
				azureOrganization: null,
			},
			token: "gh-token",
			base: "base-sha",
			head: "main",
		});

		expect(
			mockCompareRepositoryCommits.mock.calls[0][0].email,
		).toBeUndefined();
	});
});
