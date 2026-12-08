/**
 * The category refill's activities: which items it covers, what one chunk
 * does, and how a missing AI model stops the run instead of retrying.
 */
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findMany: vi.fn(),
	fill: vi.fn(),
	setCounts: vi.fn(),
	increment: vi.fn(),
	complete: vi.fn(),
	fail: vi.fn(),
	mayChange: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: { userStory: { findMany: mocks.findMany } },
}));
vi.mock("@repo/logs", () => ({
	logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("@temporalio/activity", () => ({
	Context: { current: () => ({ heartbeat: vi.fn() }) },
}));
vi.mock("../../../lib/story-category-classifier", () => ({
	fillStoryCategories: mocks.fill,
}));
vi.mock("../access", () => ({
	ACCESS_REVOKED_MESSAGE: "No permission.",
	mayChangeProjectStories: mocks.mayChange,
}));
vi.mock("../../lib/job-progress", () => ({
	jobSetCounts: mocks.setCounts,
	jobIncrement: mocks.increment,
	jobComplete: mocks.complete,
	jobFail: mocks.fail,
}));

const {
	closeStoryCategoryRefillJob,
	listStoriesForCategoryRefill,
	refillStoryCategoriesChunk,
} = await import("../refill");

const tenant = { projectId: "p1", organizationId: "org-1", userId: "u1" };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.mayChange.mockResolvedValue(true);
});

describe("listStoriesForCategoryRefill", () => {
	it("covers open items only, and records the total", async () => {
		mocks.findMany.mockResolvedValue([{ id: "s1" }, { id: "s2" }]);

		await expect(listStoriesForCategoryRefill(tenant)).resolves.toEqual([
			"s1",
			"s2",
		]);
		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					projectId: "p1",
					draftingStage: { notIn: ["CLOSED", "DECLINED"] },
				},
			}),
		);
		expect(mocks.setCounts).toHaveBeenCalledWith(
			{ itemsTotal: 2, itemsProcessed: 0, valuesAssigned: 0 },
			"p1",
		);
	});

	it("covers closed and declined items when asked", async () => {
		mocks.findMany.mockResolvedValue([]);
		await listStoriesForCategoryRefill({ ...tenant, includeClosed: true });
		expect(mocks.findMany.mock.calls[0][0].where).toEqual({
			projectId: "p1",
		});
	});
});

describe("refillStoryCategoriesChunk", () => {
	it("fills the chunk and adds its counts to the job", async () => {
		mocks.fill.mockResolvedValue([
			{ storyId: "s1", categoryKey: "area", values: ["Payments"] },
			{ storyId: "s2", categoryKey: "area", values: [], skipped: true },
			{ storyId: "s3", categoryKey: "area", values: [] },
		]);

		const result = await refillStoryCategoriesChunk({
			...tenant,
			storyIds: ["s1", "s2", "s3"],
			categoryKeys: ["area"],
		});

		expect(mocks.fill).toHaveBeenCalledWith({
			...tenant,
			storyIds: ["s1", "s2", "s3"],
			categoryKeys: ["area"],
		});
		expect(result).toEqual({ processed: 3, assigned: 1, keptByPerson: 1 });
		expect(mocks.increment).toHaveBeenCalledWith(
			{ itemsProcessed: 3, valuesAssigned: 1 },
			"p1",
		);
	});

	it("stops without retrying when no AI model is set up", async () => {
		const notConfigured = new Error("Set up an AI model first.");
		notConfigured.name = "AIProviderNotConfiguredError";
		mocks.fill.mockRejectedValue(notConfigured);

		const error = await refillStoryCategoriesChunk({
			...tenant,
			storyIds: ["s1"],
		}).catch((e: unknown) => e);

		expect(error).toBeInstanceOf(ApplicationFailure);
		expect(error).toMatchObject({
			nonRetryable: true,
			type: "AIProviderNotConfigured",
			message: "Set up an AI model first.",
		});
		expect(mocks.increment).not.toHaveBeenCalled();
	});

	it("lets any other failure retry", async () => {
		mocks.fill.mockRejectedValue(new Error("socket hang up"));
		await expect(
			refillStoryCategoriesChunk({ ...tenant, storyIds: ["s1"] }),
		).rejects.toThrow("socket hang up");
	});
});

describe("the person the refill runs for", () => {
	it("stops it, without retries, once they may no longer change the items", async () => {
		mocks.mayChange.mockResolvedValue(false);

		for (const run of [
			() => listStoriesForCategoryRefill(tenant),
			() => refillStoryCategoriesChunk({ ...tenant, storyIds: ["s1"] }),
		]) {
			const error = await run().catch((e: unknown) => e);
			expect(error).toMatchObject({
				nonRetryable: true,
				type: "AccessRevoked",
				message: "No permission.",
			});
		}
		expect(mocks.findMany).not.toHaveBeenCalled();
		expect(mocks.fill).not.toHaveBeenCalled();
		expect(mocks.mayChange).toHaveBeenCalledWith(
			expect.objectContaining(tenant),
		);
	});
});

describe("closeStoryCategoryRefillJob", () => {
	it("closes the job green when the refill finished", async () => {
		await closeStoryCategoryRefillJob({ projectId: "p1" });
		expect(mocks.complete).toHaveBeenCalledWith({ sourceId: "p1" });
		expect(mocks.fail).not.toHaveBeenCalled();
	});

	it("closes the job with the reason it stopped", async () => {
		await closeStoryCategoryRefillJob({
			projectId: "p1",
			error: "Stopped.",
		});
		expect(mocks.fail).toHaveBeenCalledWith("Stopped.", { sourceId: "p1" });
		expect(mocks.complete).not.toHaveBeenCalled();
	});
});
