import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import type { FabricKnowledgeRow, FabricKnowledgeStore } from "@repo/database";
import { describe, expect, it } from "vitest";
import { FabricKnowledgeLoadError, loadFabricKnowledge } from "../loader";

/** An in-memory table whose `replace` commits only when its work resolves. */
function fakeStore(initial: FabricKnowledgeRow[] = []) {
	let rows = [...initial];
	const inserts: number[] = [];
	const store: FabricKnowledgeStore = {
		async loaded() {
			const first = rows[0];
			return first
				? {
						releaseTag: first.releaseTag,
						releaseCommit: first.releaseCommit,
						chunkCount: rows.length,
					}
				: null;
		},
		async replace(work) {
			let pending = [...rows];
			await work({
				async deleteAll() {
					pending = [];
				},
				async insert(batch) {
					inserts.push(batch.length);
					pending.push(...batch);
				},
				async count() {
					return pending.length;
				},
			});
			rows = pending;
		},
	};
	return { store, inserts, rows: () => rows };
}

function manifest(overrides: Record<string, unknown> = {}) {
	return {
		type: "manifest",
		schemaVersion: 1,
		repository: "Fabric-Pro/fabric-oss",
		tag: "v2.0.0",
		commit: "commit-new",
		builtAt: "2026-12-10T00:00:00.000Z",
		fileCount: 1,
		chunkCount: 3,
		excluded: { sensitive: 0, oversize: 0 },
		...overrides,
	};
}

function chunk(i: number) {
	return {
		type: "chunk",
		id: `id-${i}`,
		path: "packages/example/src/loadThings.ts",
		startLine: i * 10 + 1,
		endLine: i * 10 + 10,
		kind: "code",
		title: `loadThing${i}`,
		text: `export function loadThing${i}() {}`,
	};
}

