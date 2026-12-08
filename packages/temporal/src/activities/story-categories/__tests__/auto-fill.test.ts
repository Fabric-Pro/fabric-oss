/**
 * Auto-fill after a PM pull saves values in the pull's person's name, so it
 * runs only while that person may still change the project's items.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fill: vi.fn(), mayChange: vi.fn() }));

vi.mock("@repo/logs", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../../../lib/story-category-classifier", () => ({
	fillStoryCategories: mocks.fill,
}));
vi.mock("../access", () => ({
	ACCESS_REVOKED_MESSAGE: "No permission.",
	mayChangeProjectStories: mocks.mayChange,
}));

const { autoFillStoryCategories } = await import("../auto-fill");

const input = {
	projectId: "p1",
	organizationId: "org-1",
	userId: "u1",
	storyIds: ["s1"],
};

beforeEach(() => {
	vi.clearAllMocks();
});

describe("autoFillStoryCategories", () => {
	it("fills the pulled items while the person may change them", async () => {
		mocks.mayChange.mockResolvedValue(true);
		mocks.fill.mockResolvedValue([{ values: ["Payments"] }]);
		await expect(autoFillStoryCategories(input)).resolves.toEqual({
			assigned: 1,
		});
		expect(mocks.fill).toHaveBeenCalledWith(
			expect.objectContaining({ ...input, autoFillOnly: true }),
		);
	});

	it("skips, and says why, once they may not", async () => {
		mocks.mayChange.mockResolvedValue(false);
		await expect(autoFillStoryCategories(input)).resolves.toEqual({
			assigned: 0,
			error: "No permission.",
		});
		expect(mocks.fill).not.toHaveBeenCalled();
	});
});
