/**
 * The Fabric knowledge index against real Postgres: the replacement
 * transaction, and full-text search through the hand-written GIN index.
 * Owns the whole `fabric_knowledge_chunk` table, which holds only public
 * product data, and leaves it empty.
 */

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "../prisma/client";
import {
	type FabricKnowledgeRow,
	fabricKnowledgeSearchQuery,
	fabricKnowledgeSearchText,
	fabricKnowledgeStore,
	getFabricKnowledgeRelease,
	searchFabricKnowledge,
} from "../prisma/queries/fabric-knowledge";

function row(
	id: string,
	path: string,
	title: string,
	text: string,
): FabricKnowledgeRow {
	return {
		id,
		releaseTag: "v1.2.3",
		releaseCommit: "commit-a",
		path,
		startLine: 1,
		endLine: 20,
		kind: "code",
		title,
		text,
		searchText: fabricKnowledgeSearchText(title, path, text),
	};
}

const ROWS = [
	row(
		"a",
		"packages/utils/lib/feature-flag-registry.ts",
		"FEATURE_FLAG_REGISTRY",
		"export const FEATURE_FLAG_REGISTRY = {};",
	),
	row(
		"b",
		"packages/temporal/src/schedules.ts",
		"registerSystemSchedules",
		"export async function registerSystemSchedules() {}",
	),
	row(
		"c",
		"docs/adr/018-organization-is-the-only-tenant-context.md",
		"Organization is the only tenant context",
		"An organization is the only tenant.",
	),
	row(
		"d",
		"packages/api/lib/audit.ts",
		"recordAudit",
		"Records the tenant of every audit entry.",
	),
	row(
		"e",
		"packages/api/lib/context.ts",
		"loadTenantContext",
		"Loads the request context.",
	),
];

