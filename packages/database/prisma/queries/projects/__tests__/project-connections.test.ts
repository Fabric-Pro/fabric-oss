import { beforeEach, describe, expect, it, vi } from "vitest";

const { dbMock } = vi.hoisted(() => ({
	dbMock: {
		project: { findFirst: vi.fn() },
		projectRepositoryIntegration: { findMany: vi.fn() },
		projectDocumentFolder: { findMany: vi.fn() },
		projectTranscriptFolder: { findMany: vi.fn() },
		projectLinkedTeamsChannel: { findMany: vi.fn() },
		projectLinkedTeamsChat: { findMany: vi.fn() },
		projectLinkedSlackChannel: { findMany: vi.fn() },
		credential: { findMany: vi.fn() },
		user: { findMany: vi.fn() },
		mCPServer: { findUnique: vi.fn() },
	},
}));

vi.mock("../../../client", () => ({ db: dbMock }));

const { listProjectConnections } = await import("../project-connections");

const project = {
	projectManagementMcpServerId: "key:github-projects",
	projectManagementContainerName: "example-org / Roadmap (#3)",
	projectManagementContainerId: "PVT_board",
	projectManagementAdditionalContext: { credentialId: "cred-pm" },
	meetingTranscriptSyncEnabled: false,
	meetingTranscriptSyncUserId: null,
};

beforeEach(() => {
	for (const table of Object.values(dbMock)) {
		for (const fn of Object.values(table)) {
			fn.mockReset();
		}
	}
	dbMock.project.findFirst.mockResolvedValue(project);
	for (const t of [
		dbMock.projectRepositoryIntegration,
		dbMock.projectDocumentFolder,
		dbMock.projectTranscriptFolder,
		dbMock.projectLinkedTeamsChannel,
		dbMock.projectLinkedTeamsChat,
		dbMock.projectLinkedSlackChannel,
	]) {
		t.findMany.mockResolvedValue([]);
	}
	dbMock.credential.findMany.mockResolvedValue([]);
	dbMock.user.findMany.mockResolvedValue([]);
});

describe("listProjectConnections", () => {
	it("returns nothing for a project outside the organization", async () => {
		dbMock.project.findFirst.mockResolvedValue(null);
		expect(
			await listProjectConnections({
				projectId: "p1",
				organizationId: "o2",
			}),
		).toEqual([]);
		expect(dbMock.project.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: "p1", organizationId: "o2" },
			}),
		);
	});

	it("shows the PM tool with its bound credential and the account it acts as", async () => {
		dbMock.credential.findMany.mockResolvedValue([
			{
				id: "cred-pm",
				label: "Board token",
				provider: "GITHUB",
				kind: "PAT",
				status: "NEEDS_REAUTH",
				externalAccountLogin: "example-dev",
				lastCheckedAt: null,
				lastError: "GitHub rejected the stored secret (401).",
			},
		]);

		const [pm] = await listProjectConnections({
			projectId: "p1",
			organizationId: "o1",
		});

		expect(pm).toMatchObject({
			id: "pm",
			title: "github-projects: example-org / Roadmap (#3)",
			settingsTab: "project-management",
			credential: { id: "cred-pm", externalAccountLogin: "example-dev" },
			state: "attention",
			stateText: "GitHub rejected the stored secret (401).",
		});
		// Credentials are read in the project's organization only.
		expect(dbMock.credential.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: { in: ["cred-pm"] }, organizationId: "o1" },
			}),
		);
	});

	it("says when the PM tool uses each member's own connection", async () => {
		dbMock.project.findFirst.mockResolvedValue({
			...project,
			projectManagementAdditionalContext: {},
		});
		const [pm] = await listProjectConnections({
			projectId: "p1",
			organizationId: "o1",
		});
		expect(pm).toMatchObject({
			credential: null,
			usesViewerConnection: true,
			state: "unknown",
		});
	});

	it("names whose connection a repository and a failing channel use", async () => {
		dbMock.projectRepositoryIntegration.findMany.mockResolvedValue([
			{
				id: "r1",
				provider: "GITHUB",
				authMethod: "OAUTH",
				repositoryOwner: "example-org",
				repositoryName: "app",
				credentialId: null,
				status: "TOKEN_EXPIRED",
				lastHealthCheck: null,
				lastError: "Token expired",
				configuredByUserId: "u1",
			},
		]);
		dbMock.projectLinkedSlackChannel.findMany.mockResolvedValue([
			{
				id: "s1",
				teamName: "Example",
				channelName: "dev",
				deactivatedAt: null,
				consecutiveFailures: 2,
				lastErrorMessage: "not_in_channel",
				lastErrorAt: null,
				userId: "u1",
			},
		]);
		dbMock.user.findMany.mockResolvedValue([
			{ id: "u1", name: "Dev Example", email: "dev@example.com" },
		]);

		const rows = await listProjectConnections({
			projectId: "p1",
			organizationId: "o1",
		});

		expect(rows.find((r) => r.kind === "repository")).toMatchObject({
			title: "example-org/app",
			person: { name: "Dev Example" },
			state: "attention",
			stateText: "Token expired",
			settingsTab: "development",
		});
		expect(rows.find((r) => r.kind === "slack-channel")).toMatchObject({
			title: "#dev",
			state: "attention",
			stateText: "not_in_channel",
			settingsTab: "knowledge",
		});
	});
});
