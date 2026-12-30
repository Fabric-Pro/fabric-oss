/** Shared import-free extraction lifecycle contract for API and UI callers. */
export {
	CONTEXT_EMBEDDING_RETRY_WINDOW_MS,
	hasExtractionLifecycle,
	withExtractionLifecycleOrSettled,
} from "@repo/database/src/context-extraction-lifecycle";

/** Only a direct upload with no usable extraction can safely replay the initial read.
 * Imports, transcripts and attached documents have their own ingestion workflows. */
export function isEmptyDirectUpload(
	row: {
		type: string;
		metadata: unknown;
		s3Path: string | null;
		indexingExcluded: boolean;
		embeddedAt: Date | string | null;
		qdrantId: string | null;
	} & ({ content: string } | { contentLength: number }),
) {
	const metadata = row.metadata as Record<string, unknown> | null;
	return (
		row.type === "FILE" &&
		!!row.s3Path &&
		("content" in row ? row.content.length : row.contentLength) === 0 &&
		!row.indexingExcluded &&
		!row.embeddedAt &&
		!row.qdrantId &&
		typeof metadata?.uploadedBy === "string" &&
		!metadata.provider &&
		!metadata.targetDocumentId &&
		!metadata.documentTag
	);
}
