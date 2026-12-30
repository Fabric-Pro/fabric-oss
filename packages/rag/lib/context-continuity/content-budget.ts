import cl100k from "js-tiktoken/ranks/cl100k_base";
import { encodeReferenceText } from "../chunking/tokenizer";
import type { SelectedContextSource } from "./contracts";

// BPE merges are quadratic in the byte length of one pre-tokenized piece.
// Split only at the encoder's own boundaries, so normal prose adjacent to
// long identifiers, punctuation or multilingual runs keeps its normal cost.
const pieces = new RegExp(cl100k.pat_str, "gu");
const MAX_PIECE_BYTES = 64;
// Bound cumulative work too. A full source of near-limit pieces is still
// expensive. Keep counting normal words exactly after this allowance.
const NORMAL_PIECE_BYTES = 24;
const LARGE_PIECE_ALLOWANCE = 1024;
type Part = {
	text: string;
	cost: number;
	tokens: ReturnType<typeof encodeReferenceText> | null;
};

function measure(text: string) {
	const parts: Part[] = [];
	let start = 0;
	let allowance = LARGE_PIECE_ALLOWANCE;
	function ordinary(end: number) {
		if (start === end) {
			return;
		}
		const value = text.slice(start, end);
		const tokens = encodeReferenceText(value);
		parts.push({ text: value, cost: tokens.length, tokens });
	}
	for (const match of text.matchAll(pieces)) {
		const piece = match[0];
		if (piece.length * 3 <= NORMAL_PIECE_BYTES) {
			continue;
		}
		const cost = Buffer.byteLength(piece);
		if (cost <= NORMAL_PIECE_BYTES) {
			continue;
		}
		if (cost <= MAX_PIECE_BYTES && cost <= allowance) {
			allowance -= cost;
			continue;
		}
		ordinary(match.index);
		parts.push({ text: piece, cost, tokens: null });
		start = match.index + piece.length;
	}
	ordinary(text.length);
	return { parts, cost: parts.reduce((n, p) => n + p.cost, 0) };
}

function bytePrefix(text: string, limit: number) {
	let end = 0;
	let used = 0;
	for (const point of text) {
		const size = Buffer.byteLength(point);
		if (used + size > limit) {
			break;
		}
		end += point.length;
		used += size;
	}
	return { text: text.slice(0, end), used };
}

// A packet may need another pass after its JSON size is known. Never
// retain source text or token ids outside this one assembly.
export function createContentBudgetFitter(
	limit: number,
	trim: (source: SelectedContextSource, content: string) => void,
) {
	const cache = new Map<string, ReturnType<typeof measure>>();
	function cachedMeasure(text: string) {
		const hit = cache.get(text);
		if (hit) {
			return hit;
		}
		const result = measure(text);
		cache.set(text, result);
		return result;
	}
	return (sources: SelectedContextSource[]) =>
		fitContentBudget(sources, limit, trim, cachedMeasure);
}

function fitContentBudget(
	sources: SelectedContextSource[],
	limit: number,
	trim: (source: SelectedContextSource, content: string) => void,
	measureSource: typeof measure,
) {
	let remaining = limit;
	let byteFallback = false;
	const ordered = sources
		.map((source) => ({ source, ...measureSource(source.content) }))
		.sort((a, b) => a.cost - b.cost);
	for (const [i, { source, parts }] of ordered.entries()) {
		let available = Math.floor(remaining / (ordered.length - i));
		let end = 0;
		for (const part of parts) {
			if (available === 0) {
				break;
			}
			if (part.cost <= available) {
				byteFallback ||= !part.tokens;
				remaining -= part.cost;
				available -= part.cost;
				end += part.text.length;
				continue;
			}
			const prefix = part.tokens?.prefix(available);
			const clipped = prefix ?? bytePrefix(part.text, available);
			byteFallback ||= !prefix && clipped.used > 0;
			remaining -= clipped.used;
			end += clipped.text.length;
			break;
		}
		if (end < source.content.length) {
			trim(source, source.content.slice(0, end));
		}
	}
	return {
		limit,
		used: limit - remaining,
		encoding: "cl100k_base" as const,
		byteFallback,
	};
}
