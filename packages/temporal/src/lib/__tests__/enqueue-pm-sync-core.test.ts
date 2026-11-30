import type { Client } from "@temporalio/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	storyFindFirst: vi.fn(),
	storyUpdate: vi.fn(),
	projectFindUnique: vi.fn(),
	mcpServerFindUnique: vi.fn(),
	resolvePMConfigForUser: vi.fn(),
	markPmSyncFailedUnlessPending: vi.fn(),
	workflowStart: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		userStory: { findFirst: h.storyFindFirst, update: h.storyUpdate },
		project: { findUnique: h.projectFindUnique },
		mCPServer: { findUnique: h.mcpServerFindUnique },
	},
	PmSyncStatus: { PENDING: "PENDING", FAILED: "FAILED", SUCCESS: "SUCCESS" },
	markPmSyncFailedUnlessPending: h.markPmSyncFailedUnlessPending,
	isGitLabPersonalMcpServerKey: (key: string | null | undefined) =>
		key === "gitlab" || key === "gitlab-official",
	isPmServerIdKeySentinel: (id: string) => id.startsWith("key:"),
	readPmServerIdKeySentinel: (id: string) => id.slice("key:".length),
	resolvePMConfigForUser: h.resolvePMConfigForUser,
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { enqueuePmSyncCore } from "../enqueue-pm-sync-core";

// Test double at the Temporal boundary: only `workflow.start` is exercised.
const fakeTemporalClient = {
	workflow: { start: h.workflowStart },
} as unknown as Pick<Client, "workflow">;

function project(overrides: Record<string, unknown>) {
	return {
		id: "project-1",
		organizationId: "org-1",
		readOnlyMode: false,
		projectManagementMcpServerId: "server-row-1",
		projectManagementMcpConfigId: null,
		projectManagementContainerId: "example-group/example-project",
		projectManagementContainerName: "example-group/example-project",
		projectManagementAdditionalContext: null,
		...overrides,
	};
}

function enqueue(
	overrides: Partial<Parameters<typeof enqueuePmSyncCore>[0]> = {},
) {
	return enqueuePmSyncCore({
		itemId: "story-1",
		itemType: "story",
		projectId: "project-1",
		userId: "user-1",
		triggerSource: "auto-push",
		getTemporalClient: async () => fakeTemporalClient,
		...overrides,
	});
}

function startedWith() {
	return h.workflowStart.mock.calls[0]?.[1]?.args?.[0] as {
		mcpConfigId: string | null;
		mcpServerId?: string;
		triggerSource: string;
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	h.storyFindFirst.mockResolvedValue({
		id: "story-1",
		externalId: null,
		kind: "FEATURE",
	});
	h.workflowStart.mockImplementation(
		async (_name: string, options: { workflowId: string }) => ({
			workflowId: options.workflowId,
		}),
	);
});

describe("enqueuePmSyncCore GitLab REST routing", () => {
	it("pushes a new item over GitLab REST when the server is stored as a catalog row id", async () => {
		h.projectFindUnique.mockResolvedValue(project({}));
		h.mcpServerFindUnique.mockResolvedValue({ key: "gitlab-official" });

		const result = await enqueue({ forceInitialPush: true });

		expect(result.enqueued).toBe(true);
		expect(h.mcpServerFindUnique).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "server-row-1" } }),
		);
		expect(startedWith()).toMatchObject({
			mcpConfigId: null,
			mcpServerId: "server-row-1",
		});
	});

	it("pushes a new item over GitLab REST when the server is stored as the key sentinel", async () => {
		h.projectFindUnique.mockResolvedValue(
			project({ projectManagementMcpServerId: "key:gitlab-official" }),
		);

		const result = await enqueue({ forceInitialPush: true });

		expect(result.enqueued).toBe(true);
		expect(h.mcpServerFindUnique).not.toHaveBeenCalled();
		expect(startedWith()).toMatchObject({ mcpConfigId: null });
	});

	it("auto-syncs an edit to a linked ticket in a catalog-row GitLab project", async () => {
		h.storyFindFirst.mockResolvedValue({
			id: "story-1",
			externalId: "42",
			kind: "FEATURE",
		});
		h.projectFindUnique.mockResolvedValue(project({}));
		h.mcpServerFindUnique.mockResolvedValue({ key: "gitlab-official" });

		const result = await enqueue({ triggerSource: "manual-edit" });

		expect(result.enqueued).toBe(true);
		expect(startedWith()).toMatchObject({
			mcpConfigId: null,
			triggerSource: "manual-edit",
		});
	});

	it("falls back to GitLab REST for a catalog row id when the caller has no own MCP config", async () => {
		h.projectFindUnique.mockResolvedValue(
			project({ projectManagementMcpConfigId: "config-owner" }),
		);
		h.mcpServerFindUnique.mockResolvedValue({ key: "gitlab-official" });
		h.resolvePMConfigForUser.mockResolvedValue(null);

		const result = await enqueue({ forceInitialPush: true });

		expect(result.enqueued).toBe(true);
		expect(startedWith()).toMatchObject({ mcpConfigId: null });
	});

	it("does not push for a catalog row id of another tool with no MCP config", async () => {
		h.projectFindUnique.mockResolvedValue(project({}));
		h.mcpServerFindUnique.mockResolvedValue({ key: "azure-devops" });

		const result = await enqueue({ forceInitialPush: true });

		expect(result).toEqual({ enqueued: false, reason: "no-pm-config" });
		expect(h.workflowStart).not.toHaveBeenCalled();
		expect(h.storyUpdate).not.toHaveBeenCalled();
	});

	it("does not read the server key when the caller's own MCP config resolves", async () => {
		h.projectFindUnique.mockResolvedValue(
			project({ projectManagementMcpConfigId: "config-owner" }),
		);
		h.resolvePMConfigForUser.mockResolvedValue({
			id: "config-caller",
			enabled: true,
		});

		const result = await enqueue({ forceInitialPush: true });

		expect(result.enqueued).toBe(true);
		expect(h.mcpServerFindUnique).not.toHaveBeenCalled();
		expect(startedWith()).toMatchObject({ mcpConfigId: "config-caller" });
	});
});
