/**
 * The roadmap reads the agent uses carry each item's category values and can
 * list only the items missing one, so "set Area where it is missing" works
 * from what the agent reads instead of a guess.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	listStorySummaries: vi.fn(),
	storyCategoryValuesByStory: vi.fn(),
	findMany: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	getProjectAccessContext: async () => ({ role: "MEMBER" }),
	listStorySummaries: mocks.listStorySummaries,
	storyCategoryValuesByStory: mocks.storyCategoryValuesByStory,
	db: { userStory: { findMany: mocks.findMany } },
}));

const { listProjectFeatures } = await import("../project-feature-reads");

const context = { projectId: "p1", userId: "u1" };
const story = (id: string, identifier: string) => ({
	id,
	identifier,
	title: `Item ${identifier}`,
	kind: "FEATURE",
	status: { name: "Backlog" },
	priority: "P2_MEDIUM",
	draftingStage: "PLACEHOLDER",
	completedTaskCount: 0,
	taskCount: 0,
	updatedAt: new Date("2026-12-03T10:00:00Z"),
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.findMany.mockResolvedValue([]);
	mocks.listStorySummaries.mockImplementation(
		async (options: { draftingStage?: string }) =>
			options.draftingStage === "CLOSED"
				? { stories: [], total: 0 }
				: {
						stories: [story("s1", "F-001"), story("s2", "F-002")],
						total: 2,
					},
	);
	mocks.storyCategoryValuesByStory.mockResolvedValue(
		new Map([["s1", { Area: ["Payments"] }]]),
	);
});

describe("listProjectFeatures categories", () => {
	it("returns each item's category values, and none as empty", async () => {
		const result = (await listProjectFeatures({}, context)) as {
			features: { identifier: string; categories: unknown }[];
		};
		expect(mocks.storyCategoryValuesByStory).toHaveBeenCalledWith("p1", [
			"s1",
			"s2",
		]);
		expect(result.features).toEqual([
			expect.objectContaining({
				identifier: "F-001",
				categories: { Area: ["Payments"] },
			}),
			expect.objectContaining({ identifier: "F-002", categories: {} }),
		]);
	});

	it("lists only the items missing a category when asked", async () => {
		const result = (await listProjectFeatures(
			{ missingCategory: "Area" },
			context,
		)) as { summary: string };
		expect(mocks.listStorySummaries).toHaveBeenCalledWith(
			expect.objectContaining({ missingCategoryKey: "area" }),
		);
		expect(result.summary).toContain("matching these filters");
	});
});
