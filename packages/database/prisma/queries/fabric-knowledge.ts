/**
 * The index of Fabric's own public repository (`fabric_knowledge_chunk`):
 * searched by `fabric_search_docs` with `scope: "source"`, and replaced whole
 * by the worker's refresh (`loadFabricKnowledge` in @repo/temporal).
 *
 * Public product data shared by every organization. Nothing here takes or
 * returns an organization, project or user.
 */

import { logger } from "@repo/logs";
import { db, Prisma } from "../client";

/**
 * Title, path and text as lowercase words, with every identifier split into
 * its parts: `searchFabricKnowledge`, `SearchFabricKnowledge`,
 * `search_fabric_knowledge` and `search-fabric-knowledge` all become
 * `search fabric knowledge`. Anything that is not a letter or digit separates
 * words, so a path is its directory and file names. Used for both the stored
 * `searchText` and every query, so the two always split alike.
 */
export function fabricKnowledgeSearchText(...parts: string[]): string {
	return parts
		.join(" ")
		.replace(/(\p{Ll}|\p{N})(\p{Lu})/gu, "$1 $2")
		.replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.join(" ");
}

// Question words name no part of the code; "fabric" names the repository
// every chunk is in, so it tells them apart no better than "the".
const STOP_WORDS = new Set(
	"a an and are can do does for from how i implement implemented implementation in is it me my of on or the to use using what when where which who why with you your fabric".split(
		" ",
	),
);

/** The query's split words that can tell chunks apart, each once. */
function queryTerms(query: string): string[] {
	const words = fabricKnowledgeSearchText(query).split(" ");
	return [...new Set(words)].filter(
		(word) => word.length > 1 && !STOP_WORDS.has(word),
	);
}

const EXCERPT_LENGTH = 600;

export interface FabricKnowledgeHit {
	path: string;
	startLine: number;
	endLine: number;
	title: string;
	excerpt: string;
	releaseTag: string;
	releaseCommit: string;
}

// A stem shorter than this would match too many unrelated words as a prefix.
const MIN_PREFIX_LENGTH = 4;
// Chunks by body score whose title and path are scored; ties at the cut stay in.
const HEAD_POOL_RANK = 100;
const HEAD_POOL_MAX = 2_000;
// Best chunks whose full text is ranked to order equal scores.
const TIE_BREAK_POOL = 100;
// One large file must not fill every result.
const MAX_CHUNKS_PER_PATH = 2;

/**
 * `fabricKnowledgeSearchText(title, path)` in SQL, as a tsvector: the words a
 * chunk is named by. Change it with the splitter; the integration test ranks
 * by a camelCase title and a kebab-case path. Built per call, not at import:
 * test suites that mock the client without `Prisma` still import this module.
 */
const headVector = () =>
	Prisma.sql`to_tsvector('simple', regexp_replace(lower(regexp_replace(regexp_replace(c."title" || ' ' || c."path", '([[:lower:][:digit:]])([[:upper:]])', '\\1 \\2', 'g'), '([[:upper:]])([[:upper:]][[:lower:]])', '\\1 \\2', 'g')), '[^[:alnum:]]+', ' ', 'g'))`;

/**
 * The search over `terms` (split, lowercased query words), best first.
 *
 * - Each term matches itself or any word that starts with its English stem,
 *   so "scopes", "resolved" and "indexing" find "scope", "resolve" and
 *   "index". Porter's final "i" ("query" -> "queri") is dropped so the stem
 *   is a prefix of every form of the word ("quer" for query and queries).
 * - Any term may match. A chunk scores the inverse document frequency of each
 *   term it contains, so it ranks by how much of the query it covers, and a
 *   rare term counts for more than a common one. The chunk total is the
 *   planner's estimate, current after each replacement's ANALYZE, and is
 *   counted only for a table never analyzed.
 * - A term in the chunk's title or path scores again: a chunk named for the
 *   query is about it, not one that mentions it.
 * - Equal scores are ordered by ts_rank.
 * - At most two chunks of one file are returned, its best ones.
 *
 * Every lookup is `to_tsvector('simple', "searchText") @@ ...`, the
 * expression of fabric_knowledge_chunk_search_idx; full text is ranked only
 * for the best few chunks.
 */
