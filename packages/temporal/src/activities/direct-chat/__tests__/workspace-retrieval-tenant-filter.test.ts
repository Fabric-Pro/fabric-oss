import { readEvidenceIndex } from "@repo/ai/lib/stella-evidence";
/**
 * `retrieveWorkspaceDocumentsActivity` narrows its workspace ids to the call's
 * tenant before it reads anything for them.
 *
 * Every workspace search the workers run funnels through this activity, and
 * some callers hand it ids read back from rows saved long before the run: an
 * agent instance's stored `workspaceIds` could name another organization's
 * workspace until instance writes started refusing it. The rule itself is
 * unit-tested with `filterSearchWorkspaceIds` in `@repo/database`; these
 * tests pin the activity to it, so a foreign id never reaches the settings
 * lookup, the embedding call or the Qdrant search.
 */

import {
	currentAiCallPurpose,
	runWithAiCallPurpose,
} from "@repo/ai/lib/call-purpose-context";
import { createEmbeddingUsageLoggingMiddleware } from "@repo/ai/lib/usage-logging-middleware";
import { wrapEmbeddingModel } from "ai";
import { MockEmbeddingModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	filterSearchWorkspaceIds: vi.fn(),
	searchMultipleWorkspaces: vi.fn(),
	get generateQueryEmbedding() {
		return (this as { generateEmbedding: unknown }).generateEmbedding;
	},
	generateEmbedding: vi.fn(),
	rows: vi.fn(),
}));

// Stub data and provider boundaries, and import the retrieval implementation
// directly so its purpose scope runs without loading the RAG barrel.
vi.mock("@repo/database", () => ({
	logAiUsageAsync: mocks.rows,
	readableWorkspaceWhere: (userId: string, organizationId: string) => ({
		userId,
		organizationId,
	}),
	db: {
		workspaceDocumentChunk: { findMany: vi.fn() },
		chatDocument: {
			findMany: vi.fn(async () => [
				{ id: "doc-example", filename: "example.txt", status: "READY" },
			]),
		},
	},
	filterSearchWorkspaceIds: (...args: unknown[]) =>
		mocks.filterSearchWorkspaceIds(...args),
	getDefaultRagSettings: () => ({ topK: 5, similarityThreshold: 0.3 }),
}));

vi.mock("@repo/ai", () => ({
	getRAGProviderConfig: vi.fn().mockResolvedValue({ apiKey: "example-key" }),
	getEmbeddingRAGProviderConfig: vi.fn().mockResolvedValue({
		provider: "OPENAI_DIRECT",
		apiKey: "example-embedding-key",
	}),
	getAIEmbeddingModelWithMetadata: async (
		context: Record<string, unknown>,
	) => ({
		model: wrapEmbeddingModel({
			model: new MockEmbeddingModelV4({
				doEmbed: async () => ({
					embeddings: [[0.1]],
					usage: { tokens: 1 },
					warnings: [],
				}),
			}),
			middleware: createEmbeddingUsageLoggingMiddleware({
				...context,
				provider: "VERCEL_GATEWAY",
				providerModelId: "example-embedding",
			}),
		}),
		metadata: {
			canonicalName: "text-embedding-3-small",
			modelString: "openai/text-embedding-3-small",
			provider: "VERCEL_GATEWAY",
			selectionSource: "system_default",
		},
		trackUsage: vi.fn(),
	}),
	logEmbeddingUsageAsync: vi.fn(),
}));

vi.mock("@repo/rag/lib/workspace-documents/store", () => ({
	searchMultipleWorkspaces: (...args: unknown[]) =>
		mocks.searchMultipleWorkspaces(...args),
}));

vi.mock("@repo/rag/lib/vector-store", () => ({
	searchSimilarChunks: async () => [],
}));

vi.mock("@repo/rag", async () => ({
	boundQueryForEmbedding: vi.fn((text: string) => text),
	get generateQueryEmbedding() {
		return (this as { generateEmbedding: unknown }).generateEmbedding;
	},
	generateEmbedding: (...args: unknown[]) => mocks.generateEmbedding(...args),
	formatContextForLLM: () => "context",
	retrieveContext: (await import("@repo/rag/lib/retrieval/retriever"))
		.retrieveContext,
	generateSparseVector: () => ({ indices: [], values: [] }),
}));

