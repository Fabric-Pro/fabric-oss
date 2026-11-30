import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/database")>();
	return {
		...actual,
		withInheritedSourceGuidance: async ({ rows }: { rows: unknown[] }) =>
			rows,
		db: {
			...actual.db,
			project: {
				findUnique: vi
					.fn()
					.mockResolvedValue({ organizationId: "org-1" }),
			},
			projectRepositoryIntegration: {
				findMany: vi.fn().mockResolvedValue([]),
			},
			projectRagSettings: {
				findUnique: vi.fn(),
			},
		},
		findConfidentialTranscriptContextIds: async () => new Set<string>(),
		getProjectRagSettings: vi.fn(),
		getProjectUnhealthyRepos: vi.fn(),
		getRetrievableContextById: vi.fn(),
	};
});

vi.mock("@repo/ai", () => ({
	getEmbeddingRAGProviderConfig: vi.fn().mockResolvedValue({
		provider: "openai",
		model: "text-embedding-3-small",
		apiKey: "test-key",
	}),
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../embedding", () => ({
	get generateQueryEmbedding() {
		return (this as { generateEmbedding: unknown }).generateEmbedding;
	},
	generateEmbedding: vi.fn(),
	generateEmbeddings: vi.fn(),
}));

vi.mock("../../embedding/sparse", () => ({
	generateSparseVector: vi.fn(() => ({ indices: [1], values: [1] })),
}));

vi.mock("../store", () => ({ searchSimilarProjectContexts: vi.fn() }));

vi.mock("../summary-injection", () => ({
	applyContextSummary: (list: unknown) => list,
}));

const { resolveEffectiveProjectPermissions, searchProjectCodeIndex } =
	vi.hoisted(() => ({
		resolveEffectiveProjectPermissions: vi.fn(),
		searchProjectCodeIndex: vi.fn(),
	}));
vi.mock("../../context-quality/project-access", () => ({
	resolveEffectiveProjectPermissions,
}));
vi.mock("../code-search", () => ({
	searchProjectCodeIndex,
}));

import {
	db,
	getProjectRagSettings,
	getProjectUnhealthyRepos,
	getRetrievableContextById,
	Permissions,
} from "@repo/database";
import { generateEmbedding, generateEmbeddings } from "../../embedding";
import { formatContextsForPrompt, retrieveProjectContexts } from "../retrieval";
import {
	listCodebaseOverviewForSpec,
	listUnreadableCodebasesForSpec,
	retrieveRelevantContextsForSpec,
} from "../retrieve-for-spec";
import { searchSimilarProjectContexts } from "../store";