describe.skipIf(process.env.RUN_DB_INTEGRATION !== "1")(
	"Fabric knowledge index (real Postgres)",
	() => {
		beforeEach(async () => {
			await db.fabricKnowledgeChunk.deleteMany({});
			await fabricKnowledgeStore.replace(async (writer) => {
				await writer.insert(ROWS);
			});
		});

		afterAll(async () => {
			await db.fabricKnowledgeChunk.deleteMany({});
		});

		it("reports the loaded release and its size", async () => {
			expect(await fabricKnowledgeStore.loaded()).toEqual({
				releaseTag: "v1.2.3",
				releaseCommit: "commit-a",
				chunkCount: 5,
			});
		});

		it("analyzes the table after a replacement", async () => {
			// The search's chunk total is the planner's estimate. Without an
			// ANALYZE it stays -1 (never analyzed) or the previous release's size
			// this soon after the rows change; ANALYZE samples pages, so it is
			// close rather than exact when the table still holds dead rows.
			const [{ reltuples }] = await db.$queryRaw<
				Array<{ reltuples: number }>
			>`SELECT reltuples FROM pg_class WHERE oid = '"fabric_knowledge_chunk"'::regclass`;
			expect(reltuples).toBeGreaterThanOrEqual(1);
			expect(reltuples).toBeLessThanOrEqual(2 * ROWS.length);
		});

		it("returns at most two chunks of one file", async () => {
			const heartbeat = (id: string, startLine: number) => ({
				...row(
					id,
					"packages/temporal/src/heartbeat-worker.ts",
					"heartbeatWorker",
					"Sends the worker heartbeat.",
				),
				startLine,
				endLine: startLine + 19,
			});
			await fabricKnowledgeStore.replace(async (writer) => {
				await writer.deleteAll();
				await writer.insert([
					...ROWS,
					heartbeat("h1", 1),
					heartbeat("h2", 21),
					heartbeat("h3", 41),
					row(
						"w",
						"docs/workers.md",
						"Workers",
						"A worker sends a heartbeat.",
					),
				]);
			});

			const hits = await searchFabricKnowledge({
				query: "heartbeat",
				limit: 5,
			});
			expect(hits.map((hit) => hit.path)).toEqual([
				"packages/temporal/src/heartbeat-worker.ts",
				"packages/temporal/src/heartbeat-worker.ts",
				"docs/workers.md",
			]);
		});

		it("finds a chunk by an identifier's parts or by the identifier", async () => {
			for (const query of [
				"feature flag registry",
				"FEATURE_FLAG_REGISTRY",
				"featureFlagRegistry",
			]) {
				const hits = await searchFabricKnowledge({ query, limit: 5 });
				expect(hits[0]?.path).toBe(
					"packages/utils/lib/feature-flag-registry.ts",
				);
				expect(hits[0]).toMatchObject({
					startLine: 1,
					endLine: 20,
					releaseTag: "v1.2.3",
					releaseCommit: "commit-a",
				});
			}
		});

		it("matches any term, ranking the chunk with more of the query first", async () => {
			const hits = await searchFabricKnowledge({
				query: "How is the system schedules registry implemented?",
				limit: 5,
			});
			expect(hits.map((hit) => hit.path)).toEqual([
				"packages/temporal/src/schedules.ts",
				"packages/utils/lib/feature-flag-registry.ts",
			]);
		});

		it("finds a word by its stem", async () => {
			for (const [query, path] of [
				["registries", "packages/utils/lib/feature-flag-registry.ts"],
				["scheduled", "packages/temporal/src/schedules.ts"],
				[
					"organizations",
					"docs/adr/018-organization-is-the-only-tenant-context.md",
				],
			]) {
				const hits = await searchFabricKnowledge({ query, limit: 5 });
				expect(hits.map((hit) => hit.path)).toEqual([path]);
			}
		});

		it("ranks a chunk named for a term above one that only mentions it", async () => {
			const hits = await searchFabricKnowledge({
				query: "tenant",
				limit: 5,
			});
			// The ADR's path and `loadTenantContext` name the tenant; the audit
			// chunk only mentions it.
			expect(hits.map((hit) => hit.path)).toHaveLength(3);
			expect(hits[2]?.path).toBe("packages/api/lib/audit.ts");
		});

		it("weighs a rare term above a common one", async () => {
			// "registry" is in one chunk, "tenant" in three; each chunk names its
			// own term, so only the terms' rarity tells them apart.
			const hits = await searchFabricKnowledge({
				query: "tenant registry",
				limit: 5,
			});
			expect(hits[0]?.path).toBe(
				"packages/utils/lib/feature-flag-registry.ts",
			);
		});

		it("returns nothing for a question with no meaningful word", async () => {
			expect(
				await searchFabricKnowledge({ query: "how is it", limit: 5 }),
			).toEqual([]);
		});

		it("keeps the previous rows when a replacement fails", async () => {
			await expect(
				fabricKnowledgeStore.replace(async (writer) => {
					await writer.deleteAll();
					await writer.insert([
						{ ...ROWS[0], releaseCommit: "commit-b" },
					]);
					throw new Error("count mismatch");
				}),
			).rejects.toThrow("count mismatch");

			expect(await getFabricKnowledgeRelease()).toEqual({
				releaseTag: "v1.2.3",
				releaseCommit: "commit-a",
			});
			expect(await db.fabricKnowledgeChunk.count()).toBe(5);
		});

		it("searches through the GIN index", async () => {
			// Five rows are cheaper to scan, so the planner is told not to.
			const [, plan] = await db.$transaction([
				db.$executeRaw`SET LOCAL enable_seqscan = off`,
				db.$queryRaw<
					Array<{ "QUERY PLAN": string }>
				>`EXPLAIN ${fabricKnowledgeSearchQuery(["feature", "registry"], 5)}`,
			]);
			expect(JSON.stringify(plan)).toContain(
				"fabric_knowledge_chunk_search_idx",
			);
		});
	},
);
