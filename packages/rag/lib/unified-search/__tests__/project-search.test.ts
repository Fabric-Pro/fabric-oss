import { beforeEach, describe, expect, it, vi } from "vitest";
import { projectSearch } from "../project-search";

const mocks = vi.hoisted(() => ({
	retrieveProjectContexts: vi.fn(),
	access: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {},
	getProjectAccessContext: mocks.access,
	filterSearchWorkspaceIds: async ({
		workspaceIds,
	}: {
		workspaceIds: string[];
	}) => ({ allowed: workspaceIds, dropped: [] }),
	getConnectorBackedDocumentsForWorkspaces: vi.fn(),
}));
vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../embedding", () => ({
	get generateQueryEmbedding() {
		return (this as { generateEmbedding: unknown }).generateEmbedding;
	},
	generateEmbedding: vi.fn(),
	generateSparseVector: vi.fn(),
}));
vi.mock("../../workspace-documents", () => ({
	searchMultipleWorkspaces: vi.fn(),
}));
vi.mock("../../project-contexts", () => ({
	contextMetaHeader: () => "",
	retrieveProjectContexts: mocks.retrieveProjectContexts,
}));

beforeEach(() => {
	vi.clearAllMocks();
	mocks.access.mockResolvedValue({ organizationId: "example-org" });
});

describe("projectSearch project-context results", () => {
	it("names a synced file by its full repository path", async () => {
		mocks.retrieveProjectContexts.mockResolvedValue([
			{
				id: "c-1",
				type: "TEXT",
				content: "The QA marker for this file is KESTREL-5530.",
				score: 0.9,
				sourceTitle: "architecture.md",
				sourcePath: "docs/architecture.md",
			},
		]);

		const res = await projectSearch({
			organizationId: "example-org",
			projectId: "p-1",
			query: "KESTREL",
			userId: "u-1",
			sources: ["project-context"],
		});

		expect(res.results[0].source.name).toBe("docs/architecture.md");
	});
});

describe("workspace and connector usage siblings", () => {
	it.each(["conversation-example", undefined])(
		"attributes both embedding branches only from the explicit conversation (%s)",
		async (conversationId) => {
			const { getConnectorBackedDocumentsForWorkspaces } = await import(
				"@repo/database"
			);
			const { generateEmbedding } = await import("../../embedding");
			const { searchMultipleWorkspaces } = await import(
				"../../workspace-documents"
			);
			vi.mocked(
				getConnectorBackedDocumentsForWorkspaces,
			).mockResolvedValue([
				{
					documentId: "doc-example",
					workspaceId: "workspace-example",
					title: "document",
					externalPath: null,
					lastSyncedAt: null,
					connection: {
						id: "connection-example",
						name: "Example",
						provider: "NOTION",
						externalWorkspaceName: null,
					},
				},
			] as never);
			vi.mocked(generateEmbedding).mockResolvedValue({
				embedding: [0.1],
				model: "model-example",
				tokens: 1,
			});
			vi.mocked(searchMultipleWorkspaces).mockResolvedValue([]);
			await projectSearch({
				organizationId: "example-org",
				projectId: "project-example",
				userId: "user-example",
				query: "query",
				workspaceIds: ["workspace-example"],
				sources: ["workspace", "connector"],
				conversationId,
			});
			expect(generateEmbedding).toHaveBeenCalledTimes(1);
			for (const call of vi.mocked(generateEmbedding).mock.calls) {
				expect(call[1]?.conversationId).toBe(conversationId);
			}
		},
	);
});