export function fabricKnowledgeSearchQuery(
	terms: string[],
	limit: number,
): Prisma.Sql {
	return Prisma.sql`
		WITH term AS (
			SELECT i, CASE WHEN length(stem) >= ${MIN_PREFIX_LENGTH}
				THEN '(' || word || ' | ' || stem || ':*)' ELSE word END AS query
			FROM (
				SELECT i, word, regexp_replace(coalesce((ts_lexize('english_stem', word))[1], word), 'i$', '') AS stem
				FROM unnest(${terms}::text[]) WITH ORDINALITY AS u(word, i)
			) s
		),
		q AS (SELECT i, to_tsquery('simple', query) AS tq FROM term),
		hit AS (
			SELECT q.i, m.id FROM q
			CROSS JOIN LATERAL (
				SELECT c.id FROM "fabric_knowledge_chunk" c
				WHERE to_tsvector('simple', c."searchText") @@ q.tq
			) m
		),
		chunks AS (
			SELECT CASE WHEN reltuples >= 1 THEN reltuples::float8
				ELSE (SELECT count(*) FROM "fabric_knowledge_chunk")::float8 END AS n
			FROM pg_class WHERE oid = '"fabric_knowledge_chunk"'::regclass
		),
		weight AS (
			SELECT i, ln(greatest(chunks.n, count(*)) / count(*)) AS w
			FROM hit CROSS JOIN chunks GROUP BY i, chunks.n
		),
		body AS (
			SELECT id, sum(w) AS score, rank() OVER (ORDER BY sum(w) DESC) AS place
			FROM hit JOIN weight USING (i) GROUP BY id
		),
		head AS (
			SELECT b.id, b.score + coalesce(h.score, 0) AS score
			FROM (
				SELECT id, score FROM body WHERE place <= ${HEAD_POOL_RANK}
				ORDER BY score DESC, id LIMIT ${HEAD_POOL_MAX}
			) b
			JOIN "fabric_knowledge_chunk" c USING (id)
			CROSS JOIN LATERAL (
				SELECT sum(weight.w) AS score FROM q JOIN weight USING (i)
				WHERE ${headVector()} @@ q.tq
			) h
			ORDER BY score DESC, b.id LIMIT ${TIE_BREAK_POOL}
		),
		ranked AS (
			SELECT c."path", c."startLine", c."endLine", c."title", c."text",
				c."releaseTag", c."releaseCommit", head.score,
				ts_rank(
					to_tsvector('simple', c."searchText"),
					(SELECT to_tsquery('simple', string_agg(query, ' | ')) FROM term),
					1
				) AS rank
			FROM head JOIN "fabric_knowledge_chunk" c USING (id)
		),
		placed AS (
			SELECT *, row_number() OVER (
				PARTITION BY "path" ORDER BY score DESC, rank DESC, "startLine"
			) AS nth
			FROM ranked
		)
		SELECT "path", "startLine", "endLine", "title",
			left("text", ${EXCERPT_LENGTH}) AS "excerpt",
			"releaseTag", "releaseCommit"
		FROM placed
		WHERE nth <= ${MAX_CHUNKS_PER_PATH}
		ORDER BY score DESC, rank DESC, "path", "startLine"
		LIMIT ${limit}`;
}

/**
 * The chunks that best match `query`, best first (ranking in
 * `fabricKnowledgeSearchQuery`). Empty when the index is not loaded or the
 * query has no meaningful term.
 *
 * The one search entry point, so a vector leg can be fused in here later
 * without changing a caller.
 */
export async function searchFabricKnowledge(input: {
	query: string;
	limit: number;
}): Promise<FabricKnowledgeHit[]> {
	const terms = queryTerms(input.query);
	if (terms.length === 0) {
		return [];
	}
	return db.$queryRaw<FabricKnowledgeHit[]>(
		fabricKnowledgeSearchQuery(terms, input.limit),
	);
}

export interface FabricKnowledgeRelease {
	releaseTag: string;
	releaseCommit: string;
}

/** The release the index describes, or null when it is not loaded. */
export function getFabricKnowledgeRelease(): Promise<FabricKnowledgeRelease | null> {
	return db.fabricKnowledgeChunk.findFirst({
		select: { releaseTag: true, releaseCommit: true },
	});
}

export interface FabricKnowledgeRow {
	id: string;
	releaseTag: string;
	releaseCommit: string;
	path: string;
	startLine: number;
	endLine: number;
	kind: string;
	title: string;
	text: string;
	searchText: string;
}

/** The writes of one replacement, all inside its transaction. */
export interface FabricKnowledgeWriter {
	deleteAll(): Promise<void>;
	insert(rows: FabricKnowledgeRow[]): Promise<void>;
	count(): Promise<number>;
}

export interface FabricKnowledgeStore {
	/** The loaded release and its chunk count, or null when empty. */
	loaded(): Promise<(FabricKnowledgeRelease & { chunkCount: number }) | null>;
	/**
	 * Runs `work` in one transaction: it commits only if `work` resolves, so a
	 * failure anywhere leaves the previous rows in place. After the commit it
	 * analyzes the table, so the next search is planned for the new rows.
	 */
	replace(
		work: (writer: FabricKnowledgeWriter) => Promise<void>,
	): Promise<void>;
}

// A release is about fifty thousand chunks; the whole replacement must fit, and a
// stuck one must not hold the table for long.
const REPLACE_TIMEOUT_MS = 10 * 60_000;

export const fabricKnowledgeStore: FabricKnowledgeStore = {
	async loaded() {
		const release = await getFabricKnowledgeRelease();
		if (!release) {
			return null;
		}
		return {
			...release,
			chunkCount: await db.fabricKnowledgeChunk.count(),
		};
	},
	async replace(work) {
		await db.$transaction(
			(tx) =>
				work({
					async deleteAll() {
						await tx.fabricKnowledgeChunk.deleteMany({});
					},
					async insert(rows) {
						await tx.fabricKnowledgeChunk.createMany({
							data: rows,
						});
					},
					count: () => tx.fabricKnowledgeChunk.count(),
				}),
			{ maxWait: 10_000, timeout: REPLACE_TIMEOUT_MS },
		);
		// Until autovacuum analyzes the new rows, the planner keeps the old
		// statistics; after an empty table those plan the search as a
		// whole-table loop (seconds per search). Analyzed after the commit so
		// the transaction holds its lock no longer; the rows are in place, so a
		// failure here only costs speed until autovacuum runs.
		try {
			await db.$executeRaw`ANALYZE "fabric_knowledge_chunk"`;
		} catch (error) {
			logger.warn("[fabric-knowledge] analyze after replace failed", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	},
};
