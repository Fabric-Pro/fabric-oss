/**
 * Tests for listContexts pagination behavior.
 *
 * Regression test for Fizzy #1023: the Context tab was silently truncated
 * to 50 rows sorted by createdAt desc, which hid GitHub / Notion / codebase
 * / file contexts on projects whose 50 newest rows were all meeting
 * transcripts. The fix adds a `limit: "none"` escape hatch so the oRPC
 * `list-contexts` procedure can disable pagination for the UI.
 *
 * Run with: pnpm --filter @repo/database test __tests__/list-contexts.test.ts
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type ContextRow = {
	id: string;
	projectId: string;
	type: string;
	createdAt: Date;
};

const findManyMock = vi.fn();
const countMock = vi.fn();
// The preview + length query that replaces each row's body.
const queryRawMock = vi.fn();

vi.mock("../prisma/client", () => ({
	db: {
		projectContext: {
			findMany: (args: unknown) => findManyMock(args),
			count: (args: unknown) => countMock(args),
		},
		$queryRaw: (...args: unknown[]) => queryRawMock(...args),
	},
	Prisma: { sql: vi.fn() },
}));

import { ContextSourcePathError } from "../prisma/queries/projects/context-source-path";
import { listContexts } from "../prisma/queries/projects/contexts";

function seedMixedContexts(total: number): ContextRow[] {
	// First 50 rows (newest by createdAt) are MEETING_TRANSCRIPT, the rest
	// are an even mix of INTEGRATION / FILE / TEXT. This mirrors the Fizzy
	// #1023 repro where a sweep imported 50+ transcripts and pushed older
	// source types out of a paginated window.
	const baseTime = new Date("2026-04-10T00:00:00Z").getTime();
	const otherTypes = ["INTEGRATION", "FILE", "TEXT"] as const;
	const rows: ContextRow[] = [];
	for (let i = 0; i < total; i++) {
		const isTranscript = i < 50;
		const otherType = otherTypes[i % otherTypes.length] ?? "FILE";
		rows.push({
			id: `ctx-${i}`,
			projectId: "proj-1",
			type: isTranscript ? "MEETING_TRANSCRIPT" : otherType,
			// Newer rows first (descending createdAt).
			createdAt: new Date(baseTime - i * 1000),
		});
	}
	return rows;
}

describe("listContexts", () => {
	beforeEach(() => {
		findManyMock.mockReset();
		countMock.mockReset();
		queryRawMock.mockReset();
		queryRawMock.mockResolvedValue([]);
	});

	it('returns every row when limit is "none" (Fizzy #1023 regression)', async () => {
		const all = seedMixedContexts(67);
		findManyMock.mockResolvedValue(all);

		const result = await listContexts({
			projectId: "proj-1",
			excludeLinkedDocuments: true,
			limit: "none",
		});

		// Query must NOT include take/skip when pagination is disabled —
		// otherwise older non-transcript rows fall outside the window.
		expect(findManyMock).toHaveBeenCalledTimes(1);
		const findManyArgs = findManyMock.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		expect(findManyArgs).not.toHaveProperty("take");
		expect(findManyArgs).not.toHaveProperty("skip");
		expect(findManyArgs).toMatchObject({
			where: {
				projectId: "proj-1",
				importedDocuments: { none: {} },
			},
			orderBy: { createdAt: "desc" },
		});

		expect(countMock).not.toHaveBeenCalled();
		expect(result.contexts).toHaveLength(67);
		expect(result.total).toBe(67);
		expect(result.hasMore).toBe(false);

		// Regression assertion: all source types are represented, not just
		// MEETING_TRANSCRIPT. This is the exact failure reported on Fizzy #1023.
		const types = new Set(result.contexts.map((c) => c.type));
		expect(types).toContain("MEETING_TRANSCRIPT");
		expect(types).toContain("INTEGRATION");
		expect(types).toContain("FILE");
		expect(types).toContain("TEXT");
	});

	// Living Memory repository sync (design 2026-09-23 §7.3): the Context tab
	// badges a managed row and hides its Delete from `repositorySyncId`, which
	// reaches it only because this query reads every column but the body. A
	// `select`, or an `omit` wider than `content`, would drop the column
	// without any type error downstream, since the list procedure spreads
	// each row.
	it("omits only the body, so repositorySyncId reaches the Context tab", async () => {
		findManyMock.mockResolvedValue([
			{
				id: "ctx-managed",
				projectId: "proj-1",
				type: "TEXT",
				createdAt: new Date("2026-09-23T00:00:00Z"),
				repositorySyncId: "sync-1",
			},
		]);
		countMock.mockResolvedValue(1);
		queryRawMock.mockResolvedValue([
			{ id: "ctx-managed", preview: "First line", length: 1200 },
		]);

		const result = await listContexts({
			projectId: "proj-1",
			limit: "none",
		});

		const findManyArgs = findManyMock.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		expect(findManyArgs).not.toHaveProperty("select");
		expect(findManyArgs.omit).toEqual({ content: true });
		// Typed: the returned row type carries the column.
		const owner: string | null =
			result.contexts[0]?.repositorySyncId ?? null;
		expect(owner).toBe("sync-1");
		// The body is replaced by a bounded preview and its length.
		expect(result.contexts[0]).not.toHaveProperty("content");
		expect(result.contexts[0]?.contentPreview).toBe("First line");
		expect(result.contexts[0]?.contentLength).toBe(1200);
	});

	it("defaults to 50-row pagination for batching callers", async () => {
		const firstPage = seedMixedContexts(67).slice(0, 50);
		findManyMock.mockResolvedValue(firstPage);
		countMock.mockResolvedValue(67);

		const result = await listContexts({ projectId: "proj-1" });

		expect(findManyMock).toHaveBeenCalledTimes(1);
		const findManyArgs = findManyMock.mock.calls[0]?.[0] as Record<
			string,
			unknown
		>;
		expect(findManyArgs).toMatchObject({
			take: 50,
			skip: 0,
			orderBy: { createdAt: "desc" },
		});
		expect(result.contexts).toHaveLength(50);
		expect(result.total).toBe(67);
		expect(result.hasMore).toBe(true);
	});

	it("reports hasMore=false on the last paginated page", async () => {
		const lastPage = seedMixedContexts(67).slice(50);
		findManyMock.mockResolvedValue(lastPage);
		countMock.mockResolvedValue(67);

		const result = await listContexts({
			projectId: "proj-1",
			limit: 50,
			offset: 50,
		});

		expect(result.contexts).toHaveLength(17);
		expect(result.total).toBe(67);
		expect(result.hasMore).toBe(false);
	});

	// Fizzy #2620: `sourcePathPrefix` narrows the list to synced knowledge
	// files under one folder of the working tree.
	describe("sourcePathPrefix", () => {
		function whereOfOnlyQuery(): Record<string, unknown> {
			expect(findManyMock).toHaveBeenCalledTimes(1);
			const findManyArgs = findManyMock.mock.calls[0]?.[0] as {
				where: Record<string, unknown>;
			};
			expect(countMock).not.toHaveBeenCalled();
			return findManyArgs.where;
		}

		beforeEach(() => {
			findManyMock.mockResolvedValue([]);
			countMock.mockResolvedValue(0);
		});

		it("counts only matching rows when reading a page", async () => {
			countMock.mockResolvedValue(3);
			const result = await listContexts({
				projectId: "proj-1",
				excludeLinkedDocuments: true,
				limit: 2,
				sourcePathPrefix: "./docs/guides",
			});
			expect(countMock).toHaveBeenCalledWith({
				where: findManyMock.mock.calls[0]?.[0].where,
			});
			expect(result).toMatchObject({ total: 3, hasMore: true });
		});

		it("filters a folder as a directory prefix ending in one slash", async () => {
			await listContexts({
				projectId: "proj-1",
				excludeLinkedDocuments: true,
				limit: "none",
				sourcePathPrefix: "./docs/guides",
			});

			expect(whereOfOnlyQuery()).toEqual({
				projectId: "proj-1",
				importedDocuments: { none: {} },
				sourcePath: { startsWith: "docs/guides/" },
			});
		});

		it.each(["", ".", "./"])(
			"selects every synced row for the root spelling %j",
			async (prefix) => {
				await listContexts({
					projectId: "proj-1",
					limit: "none",
					sourcePathPrefix: prefix,
				});

				expect(whereOfOnlyQuery()).toEqual({
					projectId: "proj-1",
					sourcePath: { not: null },
				});
			},
		);

		it("escapes LIKE wildcards so a folder name matches only itself", async () => {
			// Prisma hands a `startsWith` value to `LIKE` unescaped, so `_`
			// would otherwise match any character (`myXdocs/…`).
			await listContexts({
				projectId: "proj-1",
				limit: "none",
				sourcePathPrefix: "my_docs/100%",
			});

			expect(whereOfOnlyQuery()).toMatchObject({
				sourcePath: { startsWith: "my\\_docs/100\\%/" },
			});
		});

		it("adds no path filter when the prefix is absent", async () => {
			await listContexts({ projectId: "proj-1", limit: "none" });

			expect(whereOfOnlyQuery()).not.toHaveProperty("sourcePath");
		});

		it("refuses an invalid prefix before running any query", async () => {
			await expect(
				listContexts({
					projectId: "proj-1",
					limit: "none",
					sourcePathPrefix: "docs/../secrets",
				}),
			).rejects.toBeInstanceOf(ContextSourcePathError);
			expect(findManyMock).not.toHaveBeenCalled();
			expect(countMock).not.toHaveBeenCalled();
		});
	});
});
