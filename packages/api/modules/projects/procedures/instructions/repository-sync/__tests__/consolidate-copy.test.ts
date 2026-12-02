/**
 * Copy AI files (specs/2026-12-01-copy-ai-files): the shared commands every
 * transport calls. A COPY run is recorded and started without the cleanup
 * step, a copy syncs one way under a claim (one at a time), each command
 * checks the actor's live permissions itself, and the audit row names a
 * non-Portal actor and its transport. The database, provider reads, GitHub
 * and Temporal are mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	listRepositoryTree: vi.fn(),
	readRepositoryFile: vi.fn(),
	createGitHubRepository: vi.fn(),
	createProjectRepoIntegration: vi.fn(),
	createInstructionConsolidation: vi.fn(),
	getKeptInstructionConsolidationPaths: vi.fn(),
	getLatestInstructionConsolidation: vi.fn(),
	getRunningInstructionConsolidation: vi.fn(),
	updateInstructionConsolidation: vi.fn(),
	getGitHubWorkflowCredential: vi.fn(),
	startInstructionConsolidationWorkflow: vi.fn(),
	startInstructionConsolidationSyncWorkflow: vi.fn(),
	claimInstructionConsolidationSync: vi.fn(),
	releaseInstructionConsolidationSync: vi.fn(),
	assertProjectPermission: vi.fn(async () => undefined),
	recordAuditFromRequest: vi.fn(),
}));

vi.mock("@repo/config", () => ({
	config: { mails: { from: "fabric@example.com" } },
}));
vi.mock("@repo/connectors", async () => {
	const actual =
		await vi.importActual<typeof import("@repo/connectors")>(
			"@repo/connectors",
		);
	return {
		GITHUB_REPOSITORY_NAME_PATTERN: actual.GITHUB_REPOSITORY_NAME_PATTERN,
		isRepositoryTreeProvider: actual.isRepositoryTreeProvider,
		listRepositoryTree: m.listRepositoryTree,
		readRepositoryFile: m.readRepositoryFile,
		createGitHubRepository: m.createGitHubRepository,
	};
});
vi.mock("@repo/database", () => ({
	db: {},
	createInstructionConsolidation: m.createInstructionConsolidation,
	createProjectRepoIntegration: m.createProjectRepoIntegration,
	getKeptInstructionConsolidationPaths:
		m.getKeptInstructionConsolidationPaths,
	getLatestInstructionConsolidation: m.getLatestInstructionConsolidation,
	getRunningInstructionConsolidation: m.getRunningInstructionConsolidation,
	updateInstructionConsolidation: m.updateInstructionConsolidation,
	claimInstructionConsolidationSync: m.claimInstructionConsolidationSync,
	releaseInstructionConsolidationSync: m.releaseInstructionConsolidationSync,
}));
vi.mock("@repo/instructions", async () => ({
	...(await vi.importActual<typeof import("@repo/instructions")>(
		"@repo/instructions",
	)),
	renderDirectCommitText: () => ({
		ok: true,
		author: { name: "Fabric", email: "fabric@example.com" },
		committer: { name: "Fabric", email: "fabric@example.com" },
	}),
}));
vi.mock("@repo/integrations/github", () => ({
	getGitHubWorkflowCredential: m.getGitHubWorkflowCredential,
}));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn(async () => ({})),
}));
vi.mock("@repo/temporal/instruction-consolidation-start", () => ({
	startInstructionConsolidationWorkflow:
		m.startInstructionConsolidationWorkflow,
	startInstructionConsolidationSyncWorkflow:
		m.startInstructionConsolidationSyncWorkflow,
}));
vi.mock("@repo/utils", () => ({
	decryptApiKey: (v: string) => v,
	encryptApiKey: (v: string) => `enc:${v}`,
}));
vi.mock("../../../../../../lib/audit", () => ({
	recordAuditFromRequest: m.recordAuditFromRequest,
}));
vi.mock("../../../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (o: unknown) => o,
}));
vi.mock("../../../../../../orpc/middleware/project-visibility", () => ({
	projectNotFoundUnlessVisible: vi.fn(),
}));
vi.mock("../../../../../../orpc/procedures", async () => {
	const { Permissions } =
		await vi.importActual<typeof import("@repo/permissions")>(
			"@repo/permissions",
		);
	function builder(schema?: unknown) {
		const b: Record<string, unknown> = {};
		b.use = () => b;
		b.route = () => b;
		b.input = (next: unknown) => builder(next);
		b.handler = (fn: unknown) => ({ handler: fn, inputSchema: schema });
		return b;
	}
	return {
		tenantProtectedProcedure: builder(),
		requireProjectPermission: vi.fn(),
		assertProjectPermission: m.assertProjectPermission,
		Permissions,
	};
});
vi.mock("../../hosting-organization", () => ({
	requireHostingOrganizationId: vi.fn(async () => "org-1"),
}));
vi.mock("../../migration-freeze", () => ({
	assertNoOpenMigration: vi.fn(async () => undefined),
}));
vi.mock("../repository", async () => ({
	repositoryReadError: (
		await vi.importActual<typeof import("../repository")>("../repository")
	).repositoryReadError,
	loadInstructionSyncIntegration: vi.fn(async () => ({
		id: "int-code",
		provider: "GITHUB",
		authMethod: "PAT",
		repositoryUrl: "https://github.com/example-org/example-product",
		repositoryOwner: "example-org",
		repositoryName: "example-product",
		defaultBranch: "main",
		azureOrganization: null,
	})),
	resolveInstructionSyncCredential: vi.fn(async () => ({
		token: "token",
		refreshFault: null,
	})),
}));

import { Permissions } from "@repo/permissions";
import {
	getConsolidationCommand,
	retryConsolidationCommand,
	startConsolidationCommand,
	startConsolidationInput,
	syncConsolidationCommand,
} from "../consolidate";

const portal = {
	userId: "user-1",
	userName: "Example Member",
	type: "user" as const,
	via: "portal" as const,
	request: { user: { id: "user-1", email: "dev@example.com" } },
};
const mcp = {
	userId: "user-1",
	userName: "Example Member",
	type: "agent" as const,
	via: "mcp" as const,
};

const COPY_RUN = {
	id: "run-1",
	mode: "COPY",
	status: "COMPLETED",
	step: "DONE",
	fileCount: 2,
	targetIntegrationId: "int-target",
	targetRepositoryUrl:
		"https://github.com/example-org/example-product-ai-instructions",
	cleanupPullRequestUrl: null,
	error: null,
	syncStatus: null,
	syncCount: 0,
	lastSyncedSourceSha: null,
	lastSyncedCommitSha: null,
	lastSyncedAt: null,
	lastSyncChanged: null,
	lastSyncDeleted: null,
	syncError: null,
	createdAt: new Date(0),
	updatedAt: new Date(0),
};

beforeEach(() => {
	vi.clearAllMocks();
	m.assertProjectPermission.mockResolvedValue(undefined);
	m.listRepositoryTree.mockResolvedValue({
		ok: true,
		truncated: false,
		entries: ["CLAUDE.md", ".claude/rules/git.md"].map((path) => ({
			path,
			type: "file",
			mode: "100644",
		})),
	});
	m.readRepositoryFile.mockResolvedValue({ ok: true, state: "absent" });
	m.getKeptInstructionConsolidationPaths.mockResolvedValue([]);
	m.getRunningInstructionConsolidation.mockResolvedValue(null);
	m.getGitHubWorkflowCredential.mockResolvedValue({
		token: "stored",
		kind: "pat",
	});
	m.createGitHubRepository.mockResolvedValue({
		ok: true,
		repository: {
			url: "https://github.com/example-org/example-product-ai-instructions",
			owner: "example-org",
			name: "example-product-ai-instructions",
			defaultBranch: "main",
		},
	});
	m.createProjectRepoIntegration.mockResolvedValue({ id: "int-target" });
	m.createInstructionConsolidation.mockImplementation(async (row) => ({
		...COPY_RUN,
		mode: row.mode,
		status: "RUNNING",
		step: "CREATED",
		fileCount: row.files.length,
	}));
});

const start = (mode?: "COPY" | "MOVE") =>
	startConsolidationInput.parse({
		repositoryIntegrationId: "int-code",
		...(mode ? { mode } : {}),
		repository: {
			owner: "example-org",
			name: "example-product-ai-instructions",
		},
		include: ["CLAUDE.md"],
	});

describe("startConsolidationCommand", () => {
	it("defaults to MOVE: a run and a workflow without a mode", async () => {
		await startConsolidationCommand(
			{ ...start(), projectId: "proj-1" },
			portal,
		);
		expect(m.createInstructionConsolidation).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "MOVE" }),
		);
		expect(
			m.startInstructionConsolidationWorkflow.mock.calls[0]?.[1],
		).not.toHaveProperty("mode");
	});

	it("records a COPY and tells the workflow to skip the cleanup", async () => {
		const result = await startConsolidationCommand(
			{ ...start("COPY"), projectId: "proj-1" },
			portal,
		);
		expect(m.createInstructionConsolidation).toHaveBeenCalledWith(
			expect.objectContaining({ mode: "COPY" }),
		);
		expect(
			m.startInstructionConsolidationWorkflow.mock.calls[0]?.[1],
		).toMatchObject({
			mode: "COPY",
			organizationId: "org-1",
			userId: "user-1",
		});
		expect((result.run as { mode: string }).mode).toBe("COPY");
		expect(m.recordAuditFromRequest).toHaveBeenCalledWith(
			portal.request,
			expect.objectContaining({
				action: "project.instructions.consolidation_started",
				metadata: expect.objectContaining({
					mode: "COPY",
					fileCount: 1,
				}),
			}),
		);
	});

	it("checks both live permissions for every transport, and audits an MCP actor as itself", async () => {
		await startConsolidationCommand(
			{ ...start("COPY"), projectId: "proj-1" },
			mcp,
		);
		expect(m.assertProjectPermission.mock.calls.map((c) => c[2])).toEqual([
			Permissions.INSTRUCTION_CREATE,
			Permissions.PROJECT_SETTINGS_EDIT,
		]);
		expect(m.recordAuditFromRequest).toHaveBeenCalledWith(
			{},
			expect.objectContaining({
				actor: { type: "agent", userId: "user-1" },
				metadata: expect.objectContaining({ via: "mcp" }),
			}),
		);
	});

	it("stops before creating anything when the permission is refused", async () => {
		m.assertProjectPermission.mockRejectedValueOnce(
			Object.assign(new Error("No permission"), { code: "FORBIDDEN" }),
		);
		await expect(
			startConsolidationCommand(
				{ ...start("COPY"), projectId: "proj-1" },
				mcp,
			),
		).rejects.toThrow("No permission");
		expect(m.createGitHubRepository).not.toHaveBeenCalled();
		expect(m.createInstructionConsolidation).not.toHaveBeenCalled();
	});
});

describe("syncConsolidationCommand", () => {
	it("claims a sync of the completed copy and starts its workflow", async () => {
		m.getLatestInstructionConsolidation.mockResolvedValue(COPY_RUN);
		m.claimInstructionConsolidationSync.mockResolvedValue(4);
		await syncConsolidationCommand({ projectId: "proj-1" }, portal);
		expect(m.claimInstructionConsolidationSync).toHaveBeenCalledWith(
			"run-1",
			"proj-1",
		);
		expect(
			m.startInstructionConsolidationSyncWorkflow.mock.calls[0]?.[1],
		).toMatchObject({
			consolidationId: "run-1",
			projectId: "proj-1",
			organizationId: "org-1",
			userId: "user-1",
			syncNumber: 4,
		});
		expect(m.recordAuditFromRequest).toHaveBeenCalledWith(
			portal.request,
			expect.objectContaining({
				action: "project.instructions.consolidation_synced",
				metadata: { syncNumber: 4, fileCount: 2 },
			}),
		);
	});

	it.each([
		["a move", { ...COPY_RUN, mode: "MOVE" }],
		["a running copy", { ...COPY_RUN, status: "RUNNING" }],
		["no run", null],
	])("refuses %s with NOTHING_TO_SYNC", async (_label, run) => {
		m.getLatestInstructionConsolidation.mockResolvedValue(run);
		await expect(
			syncConsolidationCommand({ projectId: "proj-1" }, portal),
		).rejects.toMatchObject({ data: { code: "NOTHING_TO_SYNC" } });
		expect(m.claimInstructionConsolidationSync).not.toHaveBeenCalled();
	});

	it("refuses a second sync while one runs", async () => {
		m.getLatestInstructionConsolidation.mockResolvedValue(COPY_RUN);
		m.claimInstructionConsolidationSync.mockResolvedValue(null);
		await expect(
			syncConsolidationCommand({ projectId: "proj-1" }, portal),
		).rejects.toMatchObject({ data: { code: "SYNC_RUNNING" } });
		expect(
			m.startInstructionConsolidationSyncWorkflow,
		).not.toHaveBeenCalled();
	});

	it("releases the claim when the workflow cannot start", async () => {
		m.getLatestInstructionConsolidation.mockResolvedValue(COPY_RUN);
		m.claimInstructionConsolidationSync.mockResolvedValue(1);
		m.startInstructionConsolidationSyncWorkflow.mockRejectedValue(
			new Error("temporal down"),
		);
		await expect(
			syncConsolidationCommand({ projectId: "proj-1" }, portal),
		).rejects.toThrow("temporal down");
		expect(m.releaseInstructionConsolidationSync).toHaveBeenCalledWith(
			"run-1",
			"proj-1",
			"The sync could not be started. Try again.",
		);
		expect(m.recordAuditFromRequest).not.toHaveBeenCalled();
	});

	it("needs both live permissions", async () => {
		m.assertProjectPermission.mockRejectedValueOnce(
			new Error("No permission"),
		);
		await expect(
			syncConsolidationCommand({ projectId: "proj-1" }, mcp),
		).rejects.toThrow("No permission");
		expect(m.getLatestInstructionConsolidation).not.toHaveBeenCalled();
	});
});

describe("retryConsolidationCommand", () => {
	it("retries a failed copy as a copy", async () => {
		m.getLatestInstructionConsolidation.mockResolvedValue({
			...COPY_RUN,
			status: "FAILED",
		});
		await retryConsolidationCommand({ projectId: "proj-1" }, portal);
		expect(
			m.startInstructionConsolidationWorkflow.mock.calls[0]?.[1],
		).toMatchObject({ mode: "COPY" });
	});
});

describe("getConsolidationCommand", () => {
	it("shows a copy's last sync, and needs only INSTRUCTION_READ", async () => {
		m.getLatestInstructionConsolidation.mockResolvedValue({
			...COPY_RUN,
			syncStatus: "COMPLETED",
			lastSyncedSourceSha: "a".repeat(40),
			lastSyncedCommitSha: null,
			lastSyncChanged: 0,
			lastSyncDeleted: 0,
			lastSyncedAt: new Date(0),
		});
		const { run } = await getConsolidationCommand(
			{ projectId: "proj-1" },
			mcp,
		);
		expect(run?.sync).toMatchObject({
			status: "COMPLETED",
			commitSha: null,
			changed: 0,
		});
		expect(m.assertProjectPermission.mock.calls.map((c) => c[2])).toEqual([
			Permissions.INSTRUCTION_READ,
		]);
	});
});