describe("retrieveProjectContexts end-to-end roleTag resolution", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		vi.mocked(getProjectRagSettings).mockResolvedValue({
			topK: 5,
			similarityThreshold: 0.5,
			enableReranking: false,
		} as any);
		vi.mocked(generateEmbedding).mockResolvedValue({
			embedding: [0.1, 0.2, 0.3],
			usage: { promptTokens: 1, totalTokens: 1 },
		} as any);
		vi.mocked(generateEmbeddings).mockResolvedValue({
			embeddings: [[0.1, 0.2, 0.3]],
			usage: { promptTokens: 1, totalTokens: 1 },
		} as any);
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue(
			[],
		);
		vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
			permissions: [Permissions.REPOSITORY_READ],
		} as any);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([]);
		vi.mocked(db.projectRagSettings.findUnique).mockResolvedValue({
			codeSearchMode: "RAG",
		} as any);
	});

	it("resolves roleTag for code contexts by repo ('owner/name') and formats prompt context headers", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ contextId: "ctx-legacy-1", score: 0.92 },
			{ contextId: "ctx-new-1", score: 0.88 },
		] as any);

		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-legacy",
				repositoryOwner: "example-org",
				repositoryName: "legacy-app",
				roleTag: "Legacy",
			},
			{
				id: "integ-new",
				repositoryOwner: "example-org",
				repositoryName: "new-app",
				roleTag: "New",
			},
		] as any);

		vi.mocked(getRetrievableContextById)
			.mockResolvedValueOnce({
				id: "ctx-legacy-1",
				type: "TEXT",
				content: "function oldBilling() {}",
				originalFilename: "example-org/legacy-app/billing.ts",
				metadata: {
					provider: "CODE_ANALYSIS",
					repo: "example-org/legacy-app",
				},
			} as any)
			.mockResolvedValueOnce({
				id: "ctx-new-1",
				type: "TEXT",
				content: "function newBilling() {}",
				originalFilename: "example-org/new-app/billing.ts",
				metadata: {
					provider: "CODE_ANALYSIS",
					repo: "example-org/new-app",
				},
			} as any);

		const contexts = await retrieveProjectContexts({
			projectId: "proj-123",
			userId: "user-123",
			query: "billing calculation",
		});

		expect(db.projectRepositoryIntegration.findMany).toHaveBeenCalledWith({
			where: { projectId: "proj-123" },
			select: {
				id: true,
				repositoryOwner: true,
				repositoryName: true,
				roleTag: true,
			},
		});

		expect(contexts).toHaveLength(2);
		expect(contexts[0].metadata?.roleTag).toBe("Legacy");
		expect(contexts[1].metadata?.roleTag).toBe("New");

		const promptString = formatContextsForPrompt(contexts);
		expect(promptString).toContain(
			"--- Legacy: example-org/legacy-app/billing.ts (CODE_ANALYSIS, relevance: 92.0%) ---",
		);
		expect(promptString).toContain(
			"--- New: example-org/new-app/billing.ts (CODE_ANALYSIS, relevance: 88.0%) ---",
		);
	});

	it("ensures live DB roleTag lookup takes precedence over stale metadata snapshots when retagged", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ contextId: "ctx-retagged", score: 0.95 },
		] as any);

		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-1",
				repositoryOwner: "example-org",
				repositoryName: "app-v1",
				roleTag: "UpdatedLegacyTag",
			},
		] as any);

		vi.mocked(getRetrievableContextById).mockResolvedValueOnce({
			id: "ctx-retagged",
			type: "TEXT",
			content: "function billing() {}",
			originalFilename: "example-org/app-v1/billing.ts",
			metadata: {
				provider: "CODE_ANALYSIS",
				repo: "example-org/app-v1",
				repositoryIntegrationId: "integ-1",
				roleTag: "StaleSnapshotTag", // Legacy static snapshot present on old row
			},
		} as any);

		const contexts = await retrieveProjectContexts({
			projectId: "proj-123",
			userId: "user-123",
			query: "billing",
		});

		expect(contexts[0].metadata?.roleTag).toBe("UpdatedLegacyTag");
		const promptString = formatContextsForPrompt(contexts);
		expect(promptString).toContain(
			"--- UpdatedLegacyTag: example-org/app-v1/billing.ts (CODE_ANALYSIS, relevance: 95.0%) ---",
		);
	});

	it("bypasses projectRepositoryIntegration database query when no code contexts are present", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ contextId: "ctx-doc-1", score: 0.9 },
		] as any);

		vi.mocked(getRetrievableContextById).mockResolvedValueOnce({
			id: "ctx-doc-1",
			type: "TEXT",
			content: "Product requirements document...",
			originalFilename: "prd.pdf",
			metadata: { provider: "DOCUMENT" },
		} as any);

		const contexts = await retrieveProjectContexts({
			projectId: "proj-123",
			userId: "user-123",
			query: "product requirements",
		});

		expect(db.projectRepositoryIntegration.findMany).not.toHaveBeenCalled();
		expect(contexts[0].metadata?.roleTag).toBeUndefined();
	});

	it("prefers repositoryIntegrationId primary join key over repoKey fallback", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ contextId: "ctx-code-1", score: 0.96 },
		] as any);

		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-primary",
				repositoryOwner: "example-org",
				repositoryName: "app-primary",
				roleTag: "PrimaryTagByIntegrationId",
			},
			{
				id: "integ-secondary",
				repositoryOwner: "example-org",
				repositoryName: "app-fallback",
				roleTag: "FallbackTagByRepoKey",
			},
		] as any);

		vi.mocked(getRetrievableContextById).mockResolvedValueOnce({
			id: "ctx-code-1",
			type: "CODE_FILE",
			content: "export const config = {};",
			originalFilename: "example-org/app-primary/config.ts",
			metadata: {
				repositoryIntegrationId: "integ-primary",
				repo: "example-org/app-fallback", // Points to a different repoKey to test precedence
			},
		} as any);

		const contexts = await retrieveProjectContexts({
			projectId: "proj-123",
			userId: "user-123",
			query: "configuration",
		});

		expect(contexts[0].metadata?.roleTag).toBe("PrimaryTagByIntegrationId");
	});

	it("enriches code contexts retrieved for spec documents with roleTag", async () => {
		vi.mocked(generateEmbeddings).mockResolvedValue({
			embeddings: [[0.1, 0.2, 0.3]],
			usage: { promptTokens: 1, totalTokens: 1 },
		} as any);

		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ contextId: "ctx-spec-legacy-1", score: 0.94 },
		] as any);

		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-legacy-spec",
				repositoryOwner: "example-org",
				repositoryName: "payments-service",
				roleTag: "Legacy",
			},
		] as any);

		vi.mocked(getRetrievableContextById).mockResolvedValueOnce({
			id: "ctx-spec-legacy-1",
			type: "CODE_FILE",
			content: "public class PaymentsController {}",
			originalFilename:
				"example-org/payments-service/PaymentsController.cs",
			createdAt: new Date(),
			metadata: {
				provider: "CODE_ANALYSIS",
				repo: "example-org/payments-service",
				repositoryIntegrationId: "integ-legacy-spec",
			},
		} as any);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification\n\n## Payments Processing",
			baselineDate: new Date(0),
			topK: 5,
		});

		expect(contexts).toHaveLength(1);
		expect(contexts[0].metadata?.roleTag).toBe("Legacy");
		const formatted = formatContextsForPrompt(contexts);
		expect(formatted).toContain(
			"--- Legacy: example-org/payments-service/PaymentsController.cs",
		);
	});

	it("retrieves indexed code via searchProjectCodeIndex and resolves role tags (Update Full Spec)", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-new-spec",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "orders-service",
				roleTag: "New",
				includedInCodeSearch: true,
			},
		] as any);

		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([
			{
				filePath: "src/orders/OrdersService.ts",
				content: "export class OrdersService {}",
				score: 0.95,
				language: "typescript",
				symbolName: "OrdersService",
				symbolType: "class",
				repositoryIntegrationId: "integ-new-spec",
				contextType: "CODE_FILE",
			},
		]);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification\n\n## Order Processing",
			baselineDate: new Date(0),
			topK: 5,
			includeRepositoryCode: true,
		});

		expect(contexts).toHaveLength(1);
		expect(contexts[0].id).toBe(
			"code:proj-123:integ-new-spec:src/orders/OrdersService.ts:0",
		);
		expect(contexts[0].content).toBe("export class OrdersService {}");
		expect(contexts[0].filename).toBe("src/orders/OrdersService.ts");
		expect(contexts[0].metadata?.roleTag).toBe("New");
		expect(searchProjectCodeIndex).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: "proj-123",
				userId: "user-123",
				repositoryIntegrationIds: ["integ-new-spec"],
			}),
		);
		const formatted = formatContextsForPrompt(contexts);
		expect(formatted).toContain("--- New: src/orders/OrdersService.ts");
	});

	it("retrieves CODE_FILE_SUMMARY hits via searchProjectCodeIndex with Code Summary sourceType", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-new-spec",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "orders-service",
				roleTag: "New",
				includedInCodeSearch: true,
			},
		] as any);

		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([
			{
				filePath: "src/orders/summary.ts",
				content:
					"Orders service handles order creation and checkout flows.",
				score: 0.92,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-new-spec",
				contextType: "CODE_FILE_SUMMARY",
			},
		]);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification\n\n## Order Processing",
			baselineDate: new Date(0),
			topK: 5,
			includeRepositoryCode: true,
		});

		expect(contexts).toHaveLength(1);
		expect(contexts[0].content).toBe(
			"Orders service handles order creation and checkout flows.",
		);
		expect(contexts[0].metadata?.repositoryIntegrationId).toBe(
			"integ-new-spec",
		);
		expect(contexts[0].metadata?.roleTag).toBe("New");
		expect(contexts[0].sourceType).toBe("Code Summary");
		const formatted = formatContextsForPrompt(contexts);
		expect(formatted).toContain("--- New: src/orders/summary.ts");
	});

	it("enforces code quota cap and fair per-repo quota in multi-repo projects", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-legacy",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "legacy-service",
				roleTag: "Legacy",
				includedInCodeSearch: true,
			},
			{
				id: "integ-new-spec",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "orders-service",
				roleTag: "New",
				includedInCodeSearch: true,
			},
		] as any);

		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([
			{
				filePath: "src/legacy/1.ts",
				content: "legacy code 1",
				score: 0.99,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-legacy",
				contextType: "CODE_FILE",
			},
			{
				filePath: "src/legacy/2.ts",
				content: "legacy code 2",
				score: 0.98,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-legacy",
				contextType: "CODE_FILE",
			},
			{
				filePath: "src/orders/1.ts",
				content: "new code 1",
				score: 0.97,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-new-spec",
				contextType: "CODE_FILE",
			},
			{
				filePath: "src/orders/2.ts",
				content: "new code 2",
				score: 0.96,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-new-spec",
				contextType: "CODE_FILE",
			},
		]);

		// topK = 4, 2 repos -> maxCodeChunks = Math.floor(4 / 2) = 2, maxPerRepo = 1
		// Legacy cannot monopolize both slots; New gets 1 slot too!
		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
			includeRepositoryCode: true,
		});

		expect(contexts).toHaveLength(2);
		expect(contexts.map((c) => c.filename)).toEqual([
			"src/legacy/1.ts",
			"src/orders/1.ts",
		]);
	});

	it("enforces code quota cap (50% of topK) for single-repo projects so non-code contexts are not crowded out", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-single",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "orders-service",
				roleTag: "New",
				includedInCodeSearch: true,
			},
		] as any);

		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([
			{
				filePath: "src/orders/1.ts",
				content: "code 1",
				score: 0.99,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-single",
				contextType: "CODE_FILE",
			},
			{
				filePath: "src/orders/2.ts",
				content: "code 2",
				score: 0.98,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-single",
				contextType: "CODE_FILE",
			},
			{
				filePath: "src/orders/3.ts",
				content: "code 3",
				score: 0.97,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-single",
				contextType: "CODE_FILE",
			},
			{
				filePath: "src/orders/4.ts",
				content: "code 4",
				score: 0.96,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-single",
				contextType: "CODE_FILE",
			},
		]);

		// topK = 4 -> 50% cap = 2; only top 2 code chunks are allowed
		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
			includeRepositoryCode: true,
		});

		expect(contexts).toHaveLength(2);
		expect(contexts.map((c) => c.filename)).toEqual([
			"src/orders/1.ts",
			"src/orders/2.ts",
		]);
	});

	it("does not query indexed code for a caller without REPOSITORY_READ (Viewer or Commenter)", async () => {
		vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
			permissions: [],
		} as any);
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([
			{
				filePath: "src/orders/OrdersService.ts",
				content: "export class OrdersService {}",
				score: 0.95,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-new-spec",
				contextType: "CODE_FILE",
			},
		]);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
			includeRepositoryCode: true,
		});

		expect(contexts).toEqual([]);
		expect(resolveEffectiveProjectPermissions).toHaveBeenCalledWith(
			"proj-123",
			"user-123",
		);
		expect(searchProjectCodeIndex).not.toHaveBeenCalled();
	});

	it("excludes repositories with includedInCodeSearch=false from spec code search", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-included",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "orders-service",
				roleTag: "New",
				includedInCodeSearch: true,
			},
			{
				id: "integ-excluded",
				status: "ACTIVE",
				repositoryOwner: "example-org",
				repositoryName: "secret-repo",
				roleTag: "Internal",
				includedInCodeSearch: false,
			},
		] as any);
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([]);

		await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
			includeRepositoryCode: true,
		});

		expect(searchProjectCodeIndex).toHaveBeenCalledWith(
			expect.objectContaining({
				repositoryIntegrationIds: ["integ-included"],
			}),
		);
	});

	it("skips searchProjectCodeIndex entirely when all connected repositories have includedInCodeSearch=false", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-excluded",
				repositoryOwner: "example-org",
				repositoryName: "secret-repo",
				roleTag: "Internal",
				includedInCodeSearch: false,
			},
		] as any);
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
			includeRepositoryCode: true,
		});

		expect(contexts).toEqual([]);
		expect(searchProjectCodeIndex).not.toHaveBeenCalled();
	});

	it("degrades gracefully when role-tag lookup throws during spec retrieval", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany)
			.mockResolvedValueOnce([
				{
					id: "integ-new-spec",
					status: "ACTIVE",
					includedInCodeSearch: true,
				},
			] as any)
			.mockRejectedValueOnce(new Error("transient DB error"));
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);
		vi.mocked(searchProjectCodeIndex).mockResolvedValue([
			{
				filePath: "src/orders/OrdersService.ts",
				content: "export class OrdersService {}",
				score: 0.95,
				language: "typescript",
				symbolName: null,
				symbolType: null,
				repositoryIntegrationId: "integ-new-spec",
				contextType: "CODE_FILE",
			},
		]);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
			includeRepositoryCode: true,
		});

		expect(contexts).toHaveLength(1);
		expect(contexts[0].filename).toBe("src/orders/OrdersService.ts");
	});

	it("does not query searchProjectCodeIndex when includeRepositoryCode is omitted", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);

		const contexts = await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification",
			baselineDate: new Date(0),
			topK: 4,
		});

		expect(contexts).toEqual([]);
		expect(searchProjectCodeIndex).not.toHaveBeenCalled();
		expect(resolveEffectiveProjectPermissions).not.toHaveBeenCalled();
	});

	it("does not search indexed code when the project's code search mode is not RAG", async () => {
		vi.mocked(db.projectRagSettings.findUnique).mockResolvedValue({
			codeSearchMode: "CODE_SEARCH",
		} as any);
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);

		await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification\n\n## Order Processing",
			baselineDate: new Date(0),
			topK: 5,
			includeRepositoryCode: true,
		});

		expect(searchProjectCodeIndex).not.toHaveBeenCalled();
	});

	it("does not fall back to the whole index when the only connected repository is not ACTIVE", async () => {
		vi.mocked(db.projectRepositoryIntegration.findMany).mockResolvedValue([
			{
				id: "integ-1",
				status: "TOKEN_EXPIRED",
				includedInCodeSearch: true,
			},
		] as any);
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);

		await retrieveRelevantContextsForSpec({
			projectId: "proj-123",
			userId: "user-123",
			specMarkdown: "# Feature Specification\n\n## Order Processing",
			baselineDate: new Date(0),
			topK: 5,
			includeRepositoryCode: true,
		});

		expect(searchProjectCodeIndex).not.toHaveBeenCalled();
	});

	describe("listUnreadableCodebasesForSpec", () => {
		it("returns [] for a Viewer without REPOSITORY_READ", async () => {
			vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
				permissions: [],
			} as any);
			vi.mocked(getProjectUnhealthyRepos).mockResolvedValue([
				{
					repositoryOwner: "example-org",
					repositoryName: "legacy-app",
					roleTag: "Legacy",
					status: "TOKEN_EXPIRED",
				},
			]);

			const result = await listUnreadableCodebasesForSpec(
				"proj-123",
				"user-123",
			);

			expect(result).toEqual([]);
			expect(getProjectUnhealthyRepos).not.toHaveBeenCalled();
		});

		it("returns [] when the project's code search mode is not RAG", async () => {
			vi.mocked(db.projectRagSettings.findUnique).mockResolvedValue({
				codeSearchMode: "CODE_SEARCH",
			} as any);
			vi.mocked(getProjectUnhealthyRepos).mockResolvedValue([
				{
					repositoryOwner: "example-org",
					repositoryName: "legacy-app",
					roleTag: "Legacy",
					status: "TOKEN_EXPIRED",
				},
			]);

			const result = await listUnreadableCodebasesForSpec(
				"proj-123",
				"user-123",
			);

			expect(result).toEqual([]);
			expect(getProjectUnhealthyRepos).not.toHaveBeenCalled();
		});

		it("lists TOKEN_EXPIRED repositories in RAG mode for callers with REPOSITORY_READ", async () => {
			vi.mocked(getProjectUnhealthyRepos).mockResolvedValue([
				{
					repositoryOwner: "example-org",
					repositoryName: "legacy-app",
					roleTag: "Legacy",
					status: "TOKEN_EXPIRED",
				},
			]);

			const result = await listUnreadableCodebasesForSpec(
				"proj-123",
				"user-123",
			);

			expect(result).toEqual([
				{
					repository: "example-org/legacy-app",
					roleTag: "Legacy",
					status: "TOKEN_EXPIRED",
				},
			]);
		});
	});

	describe("listCodebaseOverviewForSpec", () => {
		it("returns empty string for a Viewer without REPOSITORY_READ", async () => {
			vi.mocked(resolveEffectiveProjectPermissions).mockResolvedValue({
				permissions: [],
			} as any);

			const result = await listCodebaseOverviewForSpec(
				"proj-123",
				"user-123",
			);

			expect(result).toBe("");
			expect(
				db.projectRepositoryIntegration.findMany,
			).not.toHaveBeenCalled();
		});

		it("formats only included ACTIVE repositories when at least one has a description", async () => {
			vi.mocked(
				db.projectRepositoryIntegration.findMany,
			).mockResolvedValue([
				{
					repositoryOwner: "example-org",
					repositoryName: "legacy-app",
					roleTag: "Legacy",
					description: "Older storefront",
				},
			] as any);

			const result = await listCodebaseOverviewForSpec(
				"proj-123",
				"user-123",
			);

			expect(
				db.projectRepositoryIntegration.findMany,
			).toHaveBeenCalledWith(
				expect.objectContaining({
					where: {
						projectId: "proj-123",
						status: "ACTIVE",
						includedInCodeSearch: true,
					},
				}),
			);
			expect(result).toContain(
				'- example-org/legacy-app [Role: Legacy]: "Older storefront"',
			);
		});
	});
});