it("requests matched text and preserves passage scores through cross-source ranking", async () => {
	const matchedPassages = [
		{ content: "Relevant match", score: 0.7 },
		{ content: "Second match", score: 0.5 },
	];
	mocks.retrieveProjectContexts.mockResolvedValue([
		{
			id: "example-context",
			type: "TEXT",
			content: "Whole body",
			score: 0.8,
			matchedPassages,
		},
	]);
	const res = await projectSearch({
		organizationId: "example-org",
		projectId: "example-project",
		query: "match",
		userId: "example-user",
		sources: ["project-context", "web"],
		webSearchFn: async () => [
			{
				id: "example-web",
				content: "Snippet",
				source: { type: "web", name: "Web", badge: "Web" },
				relevance: 1,
			},
		],
		sourceWeights: { web: 1, "project-context": 0.5 },
		totalLimit: 2,
	});
	expect(mocks.retrieveProjectContexts).toHaveBeenCalledWith(
		expect.objectContaining({ includeMatchedPassages: true }),
	);
	expect(res.results.map((r) => r.id)).toEqual([
		"example-web",
		"example-context",
	]);
	expect(res.results[1].matchedPassages).toBe(matchedPassages);
});

it("carries summary identity so the formatter can reserve its reference legend", async () => {
	mocks.retrieveProjectContexts.mockResolvedValue([
		{
			id: "example-summary",
			type: "PROJECT_SUMMARY",
			content:
				"Summary [S1]\n---\nSOURCE REFERENCES\n[S1] = example-source",
			score: 1,
		},
	]);
	const res = await projectSearch({
		organizationId: "example-org",
		projectId: "example-project",
		userId: "example-user",
		query: "summary",
		sources: ["project-context"],
	});
	expect(res.results[0].metadata?.isSummary).toBe(true);
	expect(res.results[0].content).toContain("SOURCE REFERENCES");
});

it("preserves successful live sources and reports partial coverage without disclosing provider failures", async () => {
	mocks.retrieveProjectContexts.mockRejectedValueOnce(new Error("sensitive"));
	const res = await projectSearch({
		projectId: "project",
		userId: "member",
		organizationId: "example-org",
		query: "launch",
		sources: ["project-context", "connector"],
		federatedSearchFn: async () => [
			{
				id: "item",
				content: "Example",
				source: { type: "connector", name: "Launch", badge: "Live" },
				relevance: 0.8,
			},
		],
	});
	expect(res.sourcesSearched).toEqual(["project-context", "connector"]);
	expect(res.sourceCounts.connector).toBe(1);
	const { formatUnifiedResultsForPrompt } = await import("../format");
	const prompt = formatUnifiedResultsForPrompt(res);
	expect(prompt).toContain("Results are partial");
	expect(prompt).toContain("Launch");
	expect(prompt).not.toContain("sensitive");
});

it("checks project access before fan-out and after retrieval", async () => {
	const options = {
		projectId: "example-project",
		query: "test",
		userId: "example-user",
		organizationId: "example-org",
		sources: ["project-context" as const],
	};
	mocks.access.mockResolvedValueOnce({ organizationId: "another-org" });
	await expect(projectSearch(options)).rejects.toThrow("unavailable");
	expect(mocks.retrieveProjectContexts).not.toHaveBeenCalled();
	mocks.access
		.mockResolvedValueOnce({ organizationId: "example-org" })
		.mockResolvedValueOnce(null);
	mocks.retrieveProjectContexts.mockResolvedValueOnce([]);
	await expect(projectSearch(options)).rejects.toThrow("unavailable");
	expect(mocks.retrieveProjectContexts).toHaveBeenCalledOnce();
});
it("retains only authorized current passages and their sync information during chat", async () => {
	const rows = [
		{ id: "saved", type: "TEXT", score: 0.9, content: "current notes" },
		{ id: "removed", type: "TEXT", score: 0.8, content: "withdrawn notes" },
	];
	mocks.retrieveProjectContexts.mockResolvedValueOnce(rows);
	const result = await projectSearch({
		projectId: "example-project",
		organizationId: "example-org",
		query: "notes",
		userId: "example-user",
		sources: ["project-context"],
		checkChatSources: async (contexts) => ({
			results: contexts.slice(0, 1),
			notes: new Map([["saved", "Refresh overdue"]]),
		}),
	});
	expect(mocks.retrieveProjectContexts).toHaveBeenCalledWith(
		expect.objectContaining({
			chatSources: true,
			scopeHydratedContext: true,
		}),
	);
	expect(result.results.map((r) => r.id)).toEqual(["saved"]);
	expect(result.results[0].contentHeader).toContain("Refresh overdue");
});
