/**
 * `excludeDocumentChunks` — source-only retrieval for the Living Documents
 * auto-refresh sweep.
 *
 * The load-bearing assertion here is the NEGATIVE one: with the option unset,
 * the Qdrant filter must come out byte-identical to what it is today. The
 * interactive "Update using context" button shares this code path, and a
 * regression there would silently change what every manual document update
 * sees.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { searchMock, ensureCollectionMock, getLayoutMock } = vi.hoisted(() => ({
	searchMock: vi.fn(),
	ensureCollectionMock: vi.fn(),
	getLayoutMock: vi.fn(),
}));

vi.mock("../client", () => ({
	qdrantClient: { search: searchMock, query: searchMock },
}));

vi.mock("../../collection-manager", () => ({
	ensureCollection: ensureCollectionMock,
	getCollectionLayout: getLayoutMock,
}));

import { searchSimilarProjectContexts } from "../store";

const BASE = {
	projectId: "proj_1",
	userId: "user_1",
	queryEmbedding: [0.1, 0.2, 0.3],
};

/** The `must` array the implementation handed to Qdrant. */
function capturedMust(): Array<Record<string, unknown>> {
	const call = searchMock.mock.calls[0]?.[1];
	return call?.filter?.must ?? [];
}

function hasDocumentIdIsEmpty(must: Array<Record<string, unknown>>): boolean {
	return must.some(
		(clause) =>
			(clause.is_empty as { key?: string } | undefined)?.key ===
			"documentId",
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	ensureCollectionMock.mockResolvedValue(undefined);
	// Dense-only layout: keeps the code on the `qdrantClient.search` branch, so
	// the filter lands in the second argument of a single call.
	getLayoutMock.mockResolvedValue({
		supportsHybrid: false,
		denseVectorName: null,
	});
	searchMock.mockResolvedValue([]);
});

describe("excludeDocumentChunks", () => {
	it("adds a documentId is-empty clause when set", async () => {
		await searchSimilarProjectContexts({
			...BASE,
			excludeDocumentChunks: true,
		});

		expect(hasDocumentIdIsEmpty(capturedMust())).toBe(true);
	});

	it("adds NO such clause when unset — the interactive path is unchanged", async () => {
		await searchSimilarProjectContexts({ ...BASE });

		expect(hasDocumentIdIsEmpty(capturedMust())).toBe(false);
	});

	it("adds NO such clause when explicitly false", async () => {
		await searchSimilarProjectContexts({
			...BASE,
			excludeDocumentChunks: false,
		});

		expect(hasDocumentIdIsEmpty(capturedMust())).toBe(false);
	});

	it("keeps the personal-tenant clauses alongside the exclusion", async () => {
		await searchSimilarProjectContexts({
			...BASE,
			excludeDocumentChunks: true,
		});

		const must = capturedMust();
		// Tenant isolation must survive the new clause: projectId match plus the
		// explicit organizationId is-null that keeps personal contexts from
		// leaking into an org's results.
		expect(must).toContainEqual({
			key: "projectId",
			match: { value: "proj_1" },
		});
		expect(must).toContainEqual({ is_null: { key: "organizationId" } });
		expect(hasDocumentIdIsEmpty(must)).toBe(true);
	});

	it("keeps the organization-tenant clause alongside the exclusion", async () => {
		await searchSimilarProjectContexts({
			...BASE,
			organizationId: "org_1",
			excludeDocumentChunks: true,
		});

		const must = capturedMust();
		expect(must).toContainEqual({
			key: "organizationId",
			match: { value: "org_1" },
		});
		expect(hasDocumentIdIsEmpty(must)).toBe(true);
	});

	it("composes with an explicit contextIds filter", async () => {
		await searchSimilarProjectContexts({
			...BASE,
			contextIds: ["ctx_1", "ctx_2"],
			excludeDocumentChunks: true,
		});

		const must = capturedMust();
		expect(must).toContainEqual({
			should: ["contextId", "originalContextId", "parentContextId"].map(
				(key) => ({ key, match: { any: ["ctx_1", "ctx_2"] } }),
			),
		});
		expect(hasDocumentIdIsEmpty(must)).toBe(true);
	});
});

it("thresholds only the dense prefetch of hybrid search", async () => {
	getLayoutMock.mockResolvedValue({
		supportsHybrid: true,
		denseVectorName: "dense",
	});
	searchMock.mockResolvedValue({ points: [] });
	await searchSimilarProjectContexts({
		...BASE,
		minSimilarity: 0.73,
		querySparseVector: { indices: [1], values: [1] },
	});
	const query = searchMock.mock.calls[0][1];
	expect(query.prefetch[0].score_threshold).toBe(0.73);
	expect(query.prefetch[1]).not.toHaveProperty("score_threshold");
	expect(query).not.toHaveProperty("score_threshold");
});

import { extractChunkIndex } from "../../utils/chunk-id";

it.each([
	["abc-chunk-12", 12],
	["abc", undefined],
	["abc-chunk-x", undefined],
	["-chunk-1", undefined],
	["abc-chunk-12-tail", undefined],
	["\nabc-chunk-12", undefined],
])("decodes position %s", (id, index) => {
	expect(extractChunkIndex(id as string)).toBe(index);
});
it("decodes only actual chunk hits", async () => {
	searchMock.mockResolvedValue(
		["abc-chunk-5", "abc-chunk-1", "abc-chunk-3", "abc"].map(
			(contextId) => ({
				score: 1,
				payload: { contextId, originalContextId: "abc" },
			}),
		),
	);
	const result = await searchSimilarProjectContexts(BASE);
	expect(result.map((r) => r.chunkIndex)).toEqual([5, 1, 3, undefined]);
	searchMock.mockResolvedValue([
		{
			score: 1,
			payload: {
				contextId: "abc-chunk-12",
				originalContextId: "abc-chunk-12",
			},
		},
	]);
	expect(
		(await searchSimilarProjectContexts(BASE))[0].chunkIndex,
	).toBeUndefined();
});

it("never searches the whole project for an explicitly empty selection", async () => {
	expect(
		await searchSimilarProjectContexts({ ...BASE, contextIds: [] }),
	).toEqual([]);
	expect(searchMock).not.toHaveBeenCalled();
	expect(ensureCollectionMock).not.toHaveBeenCalled();
});
