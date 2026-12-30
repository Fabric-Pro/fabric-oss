import { AI_CALL_PURPOSES } from "@repo/ai/lib/call-purpose";
import { runWithAiCallPurpose } from "@repo/ai/lib/call-purpose-context";
import { getProjectRagSettings } from "@repo/database";
import {
	getCollectionName,
	getDenseVectorName,
	PROJECT_CONTEXTS_BASE_COLLECTION,
} from "../collection-manager";
import { generateQueryEmbedding } from "../embedding/query";
import { qdrantClient } from "../project-contexts/client";
import { withoutConfidentialTranscripts } from "../project-contexts/search-hits";
import type { ProjectRetrievalResult } from "../project-contexts/types";
import type { ContextSelectionActor } from "./contracts";

// Dense only. Text matches have already been handled by the direct read.
// Each selected source gets its own slots within a single batch request.
export async function searchRelated(
	actor: ContextSelectionActor,
	query: string,
	sourceIds: string[],
) {
	if (!sourceIds.length) {
		return [];
	}
	const collection = getCollectionName(
		PROJECT_CONTEXTS_BASE_COLLECTION,
		actor.organizationId,
	);
	// Inspect only this tenant's index. Never provision or upgrade it on a read.
	const info = await qdrantClient.getCollection(collection);
	const vectorName = getDenseVectorName(info.config.params.vectors);
	const settings = await getProjectRagSettings(actor.projectId);
	const result = await runWithAiCallPurpose(
		AI_CALL_PURPOSES.projectRetrievalEmbedding,
		() =>
			generateQueryEmbedding(
				query,
				{
					...actor,
					// An API-key read must not silently bill a member's personal provider.
					organizationOnly: true,
					featureKey: "knowledge-search",
					tags: ["rag-query", "project-context"],
				},
				undefined,
				AbortSignal.timeout(8000),
			),
	);
	if (!result?.embedding.length) {
		return undefined;
	}
	const batches = await qdrantClient.queryBatch(collection, {
		timeout: 5,
		searches: sourceIds.map((id) => ({
			query: result.embedding,
			...(vectorName ? { using: vectorName } : {}),
			limit: 4,
			score_threshold: settings.similarityThreshold,
			with_payload: [
				"projectId",
				"organizationId",
				"contextId",
				"originalContextId",
				"content",
				"conversationBundleId",
			],
			filter: {
				must: [
					{
						key: "organizationId",
						match: { value: actor.organizationId },
					},
					{ key: "projectId", match: { value: actor.projectId } },
					{
						should: ["contextId", "originalContextId"].map(
							(key) => ({ key, match: { value: id } }),
						),
					},
					...["documentId", "parentContextId"].map((key) => ({
						is_empty: { key },
					})),
				],
				must_not: [
					{
						key: "contextType",
						match: { any: ["CODE_FILE", "CODE_FILE_SUMMARY"] },
					},
				],
			},
		})),
	});
	const hits: ProjectRetrievalResult[] = [];
	for (const [index, batch] of batches.entries()) {
		for (const { payload, score } of batch.points) {
			const id = sourceIds[index];
			if (
				!payload ||
				payload.conversationBundleId ||
				payload.projectId !== actor.projectId ||
				payload.organizationId !== actor.organizationId ||
				(payload.originalContextId ?? payload.contextId) !== id ||
				typeof payload.content !== "string"
			) {
				continue;
			}
			hits.push({
				projectId: actor.projectId,
				contextId: id,
				content: payload.content,
				score,
				type: "TEXT",
			});
		}
	}
	return withoutConfidentialTranscripts(hits, actor.projectId);
}