import {
	retrieveRagContextForDirectChatActivity,
	retrieveWorkspaceDocumentsActivity,
} from "../rag-retrieval";

// Which organization hosts each workspace in these tests.
const HOSTING_ORGANIZATION: Record<string, string | null> = {
	"ws-a": "example-org-a",
	"ws-b": "example-org-b",
};

describe("retrieveWorkspaceDocumentsActivity tenant filter", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.filterSearchWorkspaceIds.mockImplementation(
			async (params: {
				workspaceIds: string[];
				organizationId: string | null | undefined;
			}) => {
				const tenant = params.organizationId ?? null;
				return {
					settings: new Map([
						["ws-a", { topK: 4, similarityThreshold: 0.35 }],
					]),
					allowed: params.workspaceIds.filter(
						(id) => HOSTING_ORGANIZATION[id] === tenant,
					),
					dropped: params.workspaceIds.filter(
						(id) => HOSTING_ORGANIZATION[id] !== tenant,
					),
				};
			},
		);
		mocks.generateEmbedding.mockResolvedValue({ embedding: [0.1, 0.2] });
		mocks.searchMultipleWorkspaces.mockResolvedValue([]);
	});

	it.each([
		["Direct workflow", { usageConversationId: "example-chat" }],
		["Parlume", undefined],
		[
			"Orchestrator",
			{
				usageConversationId: "example-chat",
				usageOrigin: { featureKey: "chat-agent" as const },
			},
		],
		[
			"alternate feature attribution",
			{ usageOrigin: { featureKey: "report-generation" as const } },
		],
	])(
		"workspace operation owns its label via %s under another scope",
		async (_caller, options) => {
			const seen: (string | undefined)[] = [];
			mocks.generateEmbedding.mockImplementation(async () => {
				seen.push(currentAiCallPurpose());
				return { embedding: [0.1] };
			});
			await runWithAiCallPurpose("compaction", () =>
				retrieveWorkspaceDocumentsActivity(
					"query",
					"user-example",
					"example-org-a",
					["ws-a"],
					undefined,
					undefined,
					undefined,
					options,
				),
			);
			expect(seen).toEqual(["workspace-retrieval-embedding"]);
		},
	);

	it("searches only the workspaces hosted by the caller's organization", async () => {
		await retrieveWorkspaceDocumentsActivity(
			"what changed?",
			"user-1",
			"example-org-a",
			["ws-a", "ws-b"],
		);

		expect(mocks.filterSearchWorkspaceIds).toHaveBeenCalledWith({
			includeSettings: true,
			workspaceIds: ["ws-a", "ws-b"],
			userId: "user-1",
			organizationId: "example-org-a",
		});
		expect(mocks.searchMultipleWorkspaces).toHaveBeenCalledTimes(1);
		expect(mocks.searchMultipleWorkspaces).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceIds: ["ws-a"],
				topK: 4,
				minSimilarity: 0.35,
				organizationId: "example-org-a",
			}),
		);
	});

	it("hydrates only live authorized chunks, with page attribution, and drops revoked hits", async () => {
		const { db } = await import("@repo/database");
		const find = vi.mocked(db.workspaceDocumentChunk.findMany);
		mocks.searchMultipleWorkspaces.mockResolvedValue([
			{
				score: 0.99,
				chunkIndex: 2,
				chunkId: "opaque-id",
				workspaceId: "ws-a",
				documentId: "doc-a",
				filename: "restricted.txt",
			},
			{
				score: 0.92,
				chunkIndex: 5,
				chunkId: "other",
				workspaceId: "ws-a",
				documentId: "not-requested",
				filename: "unselected.txt",
			},
		]);
		const retrieve = () =>
			retrieveWorkspaceDocumentsActivity(
				"what changed?",
				"user-1",
				"example-org-a",
				["ws-a"],
				["doc-a"],
			);
		find.mockResolvedValueOnce([]);
		expect(await retrieve()).toMatchObject({
			unavailable: true,
			chunkCount: 0,
		});
		expect(find.mock.calls.at(-1)?.[0]?.where).toMatchObject({
			document: {
				status: "READY",
				workspace: {
					userId: "user-1",
					organizationId: "example-org-a",
				},
			},
			OR: [
				{
					documentId: "doc-a",
					chunkIndex: 2,
					document: { workspaceId: "ws-a" },
				},
			],
		});
		find.mockResolvedValueOnce([
			{
				documentId: "doc-a",
				chunkIndex: 2,
				pageNumber: 7,
				content: "Example citation",
				document: { filename: "current.txt" },
			},
		] as never);
		const answer = await retrieve();
		expect(answer.context).toContain("current.txt, page 7");
		expect(readEvidenceIndex(answer.context)).toEqual([
			"current.txt, page 7",
		]);
		expect(answer.context).toContain("Example citation");
	});
	it("merges only verified overlaps on the same live page, preserving citations", async () => {
		const { db } = await import("@repo/database");
		const overlap =
			"The team examined the deployment checklist and release notes together.";
		const chunks = [
			{ chunkIndex: 3, pageNumber: 7, content: `${overlap} Accepted.` },
			{ chunkIndex: 2, pageNumber: 7, content: `Proposal. ${overlap}` },
			{
				chunkIndex: 4,
				pageNumber: 8,
				content: `${overlap} Another team.`,
			},
		];
		mocks.searchMultipleWorkspaces.mockResolvedValue(
			chunks.map((c, i) => ({
				...c,
				score: 0.99 - i / 100,
				chunkId: String(i),
				workspaceId: "ws-a",
				documentId: "doc-a",
				pageNumber: 999,
			})),
		);
		vi.mocked(db.workspaceDocumentChunk.findMany).mockResolvedValueOnce(
			chunks.map((c) => ({
				...c,
				documentId: "doc-a",
				document: { filename: "plan.txt" },
			})) as never,
		);
		const answer = await retrieveWorkspaceDocumentsActivity(
			"release notes",
			"user-1",
			"example-org-a",
			["ws-a"],
			undefined,
			5,
			undefined,
			{ discoveryBudget: 1100 },
		);
		expect(answer.context).toContain(`Proposal. ${overlap} Accepted.`);
		expect(readEvidenceIndex(answer.context)).toEqual([
			"plan.txt, page 7",
			"plan.txt, page 8",
		]);
		expect(answer.discoverySourceIds).toEqual(["doc-a", "doc-a"]);
		expect(answer.context).not.toContain("999");
	});
	it.each([36, 800])(
		"keeps the matched decision and page in bounded discovery at offset %i",
		async (offset) => {
			const { db } = await import("@repo/database");
			mocks.searchMultipleWorkspaces.mockResolvedValue([
				{
					score: 0.98,
					chunkIndex: 2,
					chunkId: "hit",
					workspaceId: "ws-a",
					documentId: "doc-a",
				},
			]);
			vi.mocked(db.workspaceDocumentChunk.findMany).mockResolvedValueOnce(
				[
					{
						documentId: "doc-a",
						chunkIndex: 2,
						pageNumber: 7,
						content:
							"x".repeat(offset) +
							"Shipment review moved to Friday." +
							"y".repeat(200),
						document: { filename: "plan.txt" },
					},
				] as never,
			);
			const answer = await retrieveWorkspaceDocumentsActivity(
				"Shipment review",
				"user-1",
				"example-org-a",
				["ws-a"],
				undefined,
				5,
				undefined,
				{ discoveryBudget: 130 },
			);
			expect(answer.context).toContain(
				"Shipment review moved to Friday.",
			);
			expect(readEvidenceIndex(answer.context)).toEqual([
				"plan.txt, page 7",
			]);
			expect(answer.discoverySourceIds).toEqual(["doc-a"]);
			expect(answer.limited).toBe(true);
			expect(
				answer.context.split("\n").slice(1).join("\n").length,
			).toBeLessThanOrEqual(130);
		},
	);
	it("returns the empty result without searching when every id is foreign", async () => {
		const result = await retrieveWorkspaceDocumentsActivity(
			"what changed?",
			"user-1",
			"example-org-a",
			["ws-b"],
		);

		expect(result).toMatchObject({ unavailable: true, chunkCount: 0 });
		expect(mocks.searchMultipleWorkspaces).not.toHaveBeenCalled();
		expect(mocks.generateEmbedding).not.toHaveBeenCalled();
	});

	it("attributes the query embedding without widening the workspace tenant filter", async () => {
		const usageOrigin = {
			projectId: "origin-project",
			frameId: "origin-frame",
			workflowExecutionId: "origin-execution",
		};
		await retrieveWorkspaceDocumentsActivity(
			"query",
			"user-1",
			"example-org-a",
			["ws-a", "ws-b"],
			undefined,
			undefined,
			undefined,
			{ usageOrigin },
		);
		expect(mocks.generateEmbedding.mock.calls[0][1]).toMatchObject(
			usageOrigin,
		);
		expect(mocks.searchMultipleWorkspaces).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceIds: ["ws-a"],
				organizationId: "example-org-a",
			}),
		);
	});

	it.each(["conversation-example", undefined])(
		"attributes workspace query embeddings to the supplied conversation (%s)",
		async (usageConversationId) => {
			mocks.generateEmbedding.mockResolvedValue({ embedding: [0.1] });
			mocks.filterSearchWorkspaceIds.mockResolvedValue({
				allowed: ["ws-a"],
				dropped: [],
			});
			await retrieveWorkspaceDocumentsActivity(
				"query",
				"user-1",
				"example-org-a",
				["ws-a"],
				undefined,
				undefined,
				undefined,
				{ usageConversationId },
			);
			expect(
				mocks.generateEmbedding.mock.calls[0][1].conversationId,
			).toBe(usageConversationId);
		},
	);
	it("labels knowledge-fetcher workspace embeddings by the retrieval operation", async () => {
		const seen: (string | undefined)[] = [];
		mocks.generateEmbedding.mockImplementation(async () => {
			seen.push(currentAiCallPurpose());
			return { embedding: [0.1] };
		});
		const { fetchKnowledgeSources } = await import(
			"../../agent-execution-core/knowledge-fetcher"
		);
		await fetchKnowledgeSources({
			executionId: "example-execution",
			userId: "example-user",
			organizationId: "example-org-a",
			knowledgeSources: [],
			workspaceIds: ["ws-a"],
			query: "example",
		});
		expect(seen).toEqual(["workspace-retrieval-embedding"]);
	});
});

