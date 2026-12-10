import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({
	warn: vi.fn(),
	info: vi.fn(),
	error: vi.fn(),
}));
vi.mock("@repo/logs", () => ({ logger }));

import {
	FABRIC_KNOWLEDGE_MAX_BYTES,
	FABRIC_KNOWLEDGE_RELEASE_URL,
	fabricKnowledgeSource,
	openFabricKnowledge,
} from "../sources";

async function bytesOf(stream: Readable): Promise<Buffer> {
	const pieces: Buffer[] = [];
	for await (const piece of stream) {
		pieces.push(Buffer.from(piece));
	}
	return Buffer.concat(pieces);
}

describe("fabricKnowledgeSource", () => {
	it("is bundled unless the deployment asks for the release", () => {
		expect(fabricKnowledgeSource({})).toBe("bundled");
		expect(
			fabricKnowledgeSource({ FABRIC_KNOWLEDGE_SOURCE: "bundled" }),
		).toBe("bundled");
		expect(
			fabricKnowledgeSource({ FABRIC_KNOWLEDGE_SOURCE: "github" }),
		).toBe("bundled");
		expect(
			fabricKnowledgeSource({ FABRIC_KNOWLEDGE_SOURCE: "release" }),
		).toBe("release");
	});
});

describe("openFabricKnowledge", () => {
	let dir: string;

	beforeEach(async () => {
		vi.clearAllMocks();
		dir = await mkdtemp(join(tmpdir(), "fabric-knowledge-"));
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("reads the bundled file and never fetches", async () => {
		const path = join(dir, "index.ndjson.gz");
		await writeFile(path, "bundled bytes");
		const fetchImpl = vi.fn<typeof fetch>();

		const stream = await openFabricKnowledge("bundled", {
			fetch: fetchImpl,
			env: { FABRIC_KNOWLEDGE_BUNDLED_PATH: path },
		});

		expect(stream && (await bytesOf(stream)).toString()).toBe(
			"bundled bytes",
		);
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("warns and returns null when there is no bundled file", async () => {
		const fetchImpl = vi.fn<typeof fetch>();

		const stream = await openFabricKnowledge("bundled", {
			fetch: fetchImpl,
			env: { FABRIC_KNOWLEDGE_BUNDLED_PATH: join(dir, "missing.gz") },
		});

		expect(stream).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(
			"[fabric-knowledge] no bundled index",
			expect.anything(),
		);
		expect(logger.error).not.toHaveBeenCalled();
		expect(fetchImpl).not.toHaveBeenCalled();
	});

	it("downloads the release asset from the pinned URL", async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("release bytes"));

		const stream = await openFabricKnowledge("release", {
			fetch: fetchImpl,
		});

		expect(fetchImpl).toHaveBeenCalledWith(
			FABRIC_KNOWLEDGE_RELEASE_URL,
			expect.objectContaining({ redirect: "follow" }),
		);
		expect(FABRIC_KNOWLEDGE_RELEASE_URL).toBe(
			"https://github.com/Fabric-Pro/fabric-oss/releases/latest/download/fabric-knowledge.ndjson.gz",
		);
		expect(stream && (await bytesOf(stream)).toString()).toBe(
			"release bytes",
		);
	});

	it("warns, without an error, when no release has the asset yet", async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("Not Found", { status: 404 }));

		const stream = await openFabricKnowledge("release", {
			fetch: fetchImpl,
		});

		expect(stream).toBeNull();
		expect(logger.warn).toHaveBeenCalledWith(
			"[fabric-knowledge] not published yet",
			expect.anything(),
		);
		expect(logger.error).not.toHaveBeenCalled();
	});

	it("fails on any other HTTP error", async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response("busy", { status: 503 }));

		await expect(
			openFabricKnowledge("release", { fetch: fetchImpl }),
		).rejects.toThrow("download failed: HTTP 503");
	});

	it("refuses a download that declares more than the cap", async () => {
		const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
			new Response("small", {
				headers: {
					"content-length": String(FABRIC_KNOWLEDGE_MAX_BYTES + 1),
				},
			}),
		);

		await expect(
			openFabricKnowledge("release", { fetch: fetchImpl }),
		).rejects.toThrow("over the cap");
	});

	it("stops reading a download that grows past the cap", async () => {
		const piece = new Uint8Array(32 * 1024 * 1024);
		let sent = 0;
		const body = new ReadableStream<Uint8Array>({
			pull(controller) {
				sent += 1;
				controller.enqueue(piece);
			},
		});
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValue(new Response(body));

		await expect(
			openFabricKnowledge("release", { fetch: fetchImpl }),
		).rejects.toThrow("over the 104857600-byte cap");
		expect(sent).toBeLessThanOrEqual(5);
	});
});
