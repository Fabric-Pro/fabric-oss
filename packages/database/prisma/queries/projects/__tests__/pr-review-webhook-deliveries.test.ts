import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
	dbMock: {
		projectPrReviewWebhookDelivery: {
			create: vi.fn(),
			findMany: vi.fn(),
			deleteMany: vi.fn(),
			updateMany: vi.fn(),
		},
		pullRequestReview: { findUnique: vi.fn(), updateMany: vi.fn() },
	},
}));

vi.mock("../../../client", () => ({ db: dbMock }));

import {
	completePrReviewWebhookDelivery,
	findReviewedHead,
	listPrReviewWebhookDeliveries,
	PR_REVIEW_WEBHOOK_DELIVERIES_KEPT,
	recordPrReviewWebhookDelivery,
} from "../pr-review-webhook-deliveries";
import { markPullRequestReviewQaAttempted } from "../pull-request-reviews";

const INPUT = {
	projectId: "project-1",
	organizationId: "org-1",
	userId: null,
	provider: "AZURE_DEVOPS",
	eventType: "git.pullrequest.updated",
	outcome: "SKIPPED" as const,
	reason: "no-code-change",
	httpStatus: 200,
};

beforeEach(() => {
	vi.clearAllMocks();
	dbMock.projectPrReviewWebhookDelivery.create.mockResolvedValue({
		id: "row-new",
	});
	dbMock.projectPrReviewWebhookDelivery.findMany.mockResolvedValue([]);
});

describe("recording a delivery", () => {
	it("keeps the newest 200 per project and deletes only that project's older rows", async () => {
		dbMock.projectPrReviewWebhookDelivery.findMany.mockResolvedValue([
			{ id: "old-1" },
			{ id: "old-2" },
		]);

		await recordPrReviewWebhookDelivery(INPUT);

		expect(PR_REVIEW_WEBHOOK_DELIVERIES_KEPT).toBe(200);
		expect(
			dbMock.projectPrReviewWebhookDelivery.findMany,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { projectId: "project-1" },
				skip: 200,
			}),
		);
		expect(
			dbMock.projectPrReviewWebhookDelivery.deleteMany,
		).toHaveBeenCalledWith({
			where: { projectId: "project-1", id: { in: ["old-1", "old-2"] } },
		});
	});

	it("deletes nothing while the project is under the cap", async () => {
		await recordPrReviewWebhookDelivery(INPUT);

		expect(
			dbMock.projectPrReviewWebhookDelivery.deleteMany,
		).not.toHaveBeenCalled();
	});

	it("leaves a QUEUED row open and closes every other outcome at once", async () => {
		await recordPrReviewWebhookDelivery({ ...INPUT, outcome: "QUEUED" });
		await recordPrReviewWebhookDelivery(INPUT);

		const [queued, skipped] =
			dbMock.projectPrReviewWebhookDelivery.create.mock.calls;
		expect(queued?.[0].data.completedAt).toBeNull();
		expect(skipped?.[0].data.completedAt).toBeInstanceOf(Date);
	});

	it("copies the tenant columns it was given and clips the detail", async () => {
		await recordPrReviewWebhookDelivery({
			...INPUT,
			detail: "x".repeat(800),
		});

		const data =
			dbMock.projectPrReviewWebhookDelivery.create.mock.calls[0]?.[0]
				.data;
		expect(data.organizationId).toBe("org-1");
		expect(data.userId).toBeNull();
		expect(data.detail).toHaveLength(500);
	});
});

describe("completing a delivery", () => {
	it("is scoped by project as well as id", async () => {
		await completePrReviewWebhookDelivery({
			id: "row-1",
			projectId: "project-1",
			outcome: "REVIEWED",
			reason: "reviewed",
			reviewId: "review-1",
		});

		expect(
			dbMock.projectPrReviewWebhookDelivery.updateMany,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "row-1", projectId: "project-1" },
				data: expect.objectContaining({
					outcome: "REVIEWED",
					reviewId: "review-1",
				}),
			}),
		);
	});
});

describe("listing deliveries", () => {
	it("reads only the named project, newest first, one extra row to page", async () => {
		await listPrReviewWebhookDeliveries({
			projectId: "project-1",
			limit: 2,
		});

		expect(
			dbMock.projectPrReviewWebhookDelivery.findMany,
		).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { projectId: "project-1" },
				orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
				take: 3,
			}),
		);
	});

	it("returns a cursor only when more rows exist", async () => {
		dbMock.projectPrReviewWebhookDelivery.findMany.mockResolvedValue([
			{ id: "a" },
			{ id: "b" },
			{ id: "c" },
		]);

		const page = await listPrReviewWebhookDeliveries({
			projectId: "project-1",
			limit: 2,
		});

		expect(page.items.map((i) => i.id)).toEqual(["a", "b"]);
		expect(page.nextCursor).toBe("b");
	});

	it("continues after the cursor row", async () => {
		await listPrReviewWebhookDeliveries({
			projectId: "project-1",
			limit: 2,
			cursor: "b",
		});

		expect(
			dbMock.projectPrReviewWebhookDelivery.findMany,
		).toHaveBeenCalledWith(
			expect.objectContaining({ cursor: { id: "b" }, skip: 1 }),
		);
	});
});

describe("the reviewed head", () => {
	it("reports whether the head commit's comment was posted", async () => {
		dbMock.pullRequestReview.findUnique.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: null,
			architectureAnalysedAt: new Date(),
			postedCommentId: 7000001n,
		});

		const head = await findReviewedHead({
			projectId: "project-1",
			provider: "AZURE_DEVOPS",
			repoOwner: "example-org",
			repoName: "Example.Repo",
			prNumber: 42,
			headSha: "abc",
		});

		expect(head).toMatchObject({ id: "review-1", posted: true });
	});

	it("reports when the QA lens was already tried on the head commit", async () => {
		const attemptedAt = new Date("2026-12-11T10:00:00Z");
		dbMock.pullRequestReview.findUnique.mockResolvedValue({
			id: "review-1",
			qaAnalysedAt: null,
			qaAttemptedAt: attemptedAt,
			architectureAnalysedAt: null,
			postedCommentId: 7000001n,
		});

		const head = await findReviewedHead({
			projectId: "project-1",
			provider: "AZURE_DEVOPS",
			repoOwner: "example-org",
			repoName: "Example.Repo",
			prNumber: 42,
			headSha: "abc",
		});

		expect(head).toEqual({
			id: "review-1",
			qaAnalysedAt: null,
			qaAttemptedAt: attemptedAt,
			architectureAnalysedAt: null,
			posted: true,
		});
		expect(dbMock.pullRequestReview.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({
				select: expect.objectContaining({ qaAttemptedAt: true }),
			}),
		);
	});
});

describe("recording a QA lens attempt", () => {
	it("stamps only the named review of the named project", async () => {
		const attemptedAt = new Date("2026-12-11T10:00:00Z");

		await markPullRequestReviewQaAttempted({
			reviewId: "review-1",
			projectId: "project-1",
			attemptedAt,
		});

		expect(dbMock.pullRequestReview.updateMany).toHaveBeenCalledWith({
			where: { id: "review-1", projectId: "project-1" },
			data: { qaAttemptedAt: attemptedAt },
		});
	});
});
