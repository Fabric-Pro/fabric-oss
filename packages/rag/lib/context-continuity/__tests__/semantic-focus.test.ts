import { expect, it, vi } from "vitest";
import { searchRelated } from "../semantic-focus";

const m = vi.hoisted(() => ({
	getCollection: vi.fn(),
	settings: vi.fn(),
	embed: vi.fn(),
	queryBatch: vi.fn(),
	filter: vi.fn(),
}));
vi.mock("@repo/database", () => ({ getProjectRagSettings: m.settings }));
vi.mock("../../embedding/query", () => ({ generateQueryEmbedding: m.embed }));
vi.mock("../../collection-manager", () => ({
	getDenseVectorName: (v: string) => v,
	PROJECT_CONTEXTS_BASE_COLLECTION: "contexts",
	getCollectionName: (base: string, org: string) => base + org,
}));
vi.mock("../../project-contexts/search-hits", () => ({
	withoutConfidentialTranscripts: m.filter,
}));
vi.mock("../../project-contexts/client", () => ({ qdrantClient: m }));
const actor = {
	userId: "example-user",
	organizationId: "example-org",
	projectId: "example-project",
};
const info = { config: { params: { vectors: "dense" } } };
it("avoids embedding when the index is missing and skips lookup on missing embeddings", async () => {
	expect(await searchRelated(actor, "query", [])).toEqual([]);
	expect(m.getCollection).not.toHaveBeenCalled();
	m.getCollection.mockRejectedValueOnce(new Error("unavailable"));
	await expect(searchRelated(actor, "query", ["a"])).rejects.toThrow();
	expect(m.getCollection).toHaveBeenCalledWith("contextsexample-org");
	expect(m.embed).not.toHaveBeenCalled();
	m.getCollection.mockResolvedValueOnce(info);
	m.embed.mockResolvedValueOnce({ embedding: [] });
	expect(await searchRelated(actor, "query", ["a"])).toBeUndefined();
	expect(m.queryBatch).not.toHaveBeenCalled();
});
it("allocates independent candidates to each source, respects tenant, project and threshold and checks confidentiality", async () => {
	m.getCollection.mockResolvedValueOnce(info);
	m.settings.mockResolvedValueOnce({ similarityThreshold: 0.48 });
	m.embed.mockResolvedValueOnce({ embedding: [0.9] });
	const point = (contextId: string) => ({
		payload: { ...actor, contextId, content: "text" },
		score: 0.88,
	});
	m.queryBatch.mockResolvedValueOnce([
		{ points: [point("a"), point("a"), point("a"), point("a")] },
		{
			points: [
				point("b"),
				point("other"),
				{ payload: { ...point("b").payload, organizationId: "other" } },
			],
		},
	]);
	m.filter.mockResolvedValueOnce(["public"]);
	expect(await searchRelated(actor, "query", ["a", "b"])).toEqual(["public"]);
	expect(m.embed).toHaveBeenCalledWith(
		"query",
		expect.objectContaining({ ...actor, organizationOnly: true }),
		undefined,
		expect.any(AbortSignal),
	);
	expect(m.queryBatch).toHaveBeenCalledExactlyOnceWith(
		"contextsexample-org",
		expect.objectContaining({
			searches: ["a", "b"].map((value) =>
				expect.objectContaining({
					query: [0.9],
					limit: 4,
					using: "dense",
					score_threshold: 0.48,
					filter: expect.objectContaining({
						must: expect.arrayContaining([
							{
								key: "organizationId",
								match: { value: actor.organizationId },
							},
							{
								key: "projectId",
								match: { value: actor.projectId },
							},
							{
								should: ["contextId", "originalContextId"].map(
									(key) => ({ key, match: { value } }),
								),
							},
							{ is_empty: { key: "documentId" } },
							{ is_empty: { key: "parentContextId" } },
						]),
					}),
				}),
			),
		}),
	);
	expect(
		m.filter.mock.calls[0][0].map(
			(h: { contextId: string }) => h.contextId,
		),
	).toEqual(["a", "a", "a", "a", "b"]);
	expect(m.filter.mock.calls[0][1]).toBe(actor.projectId);
});
