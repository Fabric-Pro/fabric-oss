/**
 * What a finished automatic review means for the delivery that started it:
 * reviewed, skipped and why, or failed and why. This is the row a team reads
 * when a pull request got no review, so each outcome of `runAutomaticPrReview`
 * must land in the right bucket with its reason.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
	recordPrReviewWebhookDelivery,
	completePrReviewWebhookDelivery,
	getProjectQaWebhookConfiguration,
	runInBackground,
} = vi.hoisted(() => ({
	recordPrReviewWebhookDelivery: vi.fn(),
	completePrReviewWebhookDelivery: vi.fn(),
	getProjectQaWebhookConfiguration: vi.fn(),
	runInBackground: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	recordPrReviewWebhookDelivery: (...a: unknown[]) =>
		recordPrReviewWebhookDelivery(...a),
	completePrReviewWebhookDelivery: (...a: unknown[]) =>
		completePrReviewWebhookDelivery(...a),
	getProjectQaWebhookConfiguration: (...a: unknown[]) =>
		getProjectQaWebhookConfiguration(...a),
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
// Paths resolve from THIS file, not from the module under test.
vi.mock("../../../../weave/lib/run-in-background", () => ({
	runInBackground: (p: Promise<unknown>) => runInBackground(p),
}));

const {
	completionOf,
	recordDelivery,
	recordReviewCompletion,
	recordRouteRefusalDelivery,
} = await import("../pull-request-webhook-deliveries");

const RECORD = {
	projectId: "proj-1",
	organizationId: "org-1",
	userId: null,
	provider: "GITHUB",
	eventType: "pull_request",
	deliveryId: "d-1",
};

beforeEach(() => {
	vi.clearAllMocks();
	recordPrReviewWebhookDelivery.mockResolvedValue({ id: "row-1" });
});

describe("completionOf", () => {
	it.each([
		[
			{ ran: true, commented: true },
			{ outcome: "REVIEWED", reason: "reviewed", detail: null },
		],
		[
			{ ran: true, commented: true, lensesSkipped: true },
			{ outcome: "REVIEWED", reason: "comment-retried", detail: null },
		],
		[
			{ ran: true, commented: false, error: "403" },
			{ outcome: "FAILED", reason: "comment-failed", detail: "403" },
		],
		[
			{ ran: false, skipped: "already-reviewed" },
			{ outcome: "SKIPPED", reason: "already-reviewed", detail: null },
		],
		[
			{ ran: false, skipped: "auto-review-off" },
			{ outcome: "SKIPPED", reason: "auto-review-off", detail: null },
		],
		[
			{ ran: false, skipped: "no-lens-enabled" },
			{ outcome: "SKIPPED", reason: "no-lens-enabled", detail: null },
		],
		[
			{ ran: false, skipped: "read-failed", error: "404" },
			{ outcome: "FAILED", reason: "read-failed", detail: "404" },
		],
		[
			{ ran: false, skipped: "no-diff" },
			{ outcome: "FAILED", reason: "no-diff", detail: null },
		],
		[
			{ ran: false, error: "boom" },
			{ outcome: "FAILED", reason: "internal-error", detail: "boom" },
		],
	] as const)("maps %j", (outcome, expected) => {
		expect(completionOf(outcome)).toEqual(expected);
	});
});

describe("recordDelivery", () => {
	it.each([
		[
			{ status: 401, handled: false, reason: "invalid-signature" },
			"REJECTED",
		],
		[{ status: 200, handled: false, reason: "draft" }, "SKIPPED"],
		[
			{ status: 400, handled: false, reason: "no-repository-url" },
			"FAILED",
		],
	])(
		"records %j as %s and returns the answer unchanged",
		async (result, outcome) => {
			expect(await recordDelivery(RECORD, result)).toBe(result);
			expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
				expect.objectContaining({
					outcome,
					reason: result.reason,
					httpStatus: result.status,
				}),
			);
		},
	);

	it("bounds what a sender controls before it is stored", async () => {
		await recordDelivery(
			{ ...RECORD, deliveryId: "x".repeat(1000) },
			{ status: 200, handled: false, reason: "draft" },
		);

		const written = recordPrReviewWebhookDelivery.mock.calls[0][0];
		expect(written.deliveryId).toHaveLength(200);
	});
});

describe("recordReviewCompletion", () => {
	it("does nothing when the queued row was never written", async () => {
		await recordReviewCompletion("proj-1", null, { ran: true });

		expect(completePrReviewWebhookDelivery).not.toHaveBeenCalled();
	});

	it("never throws when the update fails", async () => {
		completePrReviewWebhookDelivery.mockRejectedValue(new Error("db down"));

		await expect(
			recordReviewCompletion("proj-1", "row-1", {
				ran: true,
				commented: true,
			}),
		).resolves.toBeUndefined();
	});
});

describe("recordRouteRefusalDelivery", () => {
	/** Run the refusal and wait for the scheduled write to settle. */
	async function refuse(
		over: Partial<Parameters<typeof recordRouteRefusalDelivery>[0]> = {},
	) {
		let scheduled: Promise<unknown> | undefined;
		runInBackground.mockImplementation((p: Promise<unknown>) => {
			scheduled = p;
		});
		const returned = recordRouteRefusalDelivery({
			projectId: "proj-1",
			provider: "GITHUB",
			eventType: "pull_request",
			deliveryId: "d-1",
			reason: "rate-limited",
			httpStatus: 429,
			...over,
		});
		// Scheduled, not awaited: the route answers at once.
		expect(returned).toBeUndefined();
		expect(runInBackground).toHaveBeenCalledTimes(1);
		await scheduled;
	}

	it("records nothing for a project with no webhook configured", async () => {
		getProjectQaWebhookConfiguration.mockResolvedValue(null);

		await refuse();

		expect(getProjectQaWebhookConfiguration).toHaveBeenCalledWith("proj-1");
		expect(recordPrReviewWebhookDelivery).not.toHaveBeenCalled();
	});

	it("records a configured project's refusal as FAILED with its reason", async () => {
		getProjectQaWebhookConfiguration.mockResolvedValue({
			organizationId: "org-1",
			userId: null,
		});

		await refuse({
			provider: "AZURE_DEVOPS",
			eventType: "unknown",
			deliveryId: "x".repeat(1000),
			reason: "payload-too-large",
			httpStatus: 413,
		});

		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledTimes(1);
		const written = recordPrReviewWebhookDelivery.mock.calls[0]?.[0];
		expect(written).toMatchObject({
			projectId: "proj-1",
			organizationId: "org-1",
			userId: null,
			provider: "AZURE_DEVOPS",
			eventType: "unknown",
			outcome: "FAILED",
			reason: "payload-too-large",
			httpStatus: 413,
			prNumber: null,
			repoLabel: null,
			headSha: null,
		});
		expect(written.deliveryId).toHaveLength(200);
	});

	it.each([
		["rate-limited", 429],
		["invalid-json", 400],
	] as const)("records %s as FAILED", async (reason, httpStatus) => {
		getProjectQaWebhookConfiguration.mockResolvedValue({
			organizationId: "org-1",
			userId: null,
		});

		await refuse({ reason, httpStatus });

		expect(recordPrReviewWebhookDelivery).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: "FAILED", reason, httpStatus }),
		);
	});

	it("never rejects when the configuration lookup or the write fails", async () => {
		getProjectQaWebhookConfiguration.mockRejectedValueOnce(
			new Error("db down"),
		);
		await expect(refuse()).resolves.toBeUndefined();

		getProjectQaWebhookConfiguration.mockResolvedValue({
			organizationId: "org-1",
			userId: null,
		});
		recordPrReviewWebhookDelivery.mockRejectedValueOnce(
			new Error("db down"),
		);
		runInBackground.mockClear();
		await expect(refuse()).resolves.toBeUndefined();
	});
});
