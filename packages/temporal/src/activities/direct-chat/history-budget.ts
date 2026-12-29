import {
	DEFAULT_CONTEXT_WINDOW_TOKENS,
	promptSpace,
} from "../lib/chat-context-budget";
export { DEFAULT_CONTEXT_WINDOW_TOKENS };

/** Reserve the omission note and per-message framing inside the prompt share. */
const NOTE_SPACE = 320;
const CUT =
	"[…earlier part of this message omitted to fit the context window]\n";

/**
 * The model's context window. A model picked in the chat's model picker
 * resolves without a catalog window (`modelOverride` skips it), which would
 * put every such turn on the conservative default; look the model up in the
 * catalog by name instead, and fall back only for a model it does not know.
 */
export function resolveContextWindow(
	metadata: {
		contextWindow?: number;
		canonicalName?: string;
		modelString?: string;
	},
	lookupCatalogWindow: (modelId: string) => number | undefined,
): number | undefined {
	if (metadata.contextWindow && metadata.contextWindow > 0) {
		return metadata.contextWindow;
	}
	for (const modelId of [metadata.canonicalName, metadata.modelString]) {
		const window = modelId ? lookupCatalogWindow(modelId) : undefined;
		if (window && window > 0) {
			return window;
		}
	}
	return undefined;
}

export interface HistoryEntry {
	role: string;
	content: string;
}

export interface FittedHistory<T extends HistoryEntry> {
	history: T[];
	/** Oldest entries left out because they did not fit. */
	omittedCount: number;
	/** True when the newest kept entry had to be cut to fit. */
	truncatedNewest: boolean;
}

// Keep the most recent exchanges ahead of optional retrieval and enrichment.
// Reserve at most a quarter of usable space and never more than the transcript.
export function reserveHistory(
	history: readonly HistoryEntry[],
	available: number,
) {
	const cap = Math.min(12_000, Math.max(0, Math.floor(available / 4)));
	let bytes = 0;
	for (let i = history.length - 1; i >= 0 && bytes < cap; i--) {
		bytes += Buffer.byteLength(history[i].content) + 32;
	}
	return Math.min(bytes, cap);
}

export function historyCharBudget(opts: {
	contextWindow?: number;
	fixedPromptChars: number;
}): number {
	const window =
		opts.contextWindow && opts.contextWindow > 0
			? opts.contextWindow
			: DEFAULT_CONTEXT_WINDOW_TOKENS;
	return Math.max(0, promptSpace(window) - opts.fixedPromptChars);
}

/**
 * Keeps the most recent entries that fit the budget, newest first, and
 * drops everything older than the first one that does not — a gap in the
 * middle of a transcript would misrepresent the conversation.
 *
 * Empty entries are skipped outright: a turn that stopped at the step cap
 * before writing anything is saved with no text, and an empty text block is
 * refused by the provider — which would fail every later turn of the thread.
 */
export function fitHistoryToContext<T extends HistoryEntry>(opts: {
	history: T[];
	contextWindow?: number;
	/** Fixed input including the current message and active tool schemas in UTF-8 bytes. */
	fixedPromptChars: number;
}): FittedHistory<T> {
	let budget = historyCharBudget(opts);
	const nonEmpty = opts.history.filter(
		(entry) => entry.content.trim().length > 0,
	);
	const cost = (entry: T) => Buffer.byteLength(entry.content) + 32;
	const sizes = nonEmpty.map(cost);
	if (sizes.reduce((sum, size) => sum + size, 0) > budget) {
		budget = Math.max(0, budget - NOTE_SPACE);
	}
	const kept: T[] = [];
	let used = 0;
	let truncatedNewest = false;

	for (let i = nonEmpty.length - 1; i >= 0; i--) {
		const entry = nonEmpty[i];
		if (used + sizes[i] <= budget) {
			kept.push(entry);
			used += sizes[i];
			continue;
		}
		const tail = budget - Buffer.byteLength(CUT) - 32;
		if (kept.length === 0 && tail > 0) {
			kept.push({
				...entry,
				content:
					CUT +
					Buffer.from(entry.content)
						.subarray(-tail)
						.toString()
						.replace(/^\uFFFD+/, ""),
			});
			truncatedNewest = true;
		}
		break;
	}

	return {
		history: kept.reverse(),
		omittedCount: nonEmpty.length - kept.length,
		truncatedNewest,
	};
}

/**
 * Told to the model when history was left out, so it does not answer as if
 * it remembered the whole conversation.
 */
export function omittedHistoryNote(fitted: {
	omittedCount: number;
	truncatedNewest: boolean;
}): string | null {
	if (fitted.omittedCount === 0 && !fitted.truncatedNewest) {
		return null;
	}
	const parts: string[] = [];
	if (fitted.omittedCount > 0) {
		parts.push(
			`the ${fitted.omittedCount} earliest message${fitted.omittedCount === 1 ? "" : "s"} of this conversation were left out`,
		);
	}
	if (fitted.truncatedNewest) {
		parts.push("the only earlier message still included was shortened");
	}
	return `## Conversation history note:\nTo fit the model's context window, ${parts.join(" and ")}. If the user refers to something you can no longer see, say so and ask them to restate it rather than guessing.`;
}
