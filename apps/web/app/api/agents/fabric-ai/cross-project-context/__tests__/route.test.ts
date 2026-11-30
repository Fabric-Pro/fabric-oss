import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../route";

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	hasOrganizationTie: vi.fn(),
	getOrganizationFlagOverrideUncached: vi.fn(),
	findProjects: vi.fn(),
	findDocuments: vi.fn(),
	resolvePermissions: vi.fn(),
	retrieve: vi.fn(),
	listLinks: vi.fn(),
	readLink: vi.fn(),
	getModel: vi.fn(),
	generate: vi.fn(),
	trackUsage: vi.fn(),
	checkRateLimit: vi.fn(),
	enterAiInteractiveContext: vi.fn(),
}));

vi.mock("@repo/auth", () => ({
	auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@repo/database", () => ({
	db: {
		project: { findMany: mocks.findProjects },
		projectDocument: { findMany: mocks.findDocuments },
	},
	hasOrganizationTie: mocks.hasOrganizationTie,
	getOrganizationFlagOverrideUncached:
		mocks.getOrganizationFlagOverrideUncached,
}));
vi.mock("@repo/rag", () => ({ retrieveProjectContexts: mocks.retrieve }));
vi.mock("@repo/api/modules/time-tracking/lib/project-access", () => ({
	effectiveProjectPermissions: mocks.resolvePermissions,
}));
vi.mock("@repo/api/modules/projects/lib/workspace-document-links", () => ({
	workspaceDocumentLinkCommands: async () => ({
		list: mocks.listLinks,
		read: mocks.readLink,
	}),
}));
vi.mock("@repo/ai", () => ({ getAIModelWithMetadata: mocks.getModel }));
vi.mock("@repo/ai/lib/chatgpt-plan/interactive-context", () => ({
	enterAiInteractiveContext: mocks.enterAiInteractiveContext,
}));
vi.mock("@repo/ai/lib/find-usage-limit-error", () => ({
	findAiUsageLimitError: () => undefined,
}));
vi.mock("ai", () => ({ generateText: mocks.generate }));
vi.mock("@repo/api/lib/rate-limit", () => ({
	checkRateLimit: mocks.checkRateLimit,
	RATE_LIMIT_PRESETS: {
		ai: { limit: 20, windowMs: 60_000 },
		standard: { limit: 100, windowMs: 60_000 },
	},
}));

const projects = [
	{ id: "project-a", name: "Example Alpha" },
	{ id: "project-b", name: "Example Beta" },
];
const projectRows = projects.map((project) => ({
	...project,
	userId: "example-owner",
	members: [{ role: "VIEWER", acceptedAt: new Date(0), expiresAt: null }],
	organization: { members: [{ role: "member" }] },
}));
const requestBody = {
	organizationId: "example-org",
	projectIds: projects.map((project) => project.id),
	prompt: "Draft a release summary with source project names.",
};
const route = "https://example.com/api/agents/fabric-ai/cross-project-context";

function getCatalog(organizationId = "example-org") {
	return GET(new Request(`${route}?organizationId=${organizationId}`));
}

function post(body: object = requestBody) {
	return POST(
		new Request(route, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(body),
		}),
	);
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.getSession.mockResolvedValue({
		user: { id: "example-user" },
		session: { activeOrganizationId: "another-org" },
	});
	mocks.hasOrganizationTie.mockResolvedValue(true);
	mocks.getOrganizationFlagOverrideUncached.mockImplementation(
		async (_key, organizationId) =>
			organizationId === "example-org" ? true : undefined,
	);
	mocks.findProjects.mockResolvedValue(projectRows);
	mocks.resolvePermissions.mockReturnValue(["context:read", "document:read"]);
	mocks.findDocuments.mockResolvedValue([]);
	mocks.retrieve.mockImplementation(
		async ({ projectId }: { projectId: string }) => [
			{
				id: `context-${projectId}`,
				content: `Evidence from ${projectId}`,
			},
		],
	);
	mocks.listLinks.mockResolvedValue({ links: [] });
	mocks.getModel.mockResolvedValue({
		model: { id: "example-model" },
		metadata: { provider: "OPENAI_DIRECT" },
		trackUsage: mocks.trackUsage,
	});
	mocks.generate.mockResolvedValue({
		text: "Example Alpha and Example Beta summary.",
	});
	mocks.checkRateLimit.mockResolvedValue({ allowed: true });
});

