/**
 * Where the worker reads the Fabric knowledge index from. One loader, two
 * sources:
 *
 *   - `bundled` (the default): the file the worker image was built with, at
 *     a fixed path. Makes no network request, so a self-hosted installation
 *     never calls GitHub.
 *   - `release`: the latest release asset of the public repository, fetched
 *     over HTTPS. Only a hosted deployment that sets
 *     `FABRIC_KNOWLEDGE_SOURCE=release` uses it.
 *
 * The URL is a constant; no setting can point the worker at another host or
 * repository.
 */

import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { logger } from "@repo/logs";

export type FabricKnowledgeSource = "release" | "bundled";

export const FABRIC_KNOWLEDGE_RELEASE_URL =
	"https://github.com/Fabric-Pro/fabric-oss/releases/latest/download/fabric-knowledge.ndjson.gz";

/** Where packages/temporal/Dockerfile puts the release's index. */
const FABRIC_KNOWLEDGE_BUNDLED_PATH =
	"/app/fabric-knowledge/fabric-knowledge.ndjson.gz";

export const FABRIC_KNOWLEDGE_MAX_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 2 * 60_000;

export function fabricKnowledgeSource(
	env: NodeJS.ProcessEnv = process.env,
): FabricKnowledgeSource {
	return env.FABRIC_KNOWLEDGE_SOURCE === "release" ? "release" : "bundled";
}

/** The bundled file's path; the env override exists for tests only. */
function bundledPath(env: NodeJS.ProcessEnv): string {
	return env.FABRIC_KNOWLEDGE_BUNDLED_PATH || FABRIC_KNOWLEDGE_BUNDLED_PATH;
}

async function openBundled(env: NodeJS.ProcessEnv): Promise<Readable | null> {
	// The worker image supplies this index. Web routes importing the activity
	// registry must not trace the workspace to resolve a worker-only path.
	const path = bundledPath(env);
	try {
		await stat(/*turbopackIgnore: true*/ path);
	} catch (error) {
		if (
			error instanceof Error &&
			"code" in error &&
			error.code === "ENOENT"
		) {
			logger.warn("[fabric-knowledge] no bundled index", { path });
			return null;
		}
		throw error;
	}
	return createReadStream(/*turbopackIgnore: true*/ path);
}

/**
 * The release asset, read whole into memory (it is a few MB compressed) so
 * the load's transaction never waits on the network. Over the byte cap, or
 * slower than the timeout, it fails.
 */
async function downloadRelease(
	fetchImpl: typeof fetch,
): Promise<Readable | null> {
	const response = await fetchImpl(FABRIC_KNOWLEDGE_RELEASE_URL, {
		redirect: "follow",
		signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
	});
	if (response.status === 404) {
		await response.body?.cancel();
		logger.warn("[fabric-knowledge] not published yet", {
			url: FABRIC_KNOWLEDGE_RELEASE_URL,
		});
		return null;
	}
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new Error(`download failed: HTTP ${response.status}`);
	}
	const declared = Number(response.headers.get("content-length"));
	if (declared > FABRIC_KNOWLEDGE_MAX_BYTES) {
		await response.body.cancel();
		throw new Error(`download refused: ${declared} bytes is over the cap`);
	}
	const pieces: Uint8Array[] = [];
	let received = 0;
	const reader = response.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		received += value.byteLength;
		if (received > FABRIC_KNOWLEDGE_MAX_BYTES) {
			await reader.cancel();
			throw new Error(
				`download refused: over the ${FABRIC_KNOWLEDGE_MAX_BYTES}-byte cap`,
			);
		}
		pieces.push(value);
	}
	return Readable.from([Buffer.concat(pieces)]);
}

/**
 * The gzipped index from `source`, or null when that source has none yet.
 * `bundled` never touches the network.
 */
export function openFabricKnowledge(
	source: FabricKnowledgeSource,
	deps: { fetch?: typeof fetch; env?: NodeJS.ProcessEnv } = {},
): Promise<Readable | null> {
	switch (source) {
		case "bundled":
			return openBundled(deps.env ?? process.env);
		case "release":
			return downloadRelease(deps.fetch ?? fetch);
		default: {
			const unknown: never = source;
			throw new Error(`unknown source ${String(unknown)}`);
		}
	}
}
