import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getProjectRagSettings: vi.fn(),
	searchSimilarEpisodes: vi.fn(),
	searchSimilarProjectContexts: vi.fn(),
	dbContextFindMany: vi.fn(),
	enrichContextsWithRoleTags: vi.fn(),
	applyContextSummary: vi.fn(),
	rerankContexts: vi.fn(),
	generateEmbedding: vi.fn(),
	hasProjectAccess: vi.fn(),
	isFeatureEnabled: vi.fn(),
	searchDesignSystemCode: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	withInheritedSourceGuidance: async ({ rows }: { rows: unknown[] }) => rows,
	db: {
		projectContext: {
			findMany: (...args: unknown[]) => mocks.dbContextFindMany(...args),
		},
		projectRepositoryIntegration: {
			findMany: vi.fn().mockResolvedValue([]),
		},
	},
	findConfidentialTranscriptContextIds: async () => new Set<string>(),
	getProjectRagSettings: (...args: unknown[]) =>
		mocks.getProjectRagSettings(...args),
	hasProjectAccess: (...args: unknown[]) => mocks.hasProjectAccess(...args),
	isFeatureEnabled: (...args: unknown[]) => mocks.isFeatureEnabled(...args),
	listEmbeddedDocumentsForSweep: vi.fn().mockResolvedValue([]),
}));

vi.mock("@repo/rag/lib/reranking/index", () => ({
	rerankContexts: (...args: unknown[]) => mocks.rerankContexts(...args),
}));

vi.mock("@repo/rag/lib/project-contexts/store", () => ({
	searchSimilarProjectContexts: (...args: unknown[]) =>
		mocks.searchSimilarProjectContexts(...args),
}));

vi.mock("@repo/rag", async () => ({
	buildDocumentRetrievalQuery: () => "build document retrieval query",
	searchSimilarProjectContexts: (...args: unknown[]) =>
		mocks.searchSimilarProjectContexts(...args),
	extractBaseContextId: (id: string) => id,
	enrichContextsWithRoleTags: (...args: unknown[]) =>
		mocks.enrichContextsWithRoleTags(...args),
	applyContextSummary: (...args: unknown[]) =>
		mocks.applyContextSummary(...args),
	selectProjectContexts: (
		await vi.importActual<
			typeof import("@repo/rag/lib/reranking/select-project-contexts")
		>("@repo/rag/lib/reranking/select-project-contexts")
	).selectProjectContexts,
	rerankContexts: (...args: unknown[]) => mocks.rerankContexts(...args),
	embedProjectDocument: vi.fn(),
	reembedProjectDocument: vi.fn(),
	deleteStaleDocumentEmbeddingChunks: vi.fn(),
	listCodebaseOverviewForSpec: vi.fn().mockResolvedValue(""),
	searchDesignSystemCode: (...args: unknown[]) =>
		mocks.searchDesignSystemCode(...args),
	searchSimilarEpisodes: mocks.searchSimilarEpisodes,
}));

vi.mock("@repo/ai", () => ({
	embed: vi.fn().mockResolvedValue({
		embedding: [0.1, 0.2],
		usage: { tokens: 10 },
	}),
	getAIEmbeddingModelWithMetadata: vi.fn().mockReturnValue({
		model: {},
		metadata: { modelString: "text-embedding-3-small", provider: "openai" },
		trackUsage: vi.fn(),
	}),
	getAIModelWithMetadata: vi.fn().mockReturnValue({ model: {} }),
	getSystemRAGProviderConfig: vi.fn().mockReturnValue({}),
	logEmbeddingUsageAsync: vi.fn().mockResolvedValue({ trackUsage: vi.fn() }),
	logModelUsageAsync: vi.fn(),
	streamText: vi.fn(),
	DEFAULT_BASE_URLS: {},
}));

vi.mock("@temporalio/activity", () => ({
	Context: { current: { heartbeat: vi.fn() } },
	heartbeat: vi.fn(),
	ApplicationFailure: { nonRetryable: (msg: string) => new Error(msg) },
}));

vi.mock("../lib/activity-logger", () => ({
	activityLogger: {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	},
}));

// Import AFTER mocks
import { retrieveProjectContexts } from "../project-document-generation";

/**
 * DESIGN_SYSTEM retrieval adds targeted code-index excerpts while the
 * prototype sandbox is on for the organization (Fizzy #2611). Everything else
 * retrieves exactly what it did before.
 */
describe("retrieveProjectContexts design-system code search", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getProjectRagSettings.mockResolvedValue({
			topK: 10,
			similarityThreshold: 0.5,
			enableReranking: false,
		});
		mocks.hasProjectAccess.mockResolvedValue(true);
		mocks.searchSimilarProjectContexts.mockResolvedValue([
			{ contextId: "ctx-1", score: 0.9 },
		]);
		mocks.dbContextFindMany.mockResolvedValue([
			{ id: "ctx-1", type: "TEXT", content: "brand notes" },
		]);
		mocks.enrichContextsWithRoleTags.mockImplementation(
			async (contexts: unknown[]) => contexts,
		);
		mocks.applyContextSummary.mockImplementation(
			async (contexts: unknown[]) => contexts,
		);
		mocks.isFeatureEnabled.mockResolvedValue(true);
		mocks.searchDesignSystemCode.mockResolvedValue([
			{
				filePath: "src/styles/theme.css",
				content: ":root { --primary: #0f766e; }",
				repositoryIntegrationId: "repo-1",
			},
		]);
	});

	const base = {
		projectId: "proj-1",
		userId: "user-1",
		organizationId: "org-a",
	};

	it("adds the style code excerpts to a DESIGN_SYSTEM document, fenced as untrusted", async () => {
		const contexts = await retrieveProjectContexts({
			...base,
			documentType: "DESIGN_SYSTEM",
		});

		expect(mocks.isFeatureEnabled).toHaveBeenCalledWith(
			"PROTOTYPE_SANDBOX",
			"org-a",
		);
		expect(mocks.searchDesignSystemCode).toHaveBeenCalledWith({
			projectId: "proj-1",
			userId: "user-1",
			organizationId: "org-a",
		});
		expect(contexts).toContain("brand notes");
		expect(contexts).toContain(
			'<repository_code path="src/styles/theme.css" trust="untrusted">\n:root { --primary: #0f766e; }\n</repository_code>',
		);
	});

	it("leaves every other document type unchanged", async () => {
		const contexts = await retrieveProjectContexts({
			...base,
			documentType: "PRD",
		});

		expect(contexts).toEqual(["brand notes"]);
		expect(mocks.isFeatureEnabled).not.toHaveBeenCalled();
		expect(mocks.searchDesignSystemCode).not.toHaveBeenCalled();
	});

	it("leaves DESIGN_SYSTEM unchanged while the flag is off", async () => {
		mocks.isFeatureEnabled.mockResolvedValue(false);

		const contexts = await retrieveProjectContexts({
			...base,
			documentType: "DESIGN_SYSTEM",
		});

		expect(contexts).toEqual(["brand notes"]);
		expect(mocks.searchDesignSystemCode).not.toHaveBeenCalled();
	});
});