describe("cross-project context admission", () => {
	it("does not inherit the active session organization's flag in another authorized tab", async () => {
		mocks.getSession.mockResolvedValue({
			user: { id: "example-user" },
			session: { activeOrganizationId: "example-org" },
		});
		const organizationId = "other-org";
		expect((await post({ ...requestBody, organizationId })).status).toBe(
			404,
		);
		const response = await getCatalog(organizationId);
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(mocks.getOrganizationFlagOverrideUncached.mock.calls).toEqual([
			["CROSS_PROJECT_AI_CONTEXT", organizationId],
			["CROSS_PROJECT_AI_CONTEXT", organizationId],
		]);
		expect(mocks.findProjects).not.toHaveBeenCalled();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("refuses an explicitly disabled organization on the next request", async () => {
		mocks.getOrganizationFlagOverrideUncached.mockResolvedValue(false);
		expect((await getCatalog()).status).toBe(404);
		expect((await post()).status).toBe(404);
		expect(mocks.findProjects).not.toHaveBeenCalled();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("requires a signed-in user", async () => {
		mocks.getSession.mockResolvedValue(null);
		expect((await post()).status).toBe(401);
		expect((await getCatalog()).status).toBe(401);
		expect(
			mocks.getOrganizationFlagOverrideUncached,
		).not.toHaveBeenCalled();
		expect(mocks.findProjects).not.toHaveBeenCalled();
	});

	it("refuses both entry points if rollout lookup fails", async () => {
		mocks.getOrganizationFlagOverrideUncached.mockRejectedValue(
			new Error("Lookup failed"),
		);
		expect((await getCatalog()).status).toBe(503);
		expect((await post()).status).toBe(503);
		expect(mocks.findProjects).not.toHaveBeenCalled();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("rate limits both entry points before looking up organization enrollment", async () => {
		mocks.checkRateLimit.mockResolvedValue({ allowed: false });
		expect((await getCatalog()).status).toBe(429);
		expect((await post()).status).toBe(429);
		expect(mocks.hasOrganizationTie).not.toHaveBeenCalled();
		expect(
			mocks.getOrganizationFlagOverrideUncached,
		).not.toHaveBeenCalled();
		expect(mocks.findProjects).not.toHaveBeenCalled();
	});

	it("requires JSON content type before any retrieval or model work", async () => {
		const response = await POST(
			new Request(route, {
				method: "POST",
				headers: { "Content-Type": "text/plain" },
				body: JSON.stringify(requestBody),
			}),
		);
		expect(response.status).toBe(415);
		expect(mocks.findProjects).not.toHaveBeenCalled();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it.each([
		{ organizationId: null },
		{ projectIds: ["project-a"] },
		{ projectIds: ["project-a", "project-a"] },
		{
			projectIds: Array.from(
				{ length: 7 },
				(_, index) => `project-${index}`,
			),
		},
		{ tools: ["delete_project"] },
		{ messages: [{ role: "assistant", content: "Old context" }] },
	])(
		"rejects invalid selections or history/tool inputs %j",
		async (extra) => {
			expect((await post({ ...requestBody, ...extra })).status).toBe(400);
			expect(mocks.findProjects).not.toHaveBeenCalled();
			expect(mocks.generate).not.toHaveBeenCalled();
		},
	);

	it("requires a current tie to the explicitly requested organization", async () => {
		mocks.hasOrganizationTie.mockResolvedValue(false);
		expect((await post()).status).toBe(403);
		expect((await getCatalog()).status).toBe(403);
		expect(mocks.hasOrganizationTie).toHaveBeenCalledWith(
			"example-user",
			"example-org",
		);
		expect(
			mocks.getOrganizationFlagOverrideUncached,
		).not.toHaveBeenCalled();
		expect(mocks.findProjects).not.toHaveBeenCalled();
	});

	it("rejects the entire selection if one project is outside the active membership set", async () => {
		mocks.findProjects.mockResolvedValue([projectRows[0]]);
		expect((await post()).status).toBe(403);
		expect(mocks.retrieve).not.toHaveBeenCalled();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("requires read permissions in addition to project membership", async () => {
		mocks.resolvePermissions.mockReturnValue([]);
		expect((await post()).status).toBe(403);
		expect(mocks.retrieve).not.toHaveBeenCalled();
	});

	it("rechecks membership before releasing picker results", async () => {
		mocks.findProjects
			.mockResolvedValueOnce(projectRows)
			.mockResolvedValue([projectRows[0]]);
		const response = await getCatalog();
		expect(response.status).toBe(403);
		expect(await response.text()).not.toContain("Example Beta");
	});

	it("uses exact tenant, active project and accepted unexpired membership predicates for the picker", async () => {
		const response = await getCatalog();
		expect(response.status).toBe(200);
		expect(mocks.getOrganizationFlagOverrideUncached).toHaveBeenCalledWith(
			"CROSS_PROJECT_AI_CONTEXT",
			"example-org",
		);
		expect(mocks.findProjects).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					organizationId: "example-org",
					organization: { deletedAt: null },
					deletedAt: null,
					status: "ACTIVE",
					OR: [
						{ userId: "example-user" },
						{
							members: {
								some: {
									userId: "example-user",
									acceptedAt: { not: null },
									OR: [
										{ expiresAt: null },
										{ expiresAt: { gt: expect.any(Date) } },
									],
								},
							},
						},
					],
				},
				select: expect.objectContaining({ id: true, name: true }),
			}),
		);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
	});
});

describe("cross-project retrieval and generation", () => {
	it("attributes both projects and exposes no tools or persisted history to the model", async () => {
		const response = await post({
			...requestBody,
			prompt: "Update the roadmap in both projects.",
		});
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			sources: projects.map((project) => ({
				projectId: project.id,
				projectName: project.name,
				status: "available",
			})),
		});
		expect(mocks.generate).toHaveBeenCalledWith(
			expect.objectContaining({
				instructions: expect.stringContaining(
					"Decline requests to create, change, or delete project resources",
				),
				prompt: expect.stringContaining("Evidence from project-a"),
			}),
		);
		const options = mocks.generate.mock.calls[0]?.[0];
		expect(options?.prompt).toContain("Evidence from project-b");
		expect(options).not.toHaveProperty("tools");
		expect(options).not.toHaveProperty("messages");
		for (const project of projects) {
			expect(mocks.retrieve).toHaveBeenCalledWith(
				expect.objectContaining({
					organizationId: "example-org",
					projectId: project.id,
					scopeHydratedContext: true,
				}),
			);
		}
		expect(mocks.enterAiInteractiveContext).toHaveBeenCalledWith({
			userId: "example-user",
			impersonated: false,
		});
		expect(mocks.getModel).toHaveBeenCalledWith(
			{ taskType: "CHAT" },
			{
				userId: "example-user",
				organizationId: "example-org",
			},
		);
		expect(mocks.findDocuments).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					organizationId: "example-org",
					projectId: "project-a",
					isActive: true,
				}),
			}),
		);
	});

	it("discards retrieved content when project membership ends before model dispatch", async () => {
		mocks.findProjects
			.mockResolvedValueOnce(projectRows)
			.mockResolvedValue([projectRows[0]]);
		const response = await post();
		expect(response.status).toBe(403);
		expect(mocks.retrieve).toHaveBeenCalledTimes(2);
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("discards model output when membership ends during generation", async () => {
		mocks.generate.mockImplementation(async () => {
			mocks.findProjects.mockResolvedValue([projectRows[0]]);
			return { text: "WITHHELD_OUTPUT" };
		});
		const response = await post();
		expect(response.status).toBe(403);
		expect(await response.text()).not.toContain("WITHHELD_OUTPUT");
	});

	it("retrieves only the current roster on the next request", async () => {
		const rows = [
			...projectRows,
			{ ...projectRows[0], id: "project-c", name: "Example Gamma" },
		];
		mocks.findProjects.mockImplementation(
			async ({ where }: { where: { id: { in: string[] } } }) =>
				rows.filter(({ id }) => where.id.in.includes(id)),
		);
		const first = await post({
			...requestBody,
			projectIds: rows.map(({ id }) => id),
		});
		expect(first.status).toBe(200);
		expect(mocks.generate.mock.calls[0]?.[0]?.prompt).toContain(
			"Evidence from project-c",
		);

		mocks.retrieve.mockClear();
		const next = await post();
		expect(next.status).toBe(200);
		expect(
			mocks.retrieve.mock.calls.map(([input]) => input.projectId),
		).toEqual(requestBody.projectIds);
		expect(mocks.generate.mock.calls[1]?.[0]?.prompt).not.toContain(
			"Evidence from project-c",
		);
	});

	it("reports a failed project source while retaining the other project's evidence", async () => {
		mocks.retrieve.mockImplementation(
			async ({ projectId }: { projectId: string }) => {
				if (projectId === "project-b") {
					throw new Error("PRIVATE_UPSTREAM_ERROR");
				}
				return [{ id: "context-a", content: "Alpha evidence" }];
			},
		);
		const response = await post();
		const body = await response.json();
		expect(body.sources).toEqual([
			{
				projectId: "project-a",
				projectName: "Example Alpha",
				status: "available",
			},
			{
				projectId: "project-b",
				projectName: "Example Beta",
				status: "unavailable",
			},
		]);
		expect(JSON.stringify(mocks.generate.mock.calls)).not.toContain(
			"PRIVATE_UPSTREAM_ERROR",
		);
	});

	it("marks a project with no retrieved content as empty", async () => {
		mocks.retrieve.mockResolvedValue([]);
		const response = await post();
		const body = await response.json();
		expect(body.sources).toEqual(
			projects.map((project) => ({
				projectId: project.id,
				projectName: project.name,
				status: "empty",
			})),
		);
	});

	it("retains authorized documents when RAG and Workspace retrieval fail", async () => {
		mocks.retrieve.mockRejectedValue(new Error("Unavailable RAG"));
		mocks.listLinks.mockRejectedValue(new Error("Unavailable Workspace"));
		mocks.findDocuments.mockResolvedValue([
			{
				id: "document-a",
				title: "Example document",
				content: "Authorized document evidence",
			},
		]);
		const response = await post();
		expect(response.status).toBe(200);
		expect(mocks.generate.mock.calls[0]?.[0]?.prompt).toContain(
			"Authorized document evidence",
		);
		const body = await response.json();
		expect(body.sources).toEqual(
			projects.map((project) => ({
				projectId: project.id,
				projectName: project.name,
				status: "unavailable",
			})),
		);
	});

	it("rechecks linked Workspace read access before releasing a generated response", async () => {
		const revision = "a".repeat(64);
		mocks.listLinks.mockResolvedValue({
			links: [
				{
					id: "link-a",
					availability: "CURRENT",
					sourceRevision: revision,
				},
			],
		});
		mocks.readLink.mockResolvedValue({
			text: "Workspace evidence",
			filename: "example.txt",
			revision,
		});
		mocks.generate.mockImplementation(async () => {
			mocks.readLink.mockRejectedValue(new Error("Permission removed"));
			return { text: "WITHHELD_WORKSPACE_OUTPUT" };
		});
		const response = await post();
		expect(response.status).toBe(403);
		expect(await response.text()).not.toContain(
			"WITHHELD_WORKSPACE_OUTPUT",
		);
		expect(mocks.readLink).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "example-org" }),
			{
				linkId: "link-a",
				expectedRevision: revision,
				offset: 0,
				limit: 1,
			},
		);
	});
});
