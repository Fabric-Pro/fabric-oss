import { hasExtractionLifecycle } from "@repo/api/modules/projects/lib/extraction-lifecycle";
import { classifyConversationPointer } from "@repo/database/src/project-context-presentation";

type Source = Parameters<typeof hasExtractionLifecycle>[0] & {
	extractionStatus?: string | null;
	extractionError?: string | null;
	indexingExcluded?: boolean;
	embeddedAt?: Date | string | null;
	directReadState?: "empty" | "captured" | "crawl" | "too_large" | "inline";
};

// Direct inspection reads extracted text. Search needs a separate indexing
// step. Live integrations can be read without ever leaving PENDING.
export function projectSourceStage(source: Source, stalled: boolean) {
	const status = source.extractionStatus;
	// ProjectContextsList marks empty Notion imports as failed, including
	// rows without a pipeline. Do not offer those rows as live connections.
	if (status === "FAILED") {
		return "sourceUnavailable";
	}
	const live = !hasExtractionLifecycle(source);
	if (source.directReadState && (live || status === "COMPLETED")) {
		if (source.directReadState === "too_large") {
			return "sourceTooLarge";
		}
		if (source.directReadState === "empty") {
			const pointer = classifyConversationPointer(source);
			if (pointer?.kind === "PRIVATE_CHAT") {
				return "sourcePrivate";
			}
			return pointer ? "sourceWaiting" : "sourceEmpty";
		}
		if (source.directReadState === "captured") {
			return "sourceCaptured";
		}
	}
	if (live) {
		return "liveSource";
	}
	if (status !== "COMPLETED") {
		if (stalled) {
			return "sourceStalled";
		}
		if (status === "PENDING") {
			return "sourceQueued";
		}
		if (status === "EXTRACTING") {
			return "sourceExtracting";
		}
		return "sourceUnavailable";
	}
	if (source.indexingExcluded) {
		return "sourceExcluded";
	}
	if (source.extractionError) {
		return "sourceSearchFailed";
	}
	return source.embeddedAt ? "sourceIndexed" : "sourceTextReady";
}

export type ProjectSourceStage = ReturnType<typeof projectSourceStage>;

export function cannotInspect(stage?: ProjectSourceStage) {
	return (
		stage === "sourceTooLarge" ||
		stage === "sourceEmpty" ||
		stage === "sourceWaiting" ||
		stage === "sourcePrivate" ||
		stage === "sourceStalled" ||
		stage === "sourceQueued" ||
		stage === "sourceExtracting" ||
		stage === "sourceUnavailable"
	);
}
