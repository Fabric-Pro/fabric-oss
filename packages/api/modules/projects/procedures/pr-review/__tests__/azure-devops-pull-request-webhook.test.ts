/**
 * The Azure DevOps pull-request webhook: how a service-hook delivery proves it
 * holds the project's secret, which deliveries are worth a review, and the
 * property that matters most for cost — a delivery that changes no code reads
 * nothing from Azure DevOps and calls no model.
 *
 * Payload shape from the service hook events reference:
 * https://learn.microsoft.com/azure/devops/service-hooks/events
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	findAllByRepoUrl,
	findActiveProjectRepoIntegrationsByProvider,
	findReviewedHead,
	getProjectQaSettings,
	getProjectQaWebhookConfiguration,
	recordPrReviewWebhookDelivery,
	completePrReviewWebhookDelivery,
	decryptApiKey,
	runAutomaticPrReview,
	runInBackground,
	fetchMock,
} = vi.hoisted(() => ({
	findAllByRepoUrl: vi.fn(),
	findActiveProjectRepoIntegrationsByProvider: vi.fn(),
	findReviewedHead: vi.fn(),
	getProjectQaSettings: vi.fn(),
	getProjectQaWebhookConfiguration: vi.fn(),
	recordPrReviewWebhookDelivery: vi.fn(),
	completePrReviewWebhookDelivery: vi.fn(),
	decryptApiKey: vi.fn(),
	runAutomaticPrReview: vi.fn(),
	runInBackground: vi.fn(),
	fetchMock: vi.fn(),
}));

vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	findAllByRepoUrl: (...a: unknown[]) => findAllByRepoUrl(...a),
	findActiveProjectRepoIntegrationsByProvider: (...a: unknown[]) =>
		findActiveProjectRepoIntegrationsByProvider(...a),
	findReviewedHead: (...a: unknown[]) => findReviewedHead(...a),
	getProjectQaSettings: (...a: unknown[]) => getProjectQaSettings(...a),
	getProjectQaWebhookConfiguration: (...a: unknown[]) =>
		getProjectQaWebhookConfiguration(...a),
	recordPrReviewWebhookDelivery: (...a: unknown[]) =>
		recordPrReviewWebhookDelivery(...a),
	completePrReviewWebhookDelivery: (...a: unknown[]) =>
		completePrReviewWebhookDelivery(...a),
}));
vi.mock("@repo/utils", async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	decryptApiKey: (...a: unknown[]) => decryptApiKey(...a),
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../../weave/lib/run-in-background", () => ({
	runInBackground: (p: Promise<unknown>) => runInBackground(p),
}));
vi.mock("../../../lib/pr-review-run", () => ({
	runAutomaticPrReview: (...a: unknown[]) => runAutomaticPrReview(...a),
}));

const { azureDevOpsPullRequestAdapter, handleAzureDevOpsPullRequestWebhook } =
	await import("../azure-devops-adapter");

const LIVE_SECRET = "project-live-secret";
const PREVIOUS_SECRET = "project-previous-secret";
const PROJECT = "proj-1";
const HEAD = "a".repeat(40);
const REMOTE_URL =
	"https://dev.azure.com/example-org/ExampleProject/_git/Example.Repo";

const INTEGRATION = {
	id: "integration-1",
	projectId: PROJECT,
	provider: "AZURE_DEVOPS",
	repositoryUrl: REMOTE_URL,
	repositoryOwner: "example-org",
	repositoryName: "Example.Repo",
	azureOrganization: "example-org",
	configuredByUserId: "user-1",
	project: { id: PROJECT, userId: "user-1", organizationId: "org-1" },
};

function event(
	over: { eventType?: string; resource?: Record<string, unknown> } = {},
) {
	return {
		id: "delivery-1",
		eventType: over.eventType ?? "git.pullrequest.created",
		resource: {
			pullRequestId: 42,
			status: "active",
			isDraft: false,
			lastMergeSourceCommit: { commitId: HEAD },
			repository: {
				name: "Example.Repo",
				remoteUrl: REMOTE_URL,
				project: { name: "ExampleProject" },
			},
			...over.resource,
		},
	};
}

const basic = (password: string, user = "anyone") =>
	`Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;

function call(
	payload: unknown,
	auth: { authorization?: string | null; secretHeader?: string | null } = {
		authorization: basic(LIVE_SECRET),
	},
) {
	return handleAzureDevOpsPullRequestWebhook({
		projectId: PROJECT,
		authorization: auth.authorization ?? null,
		secretHeader: auth.secretHeader ?? null,
		payload,
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal("fetch", fetchMock);
	getProjectQaWebhookConfiguration.mockResolvedValue({
		projectId: PROJECT,
		organizationId: "org-1",
		userId: null,
		encryptedSecret: "enc-live",
		previousEncryptedSecret: null,
		previousSecretRetiresAt: null,
		expiresAt: null,
	});
	decryptApiKey.mockImplementation((v: string) =>
		v === "enc-live" ? LIVE_SECRET : PREVIOUS_SECRET,
	);
	findAllByRepoUrl.mockResolvedValue([INTEGRATION]);
	findActiveProjectRepoIntegrationsByProvider.mockResolvedValue([]);
	findReviewedHead.mockResolvedValue(null);
	getProjectQaSettings.mockResolvedValue({
		prReviewAutoReviewEnabled: true,
		prReviewQaLensEnabled: true,
		prReviewArchitectureLensEnabled: true,
	});
	recordPrReviewWebhookDelivery.mockResolvedValue({ id: "row-1" });
	completePrReviewWebhookDelivery.mockResolvedValue(undefined);
	runAutomaticPrReview.mockResolvedValue({ ran: true, commented: true });
	runInBackground.mockImplementation(() => undefined);
});

describe("Azure DevOps adapter — what each delivery asks for", () => {
	const classify = (payload: unknown) =>
		azureDevOpsPullRequestAdapter({
			authorization: null,
			secretHeader: null,
			payload,
		}).classify();

	it.each([
		["a created pull request", event(), "review"],
		[
			"a pushed commit",
			event({
				eventType: "git.pullrequest.updated",
				resource: {
					lastMergeSourceCommit: { commitId: "b".repeat(40) },
				},
			}),
			"review",
		],
		[
			// Classified as a review; recognising it changes no code is the
			// core's job, from the head commit, before anything is read.
			"a vote on the same commit",
			event({ eventType: "git.pullrequest.updated" }),
			"review",
		],
		[
			"a reactivated pull request",
			event({
				eventType: "git.pullrequest.updated",
				resource: { status: "active" },
			}),
			"review",
		],
		[
			"a draft being published",
			event({
				eventType: "git.pullrequest.updated",
				resource: { isDraft: false },
			}),
			"review",
		],
		[
			"a status spelled by name",
			event({ resource: { status: "Active" } }),
			"review",
		],
		[
			"a payload that leaves the status out",
			event({ resource: { status: undefined } }),
			"review",
		],
	])("reviews %s", (_name, payload, kind) => {
		expect(classify(payload).kind).toBe(kind);
	});

	it.each([
		["a draft", event({ resource: { isDraft: true } }), "draft"],
		[
			"an abandoned pull request",
			event({
				eventType: "git.pullrequest.updated",
				resource: { status: "abandoned" },
			}),
			"not-active",
		],
		[
			"a completed pull request",
			event({
				eventType: "git.pullrequest.updated",
				resource: { status: "completed" },
			}),
			"not-active",
		],
		[
			"an event it does not review",
			event({ eventType: "git.pullrequest.merged" }),
			"event-not-reviewed",
		],
	])("skips %s", (_name, payload, reason) => {
		const result = classify(payload);
		expect(result).toMatchObject({ kind: "skip", status: 200, reason });
	});

	it("carries the head commit and the repository's URL spellings", () => {
		const result = classify(event());
		expect(result.kind).toBe("review");
		if (result.kind !== "review") {
			return;
		}
		expect(result.prNumber).toBe(42);
		expect(result.headSha).toBe(HEAD);
		expect(result.repoLabel).toBe("ExampleProject/Example.Repo");
		expect(result.repositoryUrls).toContain(REMOTE_URL);
	});
});

describe("Azure DevOps webhook — authentication", () => {
	it("accepts the secret as the Basic-auth password, whatever the user name", async () => {
		const result = await call(event(), {
			authorization: basic(LIVE_SECRET, "service-hooks"),
		});

		expect(result).toEqual({ status: 200, handled: true, projects: 1 });
	});

	it("accepts the secret in the X-Fabric-Webhook-Secret header", async () => {
		const result = await call(event(), {
			authorization: null,
			secretHeader: LIVE_SECRET,
		});

		expect(result.handled).toBe(true);
	});

	it("accepts the previous secret while its rotation window is open", async () => {
		getProjectQaWebhookConfiguration.mockResolvedValue({
			projectId: PROJECT,
			organizationId: "org-1",
			userId: null,
			encryptedSecret: "enc-live",
			previousEncryptedSecret: "enc-previous",
			previousSecretRetiresAt: new Date(Date.now() + 60_000),
			expiresAt: null,
		});

		const result = await call(event(), {
			authorization: basic(PREVIOUS_SECRET),
		});

		expect(result.handled).toBe(true);
	});

	it("refuses an expired secret with 401 secret-expired", async () => {
		getProjectQaWebhookConfiguration.mockResolvedValue({
			projectId: PROJECT,
			organizationId: "org-1",
			userId: null,
			encryptedSecret: "enc-live",
			previousEncryptedSecret: null,
			previousSecretRetiresAt: null,
			expiresAt: new Date(Date.now() - 1000),
		});

		expect(await call(event())).toEqual({
			status: 401,
			handled: false,
			reason: "secret-expired",
		});
		expect(runAutomaticPrReview).not.toHaveBeenCalled();
	});

	it("refuses a delivery without a secret", async () => {
		expect(
			await call(event(), { authorization: null, secretHeader: null }),
		).toEqual({ status: 401, handled: false, reason: "missing-secret" });
	});

	it("refuses a wrong secret", async () => {
		expect(
			await call(event(), { authorization: basic("not-the-secret") }),
		).toEqual({ status: 401, handled: false, reason: "invalid-secret" });
		expect(runAutomaticPrReview).not.toHaveBeenCalled();
	});

	it("refuses when the project has no webhook, and logs nothing", async () => {
		getProjectQaWebhookConfiguration.mockResolvedValue(null);

		expect((await call(event())).reason).toBe("webhook-not-configured");
		expect(recordPrReviewWebhookDelivery).not.toHaveBeenCalled();
	});

	it("ignores a pull request of a repository the project has not connected", async () => {
		findAllByRepoUrl.mockResolvedValue([
			{ ...INTEGRATION, projectId: "someone-elses-project" },
		]);

		expect(await call(event())).toEqual({
			status: 200,
			handled: false,
			reason: "repository-not-connected",
		});
		expect(runAutomaticPrReview).not.toHaveBeenCalled();
	});

	it("matches a connected repository by its parsed names when no URL spelling does", async () => {
		findAllByRepoUrl.mockResolvedValue([]);
		findActiveProjectRepoIntegrationsByProvider.mockResolvedValue([
			{
				...INTEGRATION,
				repositoryUrl:
					"https://example-org@dev.azure.com/example-org/ExampleProject/_git/Example.Repo",
			},
		]);

		const result = await call(event());

		expect(result.handled).toBe(true);
		expect(
			findActiveProjectRepoIntegrationsByProvider,
		).toHaveBeenCalledWith(PROJECT, "AZURE_DEVOPS");
	});
});

describe("Azure DevOps webhook — a delivery that changes no code", () => {
	it("reads nothing from the host and runs no review", async () => {
		// A vote, a reviewer, a title edit: the head commit is the one already
		// reviewed by every enabled lens and posted.
		findReviewedHead.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: new Date(),
			architectureAnalysedAt: new Date(),
			posted: true,
		});

		const result = await call(
			event({ eventType: "git.pullrequest.updated" }),
		);

		expect(result).toEqual({
			status: 200,
			handled: false,
			reason: "no-code-change",
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(runAutomaticPrReview).not.toHaveBeenCalled();
		expect(runInBackground).not.toHaveBeenCalled();
		expect(findReviewedHead).toHaveBeenCalledWith({
			projectId: PROJECT,
			provider: "AZURE_DEVOPS",
			repoOwner: "example-org",
			repoName: "Example.Repo",
			prNumber: 42,
			headSha: HEAD,
		});
	});

	it("still reviews when a lens switched on since has not run on that commit", async () => {
		findReviewedHead.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: null,
			architectureAnalysedAt: new Date(),
			posted: true,
		});

		expect((await call(event())).handled).toBe(true);
		expect(runInBackground).toHaveBeenCalledTimes(1);
	});

	it("still reviews when the comment for that commit was never posted", async () => {
		findReviewedHead.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: new Date(),
			architectureAnalysedAt: new Date(),
			posted: false,
		});

		expect((await call(event())).handled).toBe(true);
	});

	it("is not held back by a QA lens that was already tried and came back unavailable", async () => {
		// A model outage on the first delivery: the lens was tried, has no
		// analysis, and the comment was posted saying so. Retrying it on every
		// vote billed it again each time.
		findReviewedHead.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: null,
			qaAttemptedAt: new Date(),
			architectureAnalysedAt: new Date(),
			posted: true,
		});

		const result = await call(
			event({ eventType: "git.pullrequest.updated" }),
		);

		expect(result).toEqual({
			status: 200,
			handled: false,
			reason: "no-code-change",
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(runAutomaticPrReview).not.toHaveBeenCalled();
		expect(runInBackground).not.toHaveBeenCalled();
	});

	it("is not held back by an architecture lens that cannot run yet", async () => {
		// An unindexed repository: the architecture lens never records a
		// timestamp, and requiring it re-ran the pipeline on every vote. It is
		// computed and free, and still runs on the next new commit.
		findReviewedHead.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: new Date(),
			architectureAnalysedAt: null,
			posted: true,
		});

		const result = await call(
			event({ eventType: "git.pullrequest.updated" }),
		);

		expect(result).toEqual({
			status: 200,
			handled: false,
			reason: "no-code-change",
		});
		expect(fetchMock).not.toHaveBeenCalled();
		expect(runAutomaticPrReview).not.toHaveBeenCalled();
		expect(runInBackground).not.toHaveBeenCalled();
		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "SKIPPED",
				reason: "no-code-change",
			}),
		);
	});
});

describe("Azure DevOps webhook — the delivery log", () => {
	it("records a refused delivery as REJECTED", async () => {
		await call(event(), { authorization: basic("wrong") });

		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: PROJECT,
				organizationId: "org-1",
				provider: "AZURE_DEVOPS",
				eventType: "git.pullrequest.created",
				deliveryId: "delivery-1",
				outcome: "REJECTED",
				reason: "invalid-secret",
				httpStatus: 401,
			}),
		);
	});

	it.each([
		["draft", event({ resource: { isDraft: true } })],
		[
			"not-active",
			event({
				eventType: "git.pullrequest.updated",
				resource: { status: "abandoned" },
			}),
		],
	])("records a skipped delivery with why: %s", async (reason, payload) => {
		await call(payload);

		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "SKIPPED",
				reason,
				prNumber: 42,
				headSha: HEAD,
				httpStatus: 200,
			}),
		);
	});

	it("records a malformed delivery as FAILED", async () => {
		await call(event({ resource: { pullRequestId: undefined } }));

		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "FAILED",
				reason: "no-pull-request-number",
				httpStatus: 400,
			}),
		);
	});

	it("records a queued review, then closes it with what the review did", async () => {
		let background: Promise<unknown> | undefined;
		runInBackground.mockImplementation((p: Promise<unknown>) => {
			background = p;
		});
		runAutomaticPrReview.mockResolvedValue({
			ran: true,
			commented: true,
			reviewId: "review-9",
		});

		await call(event());
		await background;

		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: "QUEUED",
				reason: "queued",
				repoLabel: "example-org/Example.Repo",
			}),
		);
		expect(completePrReviewWebhookDelivery).toHaveBeenCalledWith({
			id: "row-1",
			projectId: PROJECT,
			outcome: "REVIEWED",
			reason: "reviewed",
			detail: null,
			reviewId: "review-9",
		});
	});

	it("never lets a failed log write change the sender's answer", async () => {
		recordPrReviewWebhookDelivery.mockRejectedValue(new Error("db down"));

		expect(await call(event())).toEqual({
			status: 200,
			handled: true,
			projects: 1,
		});
	});
});
