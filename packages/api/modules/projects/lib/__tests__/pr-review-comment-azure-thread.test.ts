/**
 * Posting the review on Azure DevOps: the thread's status, and which
 * credential posts it.
 *
 *  - A project chooses whether the thread is posted Active (1), which a
 *    "resolve all comments" branch policy waits on, or Closed (4), which
 *    blocks nothing. The footer has to say which.
 *  - A later push re-activates the thread only when it was posted Active AND
 *    the project still asks for Active. A thread posted Closed is never
 *    re-opened.
 *  - A separate posting credential is used when one is chosen, and when it can
 *    no longer be used posting fails rather than falling back to the reading
 *    credential.
 *
 * Endpoints: https://learn.microsoft.com/rest/api/azure/devops/git/pull-request-threads
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	getPullRequestReviewForPosting,
	resolveFreshRepoToken,
	resolveBoundRepoCredential,
	fetchMock,
	setPosted,
	integrationFind,
	getProjectQaSettings,
	findPostedComment,
	findPostedThreadStatus,
} = vi.hoisted(() => ({
	integrationFind: vi.fn(),
	getPullRequestReviewForPosting: vi.fn(),
	resolveFreshRepoToken: vi.fn(),
	resolveBoundRepoCredential: vi.fn(),
	fetchMock: vi.fn(),
	setPosted: vi.fn(),
	getProjectQaSettings: vi.fn(),
	findPostedComment: vi.fn(),
	findPostedThreadStatus: vi.fn(),
}));

vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	getPullRequestReviewForPosting: (...a: unknown[]) =>
		getPullRequestReviewForPosting(...a),
	setPullRequestReviewPostedComment: (...a: unknown[]) => setPosted(...a),
	getProjectQaSettings: (...a: unknown[]) => getProjectQaSettings(...a),
	findPostedCommentForPullRequest: (...a: unknown[]) =>
		findPostedComment(...a),
	findPostedThreadStatus: (...a: unknown[]) => findPostedThreadStatus(...a),
}));
vi.mock("@repo/database/prisma/client", () => ({
	db: {
		projectRepositoryIntegration: {
			findFirst: (...a: unknown[]) => integrationFind(...a),
		},
	},
}));
vi.mock("@repo/integrations", () => ({
	resolveFreshRepoToken: (...a: unknown[]) => resolveFreshRepoToken(...a),
	resolveBoundRepoCredential: (...a: unknown[]) =>
		resolveBoundRepoCredential(...a),
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const { postReviewCommentForReview } = await import("../pr-review-comment");

const INPUT = {
	projectId: "proj-1",
	reviewId: "review-1",
	actingUserId: "user-1",
	reviewUrl: null,
};

const THREADS =
	"https://dev.azure.com/example-org/ExampleProject/_apis/git/repositories/Example.Repo/pullRequests/42/threads";

/** Thread 7, comment 1, packed the way the id column stores it. */
const PACKED = 7 * 1_000_000 + 1;

const REVIEW = {
	id: "review-1",
	provider: "AZURE_DEVOPS",
	repoOwner: "example-org",
	repoName: "Example.Repo",
	prNumber: 42,
	integrationId: "integration-1",
	organizationId: "org-1",
	postedCommentId: null as bigint | null,
	qaAnalysedAt: new Date("2026-12-01T00:00:00.000Z"),
	architectureAnalysedAt: new Date("2026-12-01T00:00:00.000Z"),
	findings: [],
};

function ok(body: unknown) {
	return { ok: true, status: 200, json: async () => body };
}

function settings(threadStatus: "ACTIVE" | "CLOSED") {
	getProjectQaSettings.mockResolvedValue({
		prReviewQaLensEnabled: true,
		prReviewArchitectureLensEnabled: true,
		prReviewAzureThreadStatus: threadStatus,
	});
}

function withRecordedThread(postedStatus: "ACTIVE" | "CLOSED" | null) {
	getPullRequestReviewForPosting.mockResolvedValue({
		...REVIEW,
		postedCommentId: BigInt(PACKED),
	});
	findPostedThreadStatus.mockResolvedValue(postedStatus);
}

function sentBody(call: number): Record<string, unknown> {
	return JSON.parse(fetchMock.mock.calls[call][1].body);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("fetch", fetchMock);
	getPullRequestReviewForPosting.mockResolvedValue(REVIEW);
	resolveFreshRepoToken.mockResolvedValue({ token: "read-token" });
	integrationFind.mockResolvedValue({
		provider: "AZURE_DEVOPS",
		repositoryUrl:
			"https://dev.azure.com/example-org/ExampleProject/_git/Example.Repo",
		azureOrganization: "example-org",
		reviewPostingCredentialId: null,
	});
	settings("CLOSED");
	findPostedComment.mockResolvedValue(null);
	findPostedThreadStatus.mockResolvedValue(null);
});

