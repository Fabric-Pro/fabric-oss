/**
 * Refreshes the index of Fabric's own public repository that
 * `fabric_search_docs` searches with `scope: "source"`. Run daily by
 * `fabricKnowledgeRefreshWorkflow`, and at each worker start.
 *
 * FABRIC_SELF_KNOWLEDGE off makes it a no-op. A load of the release already
 * in the table is a no-op too, so a retry or a second run changes nothing. A
 * failure keeps the last good index serving, logs one error that an alert
 * rule can match on `[fabric-knowledge] refresh failed`, and is rethrown so
 * the run shows it: as non-retryable when the file itself cannot load, so
 * the same file is not read again until the next scheduled run. A latest
 * release without the index logs the same error line, since every release
 * attaches one.
 */

import {
	fabricKnowledgeStore,
	isFeatureEnabledOrDefault,
} from "@repo/database";
import { logger } from "@repo/logs";
import { ApplicationFailure } from "@temporalio/common";
import {
	FabricKnowledgeLoadError,
	type FabricKnowledgeLoadResult,
	loadFabricKnowledge,
} from "./lib/fabric-knowledge/loader";
import {
	type FabricKnowledgeSource,
	fabricKnowledgeSource,
	openFabricKnowledge,
} from "./lib/fabric-knowledge/sources";

export type FabricKnowledgeRefreshResult =
	| FabricKnowledgeLoadResult
	| { status: "disabled" }
	| { status: "unavailable"; source: FabricKnowledgeSource };

export async function loadFabricKnowledgeActivity(): Promise<FabricKnowledgeRefreshResult> {
	if (!(await isFeatureEnabledOrDefault("FABRIC_SELF_KNOWLEDGE"))) {
		return { status: "disabled" };
	}
	const source = fabricKnowledgeSource();
	try {
		const stream = await openFabricKnowledge(source);
		if (!stream) {
			// Every release attaches the index, so a release without it means
			// the release job failed: alert on it. A missing bundled file only
			// means the image was built without one.
			if (source === "release") {
				logger.error("[fabric-knowledge] refresh failed", {
					source,
					tag: null,
					reason: "the latest release has no knowledge index",
				});
			}
			return { status: "unavailable", source };
		}
		const result = await loadFabricKnowledge(stream, {
			store: fabricKnowledgeStore,
		});
		logger.info("[fabric-knowledge] refresh done", { source, ...result });
		return result;
	} catch (error) {
		logger.error("[fabric-knowledge] refresh failed", {
			source,
			tag: error instanceof FabricKnowledgeLoadError ? error.tag : null,
			reason: error instanceof Error ? error.message : String(error),
		});
		if (error instanceof FabricKnowledgeLoadError && !error.retryable) {
			throw ApplicationFailure.nonRetryable(
				error.message,
				"FabricKnowledgeInvalidFile",
			);
		}
		throw error;
	}
}
