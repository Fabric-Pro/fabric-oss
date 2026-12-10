/**
 * Loads a `fabric-knowledge.ndjson.gz` (tooling/fabric-knowledge/README.md)
 * into `fabric_knowledge_chunk`, replacing the release it holds.
 *
 * The table changes only in one transaction that commits after every chunk
 * is written and counted, so any failure leaves the last good index serving.
 * It is left untouched when the file is the release already loaded, and when
 * the new release has under half the chunks of the loaded one (a broken
 * build, not a smaller repository). For an intended shrink of that size, an
 * operator empties the table first (`DELETE FROM fabric_knowledge_chunk;`)
 * and the next refresh loads the release as if none were loaded.
 *
 * A file that cannot load as it is (a bad manifest, a line that is not a
 * valid chunk, a count mismatch, the refusal above, or a size cap) fails as
 * not retryable: the same file fails the same way. Stream and database
 * errors stay retryable.
 */

import type { Readable } from "node:stream";
import { pipeline } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { createGunzip } from "node:zlib";
import {
	type FabricKnowledgeRow,
	type FabricKnowledgeStore,
	fabricKnowledgeSearchText,
} from "@repo/database";
import { z } from "zod";

/** The only repository whose index Fabric loads. */
const FABRIC_KNOWLEDGE_REPOSITORY = "Fabric-Pro/fabric-oss";

/** The builder caps a chunk at 3,000 characters; these leave room, not trust. */
const MAX_DECOMPRESSED_BYTES = 400 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;

const manifestSchema = z.object({
	type: z.literal("manifest"),
	schemaVersion: z.literal(1),
	repository: z.literal(FABRIC_KNOWLEDGE_REPOSITORY),
	tag: z.string().min(1),
	commit: z.string().min(1),
	chunkCount: z.number().int().positive(),
});

const chunkSchema = z.object({
	type: z.literal("chunk"),
	id: z.string().min(1),
	path: z.string().min(1).max(1_000),
	startLine: z.number().int().positive(),
	endLine: z.number().int().positive(),
	kind: z.enum(["code", "doc"]),
	title: z.string().max(500),
	text: z.string().max(8_000),
});

type FabricKnowledgeManifest = z.infer<typeof manifestSchema>;

const DEFAULT_BATCH_SIZE = 1_000;

export type FabricKnowledgeLoadResult =
	| { status: "unchanged"; tag: string; commit: string }
	| { status: "loaded"; tag: string; commit: string; chunkCount: number };

/** The file itself is unusable; loading it again fails the same way. */
class InvalidKnowledgeFile extends Error {}

/**
 * A failed load, with the release tag when the manifest was read, and
 * whether running it again could succeed.
 */
export class FabricKnowledgeLoadError extends Error {
	readonly retryable: boolean;

	constructor(
		readonly tag: string | null,
		cause: unknown,
	) {
		super(cause instanceof Error ? cause.message : String(cause), {
			cause,
		});
		this.name = "FabricKnowledgeLoadError";
		this.retryable = !(cause instanceof InvalidKnowledgeFile);
	}
}

function checkLineSize(line: string): void {
	if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
		throw new InvalidKnowledgeFile(
			`a line is over the ${MAX_LINE_BYTES}-byte limit`,
		);
	}
}

/**
 * The file's non-empty lines, gunzipped. A stream error ends it with that
 * error; more than the decompressed cap, or a line over the line cap, ends it
 * before buffering more.
 */
async function* ndjsonLines(gzipped: Readable): AsyncGenerator<string> {
	const gunzip = createGunzip();
	// `pipeline` destroys the gunzip stream with any source error, which
	// rejects the iteration below.
	pipeline(gzipped, gunzip, () => {});
	const decoder = new StringDecoder("utf8");
	let decompressed = 0;
	let rest = "";
	for await (const piece of gunzip) {
		const bytes: Buffer = piece;
		decompressed += bytes.length;
		if (decompressed > MAX_DECOMPRESSED_BYTES) {
			throw new InvalidKnowledgeFile(
				`the file is over the ${MAX_DECOMPRESSED_BYTES}-byte limit uncompressed`,
			);
		}
		rest += decoder.write(bytes);
		const lines = rest.split("\n");
		rest = lines.pop() ?? "";
		checkLineSize(rest);
		for (const line of lines) {
			checkLineSize(line);
			if (line.trim()) {
				yield line;
			}
		}
	}
	rest += decoder.end();
	checkLineSize(rest);
	if (rest.trim()) {
		yield rest;
	}
}

function parseLine<T>(schema: z.ZodType<T>, line: string, what: string): T {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		throw new InvalidKnowledgeFile(`${what} is not JSON`);
	}
	const parsed = schema.safeParse(value);
	if (!parsed.success) {
		const fields = parsed.error.issues
			.map((issue) => issue.path.join(".") || "(root)")
			.join(", ");
		throw new InvalidKnowledgeFile(`${what} is invalid: ${fields}`);
	}
	return parsed.data;
}

function toRow(
	line: string,
	manifest: FabricKnowledgeManifest,
): FabricKnowledgeRow {
	const { type: _type, ...chunk } = parseLine(chunkSchema, line, "a chunk");
	return {
		...chunk,
		releaseTag: manifest.tag,
		releaseCommit: manifest.commit,
		searchText: fabricKnowledgeSearchText(
			chunk.title,
			chunk.path,
			chunk.text,
		),
	};
}

export async function loadFabricKnowledge(
	gzipped: Readable,
	deps: { store: FabricKnowledgeStore; batchSize?: number },
): Promise<FabricKnowledgeLoadResult> {
	const { store, batchSize = DEFAULT_BATCH_SIZE } = deps;
	const lines = ndjsonLines(gzipped);
	let manifest: FabricKnowledgeManifest | null = null;
	try {
		const first = await lines.next();
		if (first.done) {
			throw new InvalidKnowledgeFile("the file is empty");
		}
		manifest = parseLine(manifestSchema, first.value, "the manifest");
		const { tag, commit, chunkCount } = manifest;

		const loaded = await store.loaded();
		if (loaded?.releaseCommit === commit) {
			return { status: "unchanged", tag, commit };
		}
		if (loaded && chunkCount * 2 < loaded.chunkCount) {
			throw new InvalidKnowledgeFile(
				`refused: ${chunkCount} chunks is under half of the ${loaded.chunkCount} loaded`,
			);
		}

		const release = manifest;
		await store.replace(async (writer) => {
			await writer.deleteAll();
			let batch: FabricKnowledgeRow[] = [];
			for await (const line of lines) {
				batch.push(toRow(line, release));
				if (batch.length >= batchSize) {
					await writer.insert(batch);
					batch = [];
				}
			}
			if (batch.length > 0) {
				await writer.insert(batch);
			}
			const inserted = await writer.count();
			if (inserted !== chunkCount) {
				throw new InvalidKnowledgeFile(
					`the manifest lists ${chunkCount} chunks but ${inserted} were read`,
				);
			}
		});
		return { status: "loaded", tag, commit, chunkCount };
	} catch (error) {
		throw new FabricKnowledgeLoadError(manifest?.tag ?? null, error);
	} finally {
		await lines.return(undefined);
	}
}
