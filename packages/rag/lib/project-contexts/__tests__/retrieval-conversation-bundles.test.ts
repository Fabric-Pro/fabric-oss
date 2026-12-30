/**
 * Captured conversation bundles on the retrieval path (Fizzy #2228, U12).
 *
 * Retrieval treats the vector store as an index of ids and refetches the text
 * from Postgres. That refetch resolved `ProjectContext` (and its URL pages)
 * only — so a point belonging to a captured conversation bundle came back as
 * nothing, and embedding bundles would have meant writing into a store nothing
 * reads back: every capture-side test would still pass while the assistant
 * stayed unable to cite a single monitored channel.
 *
 * The database resolvers are mocked as a small tenant-aware store rather than
 * with canned return values, so the cross-tenant case fails for the reason it
 * would fail in production — the filter misses — instead of because a mock was
 * told to return null.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	withInheritedSourceGuidance: async ({ rows }: { rows: unknown[] }) => rows,
	db: {
		projectContext: { findMany: vi.fn(async () => []) },
		projectContextUrlPage: { findMany: vi.fn(async () => []) },
		project: {
			findUnique: vi.fn().mockResolvedValue({ organizationId: null }),
		},
		projectRepositoryIntegration: { findMany: vi.fn() },
	},
	findConfidentialTranscriptContextIds: async () => new Set<string>(),
	getProjectRagSettings: vi.fn(),
	getRetrievableContextById: vi.fn(),
	getRetrievableConversationBundleById: vi.fn(),
}));

vi.mock("@repo/logs", () => ({
	logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../embedding", () => ({
	get generateQueryEmbedding() {
		return (this as { generateEmbedding: unknown }).generateEmbedding;
	},
	generateEmbedding: vi.fn(),
}));

vi.mock("../../embedding/sparse", () => ({
	generateSparseVector: vi.fn(() => ({ indices: [1], values: [1] })),
}));

vi.mock("../../reranking", () => ({ rerankContexts: vi.fn() }));

vi.mock("../store", () => ({ searchSimilarProjectContexts: vi.fn() }));

vi.mock("../summary-injection", () => ({
	applyContextSummary: vi.fn((list: unknown) => Promise.resolve(list)),
}));

import {
	db,
	getProjectRagSettings,
	getRetrievableContextById,
	getRetrievableConversationBundleById,
} from "@repo/database";
import { generateEmbedding } from "../../embedding";
import { rerankContexts } from "../../reranking";
import { retrieveProjectContexts } from "../retrieval";
import { searchSimilarProjectContexts } from "../store";
import { applyContextSummary } from "../summary-injection";

const BUNDLE_TEXT =
	"## Conversation in #delivery — 2026-08-01T09:00:00.000Z to 2026-08-01T09:30:00.000Z\n" +
	"\n**Ada** (2026-08-01T09:00:00.000Z): the migration lands Tuesday.";

/**
 * The bundle rows a tenant-filtered read can reach. Keyed the way the resolver
 * keys them: a bundle belongs to one project AND one tenant, never to a row id
 * on its own.
 */
const BUNDLE_STORE = [
	{
		bundleId: "bundle-personal",
		projectId: "proj-personal",
		userId: "user-1",
		organizationId: null,
		content: BUNDLE_TEXT,
		sourceTitle: "#delivery",
	},
	{
		bundleId: "bundle-org",
		projectId: "proj-org",
		userId: null,
		organizationId: "org-1",
		content: BUNDLE_TEXT,
		sourceTitle: "#delivery",
	},
	{
		bundleId: "bundle-other-tenant",
		projectId: "proj-org",
		userId: null,
		organizationId: "org-2",
		content: "## Conversation in #private — someone else's tenant",
		sourceTitle: "#private",
	},
];

const personalOptions = {
	projectId: "proj-personal",
	query: "when does the migration land?",
	userId: "user-1",
};

const orgOptions = {
	projectId: "proj-org",
	query: "when does the migration land?",
	userId: "user-1",
	organizationId: "org-1",
};

/** A search hit on a captured bundle, as `store.ts` maps the point payload. */
function bundleHit(bundleId: string, score = 0.9) {
	return {
		contextId: bundleId,
		projectId: "proj-1",
		score,
		type: "INTEGRATION",
		conversationBundleId: bundleId,
	};
}

