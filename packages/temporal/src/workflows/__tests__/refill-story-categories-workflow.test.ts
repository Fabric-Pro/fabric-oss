/**
 * The category refill workflow: it fills the listed items a chunk at a time
 * and closes its Job Hub row on every path, with a reason a person can act on
 * when it stops part-way.
 */
import { ApplicationFailure } from "@temporalio/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

const activities = vi.hoisted(() => ({
	listStoriesForCategoryRefill: vi.fn(),
	refillStoryCategoriesChunk: vi.fn(),
	closeStoryCategoryRefillJob: vi.fn(),
}));

vi.mock("@temporalio/workflow", async () => ({
	ApplicationFailure: (await import("@temporalio/common")).ApplicationFailure,
	proxyActivities: () => activities,
}));

const { refillStoryCategoriesWorkflow, STORY_CATEGORY_REFILL_CHUNK } =
	await import("../refill-story-categories-workflow");

const input = {
	projectId: "p1",
	organizationId: "org-1",
	userId: "u1",
	categoryKeys: ["area"],
};

beforeEach(() => {
	vi.clearAllMocks();
	activities.refillStoryCategoriesChunk.mockImplementation(
		async ({ storyIds }: { storyIds: string[] }) => ({
			processed: storyIds.length,
			assigned: storyIds.length,
			keptByPerson: 0,
		}),
	);
});

describe("refillStoryCategoriesWorkflow", () => {
	it("fills every item a chunk at a time and closes the job green", async () => {
		const ids = Array.from(
			{ length: STORY_CATEGORY_REFILL_CHUNK + 5 },
			(_, i) => `s${i}`,
		);
		activities.listStoriesForCategoryRefill.mockResolvedValue(ids);

		const result = await refillStoryCategoriesWorkflow(input);

		expect(activities.refillStoryCategoriesChunk).toHaveBeenCalledTimes(2);
		expect(
			activities.refillStoryCategoriesChunk.mock.calls[1][0],
		).toMatchObject({
			projectId: "p1",
			organizationId: "org-1",
			categoryKeys: ["area"],
			storyIds: ids.slice(STORY_CATEGORY_REFILL_CHUNK),
		});
		expect(result).toEqual({
			itemsTotal: ids.length,
			itemsProcessed: ids.length,
			valuesAssigned: ids.length,
			keptByPerson: 0,
		});
		expect(activities.closeStoryCategoryRefillJob).toHaveBeenCalledWith({
			projectId: "p1",
		});
	});

	it("names the missing AI model and the progress when it stops", async () => {
		const ids = Array.from(
			{ length: STORY_CATEGORY_REFILL_CHUNK * 2 },
			(_, i) => `s${i}`,
		);
		activities.listStoriesForCategoryRefill.mockResolvedValue(ids);
		const failure = Object.assign(new Error("Activity task failed"), {
			cause: ApplicationFailure.nonRetryable(
				"Set up an AI model first.",
				"AIProviderNotConfigured",
			),
		});
		activities.refillStoryCategoriesChunk
			.mockResolvedValueOnce({
				processed: STORY_CATEGORY_REFILL_CHUNK,
				assigned: 1,
				keptByPerson: 0,
			})
			.mockRejectedValueOnce(failure);

		await expect(refillStoryCategoriesWorkflow(input)).rejects.toBe(
			failure,
		);
		expect(activities.closeStoryCategoryRefillJob).toHaveBeenCalledWith({
			projectId: "p1",
			error: `Set up an AI model first. ${STORY_CATEGORY_REFILL_CHUNK} of ${ids.length} items were filled before it stopped; run it again to finish.`,
		});
	});

	it("names a revoked permission as the reason it stopped", async () => {
		activities.listStoriesForCategoryRefill.mockRejectedValue(
			Object.assign(new Error("Activity task failed"), {
				cause: ApplicationFailure.nonRetryable(
					"No permission.",
					"AccessRevoked",
				),
			}),
		);
		await expect(refillStoryCategoriesWorkflow(input)).rejects.toThrow();
		expect(activities.closeStoryCategoryRefillJob).toHaveBeenCalledWith({
			projectId: "p1",
			error: "No permission. 0 of 0 items were filled before it stopped; run it again to finish.",
		});
		expect(activities.listStoriesForCategoryRefill).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "org-1", userId: "u1" }),
		);
	});

	it("closes the job when listing fails, with a generic reason", async () => {
		activities.listStoriesForCategoryRefill.mockRejectedValue(
			new Error("db down"),
		);
		await expect(refillStoryCategoriesWorkflow(input)).rejects.toThrow(
			"db down",
		);
		expect(activities.closeStoryCategoryRefillJob).toHaveBeenCalledWith({
			projectId: "p1",
			error: "Filling categories stopped on an error. 0 of 0 items were filled before it stopped; run it again to finish.",
		});
	});
});
