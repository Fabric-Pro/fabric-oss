import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
	listProjectConnections: vi.fn(),
	readCredentialSecret: vi.fn(),
	recordCheck: vi.fn(),
	checkWithProvider: vi.fn(),
	resolveOrg: vi.fn(),
	getBoard: vi.fn(),
}));

vi.mock("@repo/integrations/github/projects-pm-adapter", () => ({
	GITHUB_PROJECTS_PM_SERVER_KEY: "github-remote",
	getGitHubProjectBoard: m.getBoard,
}));

vi.mock("@repo/database", () => ({
	listProjectConnections: m.listProjectConnections,
	readCredentialSecret: m.readCredentialSecret,
	recordCredentialCheckIfGeneration: m.recordCheck,
}));
vi.mock("../../../credential-manager/lib/verify-credential", () => ({
	checkCredentialWithProvider: m.checkWithProvider,
}));
vi.mock("../../lib/project-organization", () => ({
	resolveProjectOrganizationId: m.resolveOrg,
}));
vi.mock("../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = () => builder;
	builder.output = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		requireProjectPermission: () => (c: unknown) => c,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
	};
});

const { listProjectConnectionsProcedure, checkProjectConnectionsProcedure } =
	await import("../connections");
type Handler = (a: unknown) => Promise<Record<string, unknown>>;
const list = (
	listProjectConnectionsProcedure as unknown as { handler: Handler }
).handler;
const check = (
	checkProjectConnectionsProcedure as unknown as { handler: Handler }
).handler;

const input = { input: { projectId: "p1", organizationId: "o1" } };

const row = (id: string, credentialId: string | null, state = "ok") => ({
	id,
	state,
	credential: credentialId ? { id: credentialId } : null,
});

beforeEach(() => {
	vi.clearAllMocks();
	m.resolveOrg.mockResolvedValue("o1");
});

describe("project connections", () => {
	it("lists rows in the project's own organization and counts what needs attention", async () => {
		m.listProjectConnections.mockResolvedValue([
			row("pm", "c1", "attention"),
			row("repository:r1", null),
		]);
		const result = await list(input);
		expect(m.resolveOrg).toHaveBeenCalledWith("o1", "p1");
		expect(m.listProjectConnections).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "o1",
		});
		expect(result.needsAttention).toBe(1);
	});

	it("checks each bound credential once and records valid and rejected answers", async () => {
		m.listProjectConnections.mockResolvedValue([
			row("pm", "c1"),
			row("repository:r1", "c1"),
			row("repository:r2", "c2"),
			row("document-folder:f1", null),
		]);
		m.readCredentialSecret.mockImplementation(async ({ id }) => ({
			credential: { id, generation: 4 },
			secret: { token: "t" },
		}));
		m.checkWithProvider
			.mockResolvedValueOnce({ outcome: "valid", account: "example-dev" })
			.mockResolvedValueOnce({
				outcome: "rejected",
				message: "GitHub rejected the stored secret (401).",
			});

		const result = await check(input);

		expect(m.checkWithProvider).toHaveBeenCalledTimes(2);
		expect(m.recordCheck).toHaveBeenCalledWith({
			id: "c1",
			organizationId: "o1",
			generation: 4,
			outcome: "valid",
			lastError: undefined,
		});
		expect(m.recordCheck).toHaveBeenCalledWith(
			expect.objectContaining({ id: "c2", outcome: "rejected" }),
		);
		expect(result.checked).toEqual([
			expect.objectContaining({ credentialId: "c1", outcome: "valid" }),
			expect.objectContaining({
				credentialId: "c2",
				outcome: "rejected",
			}),
		]);
	});

	it("does not record an unreachable provider", async () => {
		m.listProjectConnections.mockResolvedValue([row("pm", "c1")]);
		m.readCredentialSecret.mockResolvedValue({
			credential: { id: "c1", generation: 1 },
			secret: { token: "t" },
		});
		m.checkWithProvider.mockResolvedValue({
			outcome: "unreachable",
			message: "The provider could not be reached.",
		});
		await check(input);
		expect(m.recordCheck).not.toHaveBeenCalled();
	});

	it("marks the PM row when its credential works but cannot see the board", async () => {
		m.listProjectConnections.mockResolvedValue([
			{
				id: "pm",
				kind: "pm",
				state: "unknown",
				credential: { id: "c1" },
				pmServerKey: "github-remote",
				pmContainerId: "PVT_board",
			},
		]);
		m.readCredentialSecret.mockResolvedValue({
			credential: { id: "c1", generation: 1 },
			secret: { token: "t" },
		});
		m.checkWithProvider.mockResolvedValue({
			outcome: "valid",
			account: "example-dev",
		});
		m.getBoard.mockRejectedValue(
			new Error("Could not resolve to a node with the global id"),
		);

		const result = await check(input);

		expect(m.getBoard).toHaveBeenCalledWith("t", "PVT_board");
		expect(result.rows).toEqual([
			{
				rowId: "pm",
				state: "attention",
				message: expect.stringContaining("not visible to example-dev"),
			},
		]);
	});

	it("confirms the PM row when the board reads", async () => {
		m.listProjectConnections.mockResolvedValue([
			{
				id: "pm",
				kind: "pm",
				state: "unknown",
				credential: { id: "c1" },
				pmServerKey: "github-remote",
				pmContainerId: "PVT_board",
			},
		]);
		m.readCredentialSecret.mockResolvedValue({
			credential: { id: "c1", generation: 1 },
			secret: { token: "t" },
		});
		m.checkWithProvider.mockResolvedValue({
			outcome: "valid",
			account: null,
		});
		m.getBoard.mockResolvedValue({});

		const result = await check(input);

		expect(result.rows).toEqual([
			expect.objectContaining({ rowId: "pm", state: "ok" }),
		]);
	});
});