function file(lines: unknown[]): Readable {
	const ndjson = `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
	return Readable.from([gzipSync(ndjson)]);
}

function loadedRows(
	count: number,
	commit = "commit-old",
): FabricKnowledgeRow[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `old-${i}`,
		releaseTag: "v1.0.0",
		releaseCommit: commit,
		path: "README.md",
		startLine: 1,
		endLine: 2,
		kind: "doc",
		title: "Old",
		text: "old",
		searchText: "old",
	}));
}

describe("loadFabricKnowledge", () => {
	it("replaces the table with the release's chunks, with their search text", async () => {
		const { store, rows } = fakeStore(loadedRows(2));

		const result = await loadFabricKnowledge(
			file([manifest(), chunk(0), chunk(1), chunk(2)]),
			{ store },
		);

		expect(result).toEqual({
			status: "loaded",
			tag: "v2.0.0",
			commit: "commit-new",
			chunkCount: 3,
		});
		expect(rows().map((row) => row.id)).toEqual(["id-0", "id-1", "id-2"]);
		expect(rows()[0]).toMatchObject({
			releaseTag: "v2.0.0",
			releaseCommit: "commit-new",
			startLine: 1,
			endLine: 10,
			searchText:
				"load thing0 packages example src load things ts export function load thing0",
		});
	});

	it("inserts in batches", async () => {
		const { store, inserts } = fakeStore();

		await loadFabricKnowledge(
			file([manifest({ chunkCount: 5 }), ...[0, 1, 2, 3, 4].map(chunk)]),
			{ store, batchSize: 2 },
		);

		expect(inserts).toEqual([2, 2, 1]);
	});

	it("does nothing when the release is already loaded", async () => {
		const { store, inserts, rows } = fakeStore(loadedRows(3, "commit-new"));

		const result = await loadFabricKnowledge(
			file([manifest(), chunk(0), chunk(1), chunk(2)]),
			{ store },
		);

		expect(result).toEqual({
			status: "unchanged",
			tag: "v2.0.0",
			commit: "commit-new",
		});
		expect(inserts).toEqual([]);
		expect(rows()[0].id).toBe("old-0");
	});

	it("rolls back when the chunk count differs from the manifest", async () => {
		const { store, rows } = fakeStore(loadedRows(2));

		const error = await loadFabricKnowledge(
			file([manifest({ chunkCount: 4 }), chunk(0), chunk(1), chunk(2)]),
			{ store },
		).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(FabricKnowledgeLoadError);
		expect(error).toMatchObject({
			tag: "v2.0.0",
			message: "the manifest lists 4 chunks but 3 were read",
		});
		expect(rows().map((row) => row.id)).toEqual(["old-0", "old-1"]);
	});

	it("refuses a release with under half the loaded chunks, without touching the table", async () => {
		const { store, inserts, rows } = fakeStore(loadedRows(7));

		await expect(
			loadFabricKnowledge(
				file([manifest(), chunk(0), chunk(1), chunk(2)]),
				{
					store,
				},
			),
		).rejects.toThrow("refused: 3 chunks is under half of the 7 loaded");
		expect(inserts).toEqual([]);
		expect(rows()).toHaveLength(7);
	});

	it("loads a release with exactly half the loaded chunks", async () => {
		const { store } = fakeStore(loadedRows(6));

		await expect(
			loadFabricKnowledge(
				file([manifest(), chunk(0), chunk(1), chunk(2)]),
				{
					store,
				},
			),
		).resolves.toMatchObject({ status: "loaded" });
	});

	it.each([
		["another repository", { repository: "example-org/fabric-oss" }],
		["another schema version", { schemaVersion: 2 }],
		["no chunks", { chunkCount: 0 }],
	])("refuses a manifest from %s", async (_name, overrides) => {
		const { store, rows } = fakeStore(loadedRows(2));

		const error = await loadFabricKnowledge(
			file([manifest(overrides), chunk(0)]),
			{ store },
		).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(FabricKnowledgeLoadError);
		expect(error).toMatchObject({ tag: null });
		expect(String(error)).toContain("the manifest is invalid");
		expect(rows()).toHaveLength(2);
	});

	it("rolls back on an invalid chunk", async () => {
		const { store, rows } = fakeStore(loadedRows(2));

		await expect(
			loadFabricKnowledge(
				file([
					manifest(),
					chunk(0),
					{ ...chunk(1), kind: "binary" },
					chunk(2),
				]),
				{ store },
			),
		).rejects.toThrow("a chunk is invalid: kind");
		expect(rows()[0].id).toBe("old-0");
	});

	it("fails on a file that is not gzip", async () => {
		const { store } = fakeStore();

		await expect(
			loadFabricKnowledge(Readable.from([Buffer.from("not gzip")]), {
				store,
			}),
		).rejects.toBeInstanceOf(FabricKnowledgeLoadError);
	});

	it("fails on an empty file", async () => {
		const { store } = fakeStore();

		await expect(
			loadFabricKnowledge(Readable.from([gzipSync("")]), { store }),
		).rejects.toThrow("the file is empty");
	});
});

/** The load's error, which must be a FabricKnowledgeLoadError. */
async function failure(
	gzipped: Readable,
	store: FabricKnowledgeStore,
): Promise<FabricKnowledgeLoadError> {
	const error = await loadFabricKnowledge(gzipped, { store }).catch(
		(caught: unknown) => caught,
	);
	if (!(error instanceof FabricKnowledgeLoadError)) {
		throw new Error(`expected a FabricKnowledgeLoadError, got ${error}`);
	}
	return error;
}

describe("loadFabricKnowledge limits", () => {
	it.each([
		["text", { text: "x".repeat(8_001) }],
		["title", { title: "x".repeat(501) }],
		["path", { path: "x".repeat(1_001) }],
	])(
		"refuses a chunk whose %s is over its limit",
		async (field, overrides) => {
			const { store, rows } = fakeStore(loadedRows(2));

			const error = await failure(
				file([
					manifest({ chunkCount: 1 }),
					{ ...chunk(0), ...overrides },
				]),
				store,
			);

			expect(error.message).toBe(`a chunk is invalid: ${field}`);
			expect(error.retryable).toBe(false);
			expect(rows()[0].id).toBe("old-0");
		},
	);

	it("accepts a chunk at every limit", async () => {
		const { store } = fakeStore();

		await expect(
			loadFabricKnowledge(
				file([
					manifest({ chunkCount: 1 }),
					{
						...chunk(0),
						text: "x".repeat(8_000),
						title: "x".repeat(500),
						path: "x".repeat(1_000),
					},
				]),
				{ store },
			),
		).resolves.toMatchObject({ status: "loaded" });
	});

	it("refuses a line over 64 KB before it is complete", async () => {
		const { store, inserts } = fakeStore();
		// No newline: the line never ends, so only the size check stops it.
		const endless = gzipSync(
			`${JSON.stringify(manifest())}\n${"x".repeat(65 * 1024)}`,
		);

		const error = await failure(Readable.from([endless]), store);

		expect(error.message).toBe("a line is over the 65536-byte limit");
		expect(error.retryable).toBe(false);
		expect(inserts).toEqual([]);
	});

	it("stops decompressing past 400 MB", async () => {
		const { store } = fakeStore();
		// Blank 4 KB lines: none is too long and none is ever parsed, so only
		// the total cap stops it. One gzip member holds 1 MB; gunzip reads
		// concatenated members as one stream, so 401 of them pass 400 MB.
		const member = gzipSync(`${" ".repeat(4_095)}\n`.repeat(256));
		const bomb = Array.from({ length: 401 }, () => member);

		const error = await failure(Readable.from(bomb), store);

		expect(error.message).toBe(
			"the file is over the 419430400-byte limit uncompressed",
		);
		expect(error.retryable).toBe(false);
	}, 60_000);

	it.each([
		["a bad manifest", [manifest({ schemaVersion: 2 })]],
		["a count mismatch", [manifest({ chunkCount: 2 }), chunk(0)]],
	])("marks %s as not retryable", async (_name, lines) => {
		const { store } = fakeStore();

		expect((await failure(file(lines), store)).retryable).toBe(false);
	});

	it("marks a refusal of a sharp drop as not retryable", async () => {
		const { store } = fakeStore(loadedRows(7));

		const error = await failure(file([manifest(), chunk(0)]), store);

		expect(error.message).toContain("refused");
		expect(error.retryable).toBe(false);
	});

	it("marks a database error as retryable", async () => {
		const { store } = fakeStore();
		const broken: FabricKnowledgeStore = {
			loaded: store.loaded,
			replace: async () => {
				throw new Error("connection terminated");
			},
		};

		const error = await failure(file([manifest(), chunk(0)]), broken);

		expect(error.message).toBe("connection terminated");
		expect(error.retryable).toBe(true);
	});
});
