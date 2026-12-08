import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findProject: vi.fn(), canUpdate: vi.fn() }));

vi.mock("@repo/database", () => ({
	db: { project: { findUnique: mocks.findProject } },
	canUpdateProjectStory: mocks.canUpdate,
}));

const { mayChangeProjectStories } = await import("../access");

const input = { projectId: "p1", organizationId: "org-1", userId: "u1" };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.findProject.mockResolvedValue({ organizationId: "org-1" });
	mocks.canUpdate.mockResolvedValue(true);
});

describe("mayChangeProjectStories", () => {
	it("holds while the person may update the project's work items", async () => {
		await expect(mayChangeProjectStories(input)).resolves.toBe(true);
		expect(mocks.canUpdate).toHaveBeenCalledWith("p1", "u1");
	});

	it("fails once the person lost story-update rights", async () => {
		mocks.canUpdate.mockResolvedValue(false);
		await expect(mayChangeProjectStories(input)).resolves.toBe(false);
	});

	it("fails for a project in another organization, or one that is gone", async () => {
		mocks.findProject.mockResolvedValue({ organizationId: "org-2" });
		await expect(mayChangeProjectStories(input)).resolves.toBe(false);
		mocks.findProject.mockResolvedValue(null);
		await expect(mayChangeProjectStories(input)).resolves.toBe(false);
		expect(mocks.canUpdate).not.toHaveBeenCalled();
	});
});