/** A search hit on an ordinary context point — no bundle marker at all. */
function contextHit(contextId: string, score = 0.8) {
	return { contextId, projectId: "proj-1", score, type: "FILE" };
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(getProjectRagSettings).mockResolvedValue({
		topK: 10,
		similarityThreshold: 0.3,
		enableReranking: false,
		rerankTopK: 10,
	} as never);
	vi.mocked(generateEmbedding).mockResolvedValue({
		embedding: [0.1, 0.2, 0.3],
	} as never);
	vi.mocked(searchSimilarProjectContexts).mockResolvedValue([]);

	vi.mocked(getRetrievableContextById).mockImplementation((id: string) =>
		Promise.resolve({
			id,
			type: "FILE",
			content: `content-of-${id}`,
			createdAt: new Date("2026-08-01T00:00:00Z"),
			metadata: null,
			originalFilename: `${id}.md`,
			sourceUrl: null,
			sourceTitle: null,
			sourceType: null,
			aiInstructions: null,
		} as never),
	);

	// The real resolver's tenant XOR filter, reproduced over the fake store: an
	// organization read matches on organizationId, a personal read on userId
	// AND a null organizationId.
	vi.mocked(getRetrievableConversationBundleById).mockImplementation(
		(params: {
			bundleId: string;
			projectId: string;
			tenant: { userId: string; organizationId?: string | null };
		}) => {
			const organizationId = params.tenant.organizationId ?? null;
			const row = BUNDLE_STORE.find(
				(candidate) =>
					candidate.bundleId === params.bundleId &&
					candidate.projectId === params.projectId &&
					(organizationId
						? candidate.organizationId === organizationId
						: candidate.organizationId === null &&
							candidate.userId === params.tenant.userId),
			);
			if (!row) {
				return Promise.resolve(null);
			}
			return Promise.resolve({
				id: row.bundleId,
				type: "INTEGRATION",
				content: row.content,
				createdAt: new Date("2026-08-01T10:00:00Z"),
				metadata: {
					provider: "SLACK",
					parentContextId: "channel",
					conversationBundleId: row.bundleId,
				},
				originalFilename: null,
				sourceUrl: null,
				sourceTitle: row.sourceTitle,
				sourceType: null,
				aiInstructions: null,
			} as never);
		},
	);
});

describe("retrieveProjectContexts — captured conversation bundles", () => {
	it("resolves a bundle hit to that bundle's stored text in a personal project", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-personal"),
		]);

		const results = await retrieveProjectContexts(personalOptions);

		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({
			id: "bundle-personal",
			content: BUNDLE_TEXT,
			// The provider in the bundle's metadata is what turns a bare
			// INTEGRATION into a label the model can reason about.
			type: "SLACK_CHANNEL",
			sourceTitle: "#delivery",
			score: 0.9,
		});
		expect(getRetrievableConversationBundleById).toHaveBeenCalledWith({
			bundleId: "bundle-personal",
			projectId: "proj-personal",
			tenant: { userId: "user-1", organizationId: undefined },
		});
		// The bundle id never goes to the context resolver — it is not a
		// ProjectContext and looking for it there is what returned nothing.
		expect(getRetrievableContextById).not.toHaveBeenCalled();
	});

	it("resolves a bundle hit to that bundle's stored text in an organization project", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-org"),
		]);

		const results = await retrieveProjectContexts(orgOptions);

		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({
			id: "bundle-org",
			content: BUNDLE_TEXT,
			type: "SLACK_CHANNEL",
		});
		expect(getRetrievableConversationBundleById).toHaveBeenCalledWith({
			bundleId: "bundle-org",
			projectId: "proj-org",
			tenant: { userId: "user-1", organizationId: "org-1" },
		});
	});

	it("still resolves an ordinary context point exactly as before", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			contextHit("ctx-prd"),
		]);

		const results = await retrieveProjectContexts(orgOptions);

		expect(results).toHaveLength(1);
		expect(results[0]).toMatchObject({
			id: "ctx-prd",
			type: "FILE",
			content: "content-of-ctx-prd",
			filename: "ctx-prd.md",
		});
		expect(getRetrievableContextById).toHaveBeenCalledWith("ctx-prd", {
			inheritFolderGuidance: false,
			project: {
				id: orgOptions.projectId,
				organizationId: orgOptions.organizationId,
			},
		});
		expect(getRetrievableConversationBundleById).not.toHaveBeenCalled();
	});

	it("mixes bundle and context hits in one result set, in relevance order", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-org", 0.95),
			contextHit("ctx-prd", 0.7),
		]);

		const results = await retrieveProjectContexts(orgOptions);

		expect(results.map((ctx) => ctx.id)).toEqual(["bundle-org", "ctx-prd"]);
		expect(results[0].content).toBe(BUNDLE_TEXT);
		expect(results[1].content).toBe("content-of-ctx-prd");
	});

	it("does not resolve a bundle belonging to another tenant", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-other-tenant"),
		]);

		const results = await retrieveProjectContexts(orgOptions);

		// The filter missed, so nothing is returned — not the other tenant's
		// text, and not a fallback read of the row by id alone.
		expect(results).toEqual([]);
		expect(getRetrievableConversationBundleById).toHaveBeenCalledWith({
			bundleId: "bundle-other-tenant",
			projectId: "proj-org",
			tenant: { userId: "user-1", organizationId: "org-1" },
		});
	});

	it("does not resolve an organization's bundle for a personal caller", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-org"),
		]);

		const results = await retrieveProjectContexts({
			...personalOptions,
			projectId: "proj-org",
		});

		expect(results).toEqual([]);
	});

	it("resolves to nothing when the bundle row was deleted under a lingering point", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-unlinked"),
			contextHit("ctx-prd", 0.6),
		]);

		const results = await retrieveProjectContexts(orgOptions);

		// The unlinked channel's bundle drops out; the rest of the result set
		// is unaffected and nothing throws.
		expect(results.map((ctx) => ctx.id)).toEqual(["ctx-prd"]);
	});
});