describe("creating the thread", () => {
	it("posts it Closed (4) by default, with the advisory footer", async () => {
		fetchMock.mockResolvedValueOnce(ok({ id: 7, comments: [{ id: 1 }] }));

		await postReviewCommentForReview(INPUT);

		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe(`${THREADS}?api-version=7.1`);
		expect(init.method).toBe("POST");
		const body = sentBody(0) as {
			status: number;
			comments: Array<{ content: string }>;
		};
		expect(body.status).toBe(4);
		expect(body.comments[0]?.content).toContain(
			"Advisory only — this comment blocks nothing.",
		);
		expect(setPosted).toHaveBeenCalledWith({
			id: "review-1",
			projectId: "proj-1",
			commentId: PACKED,
			threadStatus: "CLOSED",
		});
	});

	it("posts it Active (1) when the project chose Active, and says it blocks", async () => {
		settings("ACTIVE");
		fetchMock.mockResolvedValueOnce(ok({ id: 7, comments: [{ id: 1 }] }));

		await postReviewCommentForReview(INPUT);

		const body = sentBody(0) as {
			status: number;
			comments: Array<{ content: string }>;
		};
		expect(body.status).toBe(1);
		expect(body.comments[0]?.content).not.toContain("blocks nothing");
		expect(body.comments[0]?.content).toContain("active thread");
		expect(setPosted).toHaveBeenCalledWith(
			expect.objectContaining({ threadStatus: "ACTIVE" }),
		);
	});
});

describe("editing on a later push", () => {
	it("re-activates a thread posted Active while the project still asks for Active", async () => {
		settings("ACTIVE");
		withRecordedThread("ACTIVE");
		fetchMock.mockResolvedValue(ok({}));

		await postReviewCommentForReview(INPUT);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(fetchMock.mock.calls[0][0]).toBe(
			`${THREADS}/7/comments/1?api-version=7.1`,
		);
		expect(fetchMock.mock.calls[1][0]).toBe(`${THREADS}/7?api-version=7.1`);
		expect(fetchMock.mock.calls[1][1].method).toBe("PATCH");
		expect(sentBody(1)).toEqual({ status: 1 });
		expect(setPosted).toHaveBeenCalledWith(
			expect.objectContaining({ threadStatus: "ACTIVE" }),
		);
	});

	it.each([
		["posted Closed, project now Active", "CLOSED", "ACTIVE"],
		["posted Active, project now Closed", "ACTIVE", "CLOSED"],
		["posted before the status was recorded", null, "ACTIVE"],
	] as const)(
		"does not re-open a thread %s",
		async (_name, posted, chosen) => {
			settings(chosen);
			withRecordedThread(posted);
			fetchMock.mockResolvedValue(ok({}));

			await postReviewCommentForReview(INPUT);

			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(fetchMock.mock.calls[0][0]).toContain("/comments/1");
			// The status it was posted with is carried forward, so the next push
			// can still tell; a thread from before the column was posted Closed.
			expect(setPosted).toHaveBeenCalledWith(
				expect.objectContaining({ threadStatus: posted ?? "CLOSED" }),
			);
		},
	);

	it("asks for the status of exactly the recorded thread", async () => {
		withRecordedThread("CLOSED");
		fetchMock.mockResolvedValue(ok({}));

		await postReviewCommentForReview(INPUT);

		expect(findPostedThreadStatus).toHaveBeenCalledWith({
			projectId: "proj-1",
			provider: "AZURE_DEVOPS",
			repoOwner: "example-org",
			repoName: "Example.Repo",
			prNumber: 42,
			commentId: PACKED,
		});
	});
});

describe("the posting credential", () => {
	it("posts with the chosen posting credential, not the reading one", async () => {
		integrationFind.mockResolvedValue({
			provider: "AZURE_DEVOPS",
			repositoryUrl:
				"https://dev.azure.com/example-org/ExampleProject/_git/Example.Repo",
			azureOrganization: "example-org",
			reviewPostingCredentialId: "cred-post",
		});
		resolveBoundRepoCredential.mockResolvedValue({ token: "post-token" });
		fetchMock.mockResolvedValueOnce(ok({ id: 7, comments: [{ id: 1 }] }));

		await postReviewCommentForReview(INPUT);

		expect(resolveBoundRepoCredential).toHaveBeenCalledWith({
			integrationId: "integration-1",
			provider: "AZURE_DEVOPS",
			credentialId: "cred-post",
		});
		expect(resolveFreshRepoToken).not.toHaveBeenCalled();
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
			`Basic ${Buffer.from(":post-token").toString("base64")}`,
		);
	});

	it("fails without falling back when the posting credential can no longer be used", async () => {
		integrationFind.mockResolvedValue({
			provider: "AZURE_DEVOPS",
			repositoryUrl:
				"https://dev.azure.com/example-org/ExampleProject/_git/Example.Repo",
			azureOrganization: "example-org",
			reviewPostingCredentialId: "cred-revoked",
		});
		resolveBoundRepoCredential.mockResolvedValue({
			token: null,
			credentialFault: "ABSENT",
		});

		await expect(postReviewCommentForReview(INPUT)).rejects.toThrow(
			/posting reviews can no longer be used/,
		);
		expect(resolveFreshRepoToken).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("posts with the reading credential when none is chosen", async () => {
		fetchMock.mockResolvedValueOnce(ok({ id: 7, comments: [{ id: 1 }] }));

		await postReviewCommentForReview(INPUT);

		expect(resolveBoundRepoCredential).not.toHaveBeenCalled();
		expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(
			`Basic ${Buffer.from(":read-token").toString("base64")}`,
		);
	});
});