it("attached-document retrieval owns its label under an enclosing scope", async () => {
	mocks.rows.mockClear();
	await runWithAiCallPurpose("compaction", () =>
		retrieveRagContextForDirectChatActivity(
			"query",
			"user-example",
			"example-org-a",
			"chat-example",
			["doc-example"],
		),
	);
	expect(mocks.rows).toHaveBeenCalledTimes(1);
	expect(mocks.rows.mock.calls[0][0]).toMatchObject({
		callPurpose: "chat-document-retrieval-embedding",
	});
});

it.each([
	["workspace", "apiKey"],
	["workspace", "federated"],
	["attachment", "apiKey"],
	["attachment", "federated"],
])(
	"embeds a %s query on the documents provider with an Anthropic %s default",
	async (kind, authMode) => {
		const { getRAGProviderConfig, getEmbeddingRAGProviderConfig } =
			await import("@repo/ai");
		vi.mocked(getRAGProviderConfig).mockResolvedValueOnce({
			provider: "ANTHROPIC_DIRECT",
			apiKey: authMode === "apiKey" ? "example-text-key" : "",
			...(authMode === "federated" && { anthropicBearerSource: vi.fn() }),
		} as never);
		mocks.filterSearchWorkspaceIds.mockResolvedValue({
			allowed: ["ws-a"],
			dropped: [],
		});
		mocks.generateEmbedding.mockResolvedValue({ embedding: [0.1] });
		mocks.generateEmbedding.mockClear();
		mocks.rows.mockClear();

		const result =
			kind === "workspace"
				? await retrieveWorkspaceDocumentsActivity(
						"query",
						"example-user",
						"example-org-a",
						["ws-a"],
					)
				: await retrieveRagContextForDirectChatActivity(
						"query",
						"example-user",
						"example-org-a",
						"example-chat",
						["doc-example"],
					);
		expect(result.chunkCount).toBe(0);
		expect(getEmbeddingRAGProviderConfig).toHaveBeenCalledWith({
			userId: "example-user",
			organizationId: "example-org-a",
		});
		if (kind === "workspace") {
			expect(mocks.generateEmbedding).toHaveBeenCalledTimes(1);
			expect(mocks.generateEmbedding.mock.calls[0][2]).toMatchObject({
				provider: "OPENAI_DIRECT",
				apiKey: "example-embedding-key",
			});
		} else {
			expect(mocks.rows).toHaveBeenCalledTimes(1);
			expect(mocks.rows.mock.calls[0][0]).toMatchObject({
				callPurpose: "chat-document-retrieval-embedding",
			});
		}
	},
);