it("keeps bundle chunk passages with the same opt-in and older-point fallback as documents", async () => {
	vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
		{ ...bundleHit("bundle-org", 0.9), content: "Matched bundle message" },
		contextHit("ctx-prd", 0.8),
		{ ...bundleHit("bundle-org", 0.7), content: "Further bundle message" },
	]);
	const result = await retrieveProjectContexts({
		...orgOptions,
		includeMatchedPassages: true,
	});
	expect(result[0]).toMatchObject({
		content: BUNDLE_TEXT,
		matchedPassages: [
			{ content: "Matched bundle message", score: 0.9 },
			{ content: "Further bundle message", score: 0.7 },
		],
	});
	expect(result[1]).toHaveProperty("matchedPassages", []);
});

it("anchors chat bundle evidence to its channel and excludes superseded vector text", async () => {
	vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
		{
			...bundleHit("bundle-org", 0.9),
			content: "An obsolete private message",
		},
		{ ...bundleHit("bundle-org", 0.8), content: BUNDLE_TEXT },
	]);
	const [result] = await retrieveProjectContexts({
		...orgOptions,
		includeMatchedPassages: true,
		chatSources: true,
	});
	expect(result.chatSource).toEqual({ id: "channel", child: "bundle" });
	expect(result.matchedPassages).toEqual([
		{ content: BUNDLE_TEXT, score: 0.8 },
	]);
});

describe("source-scoped retrieval", () => {
	it("skips all work for an explicitly empty selection", async () => {
		expect(
			await retrieveProjectContexts({ ...orgOptions, contextIds: [] }),
		).toEqual([]);
		expect(generateEmbedding).not.toHaveBeenCalled();
		expect(applyContextSummary).not.toHaveBeenCalled();
	});
	it("checks the bundle parent against SQL and never adds an unscoped summary", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			bundleHit("bundle-org"),
		]);
		const read = (id: string) =>
			retrieveProjectContexts({ ...orgOptions, contextIds: [id] });
		expect(await read("channel")).toMatchObject([
			{ id: "bundle-org", content: BUNDLE_TEXT },
		]);
		expect(await read("other-channel")).toEqual([]);
		expect(applyContextSummary).not.toHaveBeenCalled();
	});
	it("verifies selected passages against the current project row without chat mode", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ ...contextHit("file"), content: "Removed section" },
		]);
		vi.mocked(db.projectContext.findMany).mockResolvedValueOnce([
			{ id: "file", type: "FILE", content: "Current section" },
		] as never);
		const results = await retrieveProjectContexts({
			...orgOptions,
			contextIds: ["file"],
			includeMatchedPassages: true,
		});
		expect(results).toMatchObject([
			{ id: "file", content: "Current section", matchedPassages: [] },
		]);
		expect(getRetrievableContextById).not.toHaveBeenCalled();
	});
	it("reranks only current text even when excerpts were not requested", async () => {
		vi.mocked(getProjectRagSettings).mockResolvedValueOnce({
			topK: 10,
			enableReranking: true,
			rerankTopK: 10,
			similarityThreshold: 0.3,
		} as never);
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ ...bundleHit("bundle-org"), content: "Removed message" },
			{
				...bundleHit("bundle-org"),
				content: "the migration lands Tuesday.",
			},
			{ ...contextHit("file"), content: "Obsolete file text" },
		]);
		vi.mocked(db.projectContext.findMany).mockResolvedValueOnce([
			{ id: "file", type: "FILE", content: "Current file text" },
		] as never);
		vi.mocked(rerankContexts).mockResolvedValueOnce({
			stats: { model: "skipped" },
		} as never);
		const results = await retrieveProjectContexts({
			...orgOptions,
			contextIds: ["channel", "file"],
		});
		expect(results).toHaveLength(2);
		expect(results[0]).not.toHaveProperty("matchedPassages");
		expect(
			vi
				.mocked(rerankContexts)
				.mock.calls[0][0].contexts.map((row) => row.content),
		).toEqual(["the migration lands Tuesday.", "Current file text"]);
	});
	it("admits a page under its selected parent but rejects an unrelated document with spoofed metadata", async () => {
		vi.mocked(searchSimilarProjectContexts).mockResolvedValue([
			{ ...contextHit("page"), content: "content-of-page" },
			{ ...contextHit("other"), content: "not selected" },
		]);
		vi.mocked(db.projectContext.findMany).mockResolvedValueOnce([
			{
				id: "other",
				type: "LINK",
				metadata: { parentContextId: "site" },
				content: "not selected",
			},
		] as never);
		vi.mocked(db.projectContextUrlPage.findMany).mockResolvedValueOnce([
			{ id: "page", parentContextId: "site" },
		] as never);
		const results = await retrieveProjectContexts({
			...orgOptions,
			contextIds: ["site"],
			chatSources: true,
			includeMatchedPassages: true,
		});
		expect(results).toMatchObject([
			{
				id: "page",
				chatSource: { id: "site", child: "page" },
				matchedPassages: [{ content: "content-of-page" }],
			},
		]);
	});
});
