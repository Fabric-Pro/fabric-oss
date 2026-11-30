import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	db: { workspace: { findMany: vi.fn() } },
	canEditWorkspace: vi.fn(),
}));

import { canEditWorkspace, db } from "@repo/database";
import { validateWorkspaceTargets } from "../../lib/workspace-targets";

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(canEditWorkspace).mockReset().mockResolvedValue(true);
});
it.each([
	{ workspaceIds: "bad" },
	{ workspaceIds: [1] },
	{ workspaceIds: [""] },
])("rejects malformed targets %j", async (config) => {
	await expect(
		validateWorkspaceTargets(config, "org-a", "user-a"),
	).rejects.toThrow("Workspace IDs must be");
});
it("rejects targets without an organization", async () => {
	await expect(
		validateWorkspaceTargets(
			{ workspaceIds: ["ws-a"] },
			undefined,
			"user-a",
		),
	).rejects.toThrow("organization is required");
});
it("rejects a foreign target", async () => {
	vi.mocked(db.workspace.findMany).mockResolvedValue([]);
	await expect(
		validateWorkspaceTargets({ workspaceIds: ["ws-b"] }, "org-a", "user-a"),
	).rejects.toThrow("must belong");
	expect(db.workspace.findMany).toHaveBeenCalledWith({
		where: { id: { in: ["ws-b"] }, organizationId: "org-a" },
		select: { id: true },
	});
});
it("accepts same-organization and repeated targets", async () => {
	vi.mocked(db.workspace.findMany).mockResolvedValue([
		{ id: "ws-a" },
	] as never);
	await expect(
		validateWorkspaceTargets(
			{ workspaceIds: ["ws-a", "ws-a"] },
			"org-a",
			"user-a",
		),
	).resolves.toEqual(["ws-a", "ws-a"]);
});
it("accepts an absent or empty target list", async () => {
	await expect(
		validateWorkspaceTargets({}, "org-a", "user-a"),
	).resolves.toBeUndefined();
	await expect(
		validateWorkspaceTargets({ workspaceIds: [] }, "org-a", "user-a"),
	).resolves.toEqual([]);
	expect(db.workspace.findMany).not.toHaveBeenCalled();
});

it("refuses a same-organization workspace the acting user cannot edit", async () => {
	vi.mocked(db.workspace.findMany).mockResolvedValue([
		{ id: "ws-a" },
	] as never);
	vi.mocked(canEditWorkspace).mockResolvedValue(false);
	await expect(
		validateWorkspaceTargets({ workspaceIds: ["ws-a"] }, "org-a", "user-a"),
	).rejects.toThrow();
	expect(canEditWorkspace).toHaveBeenCalledWith("ws-a", "user-a");
});

it("refuses a stakeholder who can read the organization workspace", async () => {
	vi.mocked(db.workspace.findMany).mockResolvedValue([
		{ id: "ws-a" },
	] as never);
	vi.mocked(canEditWorkspace).mockResolvedValue(false);
	await expect(
		validateWorkspaceTargets(
			{ workspaceIds: ["ws-a"] },
			"org-a",
			"stakeholder",
		),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(canEditWorkspace).toHaveBeenCalledWith("ws-a", "stakeholder");
});
it("allows a contributor to target an organization workspace", async () => {
	vi.mocked(db.workspace.findMany).mockResolvedValue([
		{ id: "ws-a" },
	] as never);
	vi.mocked(canEditWorkspace).mockResolvedValue(true);
	await expect(
		validateWorkspaceTargets(
			{ workspaceIds: ["ws-a"] },
			"org-a",
			"contributor",
		),
	).resolves.toEqual(["ws-a"]);
	expect(canEditWorkspace).toHaveBeenCalledWith("ws-a", "contributor");
});

it("rejects a target list when the starter cannot edit any one workspace", async () => {
	vi.mocked(db.workspace.findMany).mockResolvedValue([
		{ id: "ws-a" },
		{ id: "ws-b" },
	] as never);
	vi.mocked(canEditWorkspace)
		.mockResolvedValueOnce(true)
		.mockResolvedValueOnce(false);
	await expect(
		validateWorkspaceTargets(
			{ workspaceIds: ["ws-a", "ws-b"] },
			"org-a",
			"user-a",
		),
	).rejects.toMatchObject({ code: "FORBIDDEN" });
	expect(canEditWorkspace).toHaveBeenCalledWith("ws-b", "user-a");
});
