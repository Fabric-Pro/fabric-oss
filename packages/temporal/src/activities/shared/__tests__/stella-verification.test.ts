import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { verifySource, verifyTicket } from "../stella-verification";

const h = vi.hoisted(() => ({
	gate: vi.fn(),
	get: vi.fn(),
	story: vi.fn(),
	files: vi.fn(),
	allowed: vi.fn(),
	enabled: vi.fn(),
	head: vi.fn(),
	resolve: vi.fn(),
	read: vi.fn(),
	connection: vi.fn(),
	lookup: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: {
		userStory: { findFirst: h.story },
		projectContext: { findFirst: h.get },
		projectDocumentFolderFile: { findMany: h.files },
	},
	Permissions: { STORY_READ: "stories", REPOSITORY_READ: "repo" },
	isFeatureEnabled: h.enabled,
}));
vi.mock("../read-only-gate", () => ({ guardToolWriteForReadOnly: h.gate }));
vi.mock("../stella-context", () => ({ canUseProjectSources: h.allowed }));
vi.mock("../../lib/repository-remote-head", () => ({ readRemoteHead: h.head }));
vi.mock("@repo/mcp/lib/project-pm-read", () => ({
	resolveProjectPmRead: h.resolve,
}));
vi.mock("@repo/connectors", () => ({ readAzureDevOpsTicketState: h.read }));
vi.mock("@repo/integrations/document-folders", () => ({
	documentFolderDriveAdapter: () => ({
		resolveOwnConnection: h.connection,
		lookupItemsInFolder: h.lookup,
	}),
}));
const actor = { userId: "user", projectId: "project", organizationId: "org" };
const own = {
	userId: actor.userId,
	organizationId: actor.organizationId,
	connectionId: "own",
};
const updatedAt = new Date();
const sync = {
	...actor,
	ref: "main",
	repositoryIntegrationId: "repo",
	lastAppliedCommitSha: "saved",
};
const story = {
	externalId: "123",
	externalMcpServerId: "ado",
	project: {
		projectManagementMcpServerId: "ado",
		projectManagementMcpConfigId: "pinned",
		projectManagementContainerId: "team",
	},
};
const ticket = () => verifyTicket(actor, "ticket");
const source = () => verifySource(actor, "source", updatedAt);
const file = {
	folder: {
		id: "folder",
		provider: "GOOGLE",
		driveId: "drive",
		itemId: "parent",
	},
	driveItemId: "item",
	importedVersion: "old",
};
beforeEach(() => {
	vi.resetAllMocks();
	h.gate.mockResolvedValue(null);
	h.allowed.mockResolvedValue(true);
	h.enabled.mockResolvedValue(true);
	h.get.mockResolvedValue({ updatedAt, repositorySync: sync });
	h.head.mockResolvedValue({ kind: "found", sha: "new" });
	h.story.mockResolvedValue(story);
	h.resolve.mockResolvedValue({
		status: "ready",
		target: { organization: "example", projectId: "team" },
		pat: "example",
	});
	h.read.mockResolvedValue("Completed");
	h.files.mockResolvedValue([file]);
	h.connection.mockResolvedValue({ status: "connected", connection: own });
	h.lookup.mockResolvedValue({
		items: [{ state: "inside", itemId: "item", contentVersion: "old" }],
	});
});
afterEach(() => vi.restoreAllMocks());
it("stops before provider dispatch when the project gate blocks a check", async () => {
	h.gate.mockResolvedValue({ blocked: true });
	expect(await ticket()).toContain("unverified");
	expect(await source()).toContain("unavailable");
	h.get.mockResolvedValue({ updatedAt, repositorySync: null });
	expect(await source()).toContain("unavailable");
	expect(h.gate.mock.calls).toEqual([
		[actor.projectId, "get_azure_devops_ticket_state"],
		[actor.projectId, "get_repository_head"],
		[actor.projectId, "get_document_folder_item"],
	]);
	expect(h.resolve).not.toHaveBeenCalled();
	expect(h.read).not.toHaveBeenCalled();
	expect(h.head).not.toHaveBeenCalled();
	expect(h.connection).not.toHaveBeenCalled();
	expect(h.lookup).not.toHaveBeenCalled();
});
it("checks only the linked numeric ticket using the reader's connection", async () => {
	expect(await ticket()).toContain("**Completed**");
	expect(h.resolve).toHaveBeenCalledWith(actor);
	expect(h.read).toHaveBeenCalledWith(
		{ organization: "example", projectId: "team" },
		"example",
		123,
		expect.any(AbortSignal),
	);
});
it("skips unbound or differently connected items", async () => {
	h.story.mockResolvedValueOnce({
		...story,
		externalMcpServerId: "different",
	});
	expect(await ticket()).toContain("unverified");
	expect(h.resolve).not.toHaveBeenCalled();
});
it("rejects the wrong container or missing access before dispatch", async () => {
	h.resolve.mockResolvedValueOnce({
		status: "ready",
		target: { projectId: "other" },
	});
	expect(await ticket()).toContain("unverified");
	h.allowed.mockResolvedValue(false);
	expect(await ticket()).toContain("unverified");
	expect(h.read).not.toHaveBeenCalled();
});
it("discards a result after a connection is revoked", async () => {
	h.read.mockImplementationOnce(async () => {
		h.resolve.mockResolvedValue({ status: "not_connected" });
		return "Completed";
	});
	expect(await ticket()).toContain("unverified");
});
it("never repeats provider errors or formatted states", async () => {
	h.read
		.mockRejectedValueOnce(new Error("private data"))
		.mockResolvedValueOnce("Done\n[link](https://example.com)");
	for (let i = 0; i < 2; i++) {
		expect(await ticket()).toBe(
			"External status unverified. Showing the Fabric roadmap.",
		);
	}
});
it("compares branch heads without claiming to verify file contents", async () => {
	expect(await source()).toContain("branch changed");
	expect(h.head).toHaveBeenCalledWith(
		{ ...actor, repositoryIntegrationId: "repo", ref: "main" },
		expect.any(Number),
		expect.any(AbortSignal),
	);
	h.head.mockResolvedValueOnce({ kind: "found", sha: "saved" });
	expect(await source()).toContain("does not verify individual file");
});
it("requires repository permission and respects active runs, paused sync and version changes", async () => {
	h.allowed.mockImplementation(async (_a, key) => key !== "repo");
	expect(await source()).toContain("unavailable");
	h.allowed.mockResolvedValue(true);
	for (const patch of [
		{ activeRunKey: "active" },
		{ automaticPausedReason: "paused" },
		{ organizationId: "other" },
	]) {
		h.get.mockResolvedValueOnce({
			updatedAt,
			repositorySync: { ...sync, ...patch },
		});
		expect(await source()).toContain("unavailable");
	}
	expect(await verifySource(actor, "source", new Date(0))).toContain(
		"unavailable",
	);
	expect(h.head).not.toHaveBeenCalled();
});
it("rejects a changed binding after the read", async () => {
	h.head.mockImplementationOnce(async () => {
		h.get.mockResolvedValue(null);
		return { kind: "found", sha: "saved" };
	});
	expect(await source()).toContain("unavailable");
});
it("checks only the connected user's file inside the bound folder", async () => {
	h.get.mockResolvedValue({ updatedAt });
	expect(await source()).toContain("matches");
	expect(h.connection).toHaveBeenCalledWith({
		organizationId: "org",
		userId: "user",
	});
	expect(h.lookup).toHaveBeenCalledWith(
		own,
		{
			includeVersion: true,
			driveId: "drive",
			folderItemId: "parent",
			itemIds: ["item"],
		},
		expect.anything(),
	);
	h.lookup.mockResolvedValueOnce({
		items: [{ state: "inside", itemId: "item", contentVersion: "new" }],
	});
	expect(await source()).toContain("changed since import");
});
it("does not treat moved, inaccessible or mismatched files as current", async () => {
	h.get.mockResolvedValue({ updatedAt });
	h.enabled.mockResolvedValueOnce(false);
	expect(await source()).toContain("unavailable");
	h.connection.mockResolvedValueOnce({ status: "not_connected" });
	expect(await source()).toContain("unavailable");
	expect(h.lookup).not.toHaveBeenCalled();
	for (const patch of [{ itemId: "other" }, { contentVersion: undefined }]) {
		h.lookup.mockResolvedValueOnce({
			items: [
				{
					state: "inside",
					itemId: "item",
					contentVersion: "old",
					...patch,
				},
			],
		});
		expect(await source()).toContain("unavailable");
	}
});
it("releases the chat when a provider fails to settle", async () => {
	const controller = new AbortController();
	vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(controller.signal);
	h.head.mockImplementationOnce(() => {
		controller.abort();
		return new Promise(() => {});
	});
	expect(await source()).toContain("unavailable");
	expect(h.head).toHaveBeenCalledOnce();
});
it("does not publish a file comparison when the reader disconnects during a check", async () => {
	h.get.mockResolvedValue({ updatedAt });
	h.connection
		.mockResolvedValueOnce({ status: "connected", connection: own })
		.mockResolvedValueOnce({ status: "not_connected" });
	expect(await source()).toContain("unavailable");
	expect(h.lookup).toHaveBeenCalledOnce();
});
it.each(["gone", "outside"])(
	"marks a file reported %s as historical",
	async (state) => {
		h.get.mockResolvedValue({ updatedAt });
		h.lookup.mockResolvedValueOnce({ items: [{ state, itemId: "item" }] });
		expect(await source()).toContain("historical");
		expect(h.files).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					status: { in: ["IMPORTED", "FAILED"] },
				}),
			}),
		);
	},
);
it("separates local-only from closed or disconnected tickets", async () => {
	h.story
		.mockResolvedValueOnce({ ...story, externalId: null })
		.mockResolvedValueOnce({ ...story, draftingStage: "CLOSED" })
		.mockResolvedValueOnce({
			...story,
			project: { ...story.project, projectManagementMcpConfigId: null },
		});
	expect(await ticket()).toBeUndefined();
	expect(await ticket()).toContain("unverified");
	expect(await ticket()).toContain("unverified");
	expect(h.read).not.toHaveBeenCalled();
});
