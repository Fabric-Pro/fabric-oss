// A bounded first line belongs to the retrieval code. Never scan document
// bodies or model text for source metadata or use a title as a link.
const PREFIX = "Sources consulted: ";
export const SOURCE_LIMIT = 12;
const LABEL_LENGTH = 160;

export function evidenceLabel(value: string, page?: unknown) {
	const title =
		value
			.replace(/https?:\/\/\S+/gi, (url) => {
				try {
					const parsed = new URL(url);
					return parsed.hostname + parsed.pathname;
				} catch {
					return "Web page";
				}
			})
			.replace(/[\p{Cc}\p{Cs}\s<>]+/gu, " ")
			.trim() || "Document";
	const suffix =
		typeof page === "number" && Number.isSafeInteger(page) && page > 0
			? `, page ${page}`
			: "";
	const cap = LABEL_LENGTH - suffix.length;
	return (
		(title.length > cap ? `${title.slice(0, cap - 1)}…` : title) + suffix
	);
}

export function evidenceIndex(labels: string[]) {
	const names = [...new Set(labels.filter(Boolean))].slice(0, SOURCE_LIMIT);
	return names.length ? `${PREFIX}${JSON.stringify(names)}\n` : "";
}

export function readEvidenceIndex(text: string): string[] {
	if (!text.startsWith(PREFIX)) {
		return [];
	}
	const end = text.indexOf("\n");
	if (end < 0 || end > 4200) {
		return [];
	}
	try {
		const labels: unknown = JSON.parse(text.slice(PREFIX.length, end));
		return Array.isArray(labels) &&
			labels.length <= SOURCE_LIMIT &&
			labels.every(
				(value) =>
					typeof value === "string" &&
					value.length > 0 &&
					value.length <= LABEL_LENGTH &&
					!/[\p{Cc}<>]/u.test(value),
			)
			? labels
			: [];
	} catch {
		return [];
	}
}

// Keep the display names on the saved answer, without retaining another copy
// of excerpts, URLs, scores, or private document identifiers.
export function sourceTitles(values: unknown): string[] {
	if (!Array.isArray(values)) {
		return [];
	}
	const names = new Set<string>();
	for (const entry of values.slice(0, SOURCE_LIMIT)) {
		const value =
			typeof entry === "string" ? entry : (entry?.title ?? entry?.name);
		if (typeof value === "string") {
			const title = evidenceLabel(value);
			if (title) {
				names.add(title);
			}
		}
	}
	return [...names];
}

export function evidenceWords(query: string) {
	const words = new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu));
	for (const stop of [
		"the",
		"and",
		"are",
		"what",
		"was",
		"from",
		"how",
		"did",
		"have",
		"for",
		"our",
		"this",
		"with",
		"that",
		"about",
		"should",
		"can",
		"has",
		"been",
		"not",
		"you",
		"why",
		"which",
		"when",
		"does",
		"who",
	]) {
		words.delete(stop);
	}
	return words;
}

// Hybrid retrieval ranks chunks. Within a long chunk prefer the smallest
// span with the most distinct query words. Never count repeats as new hits.
function matchingWindow(text: string, query: string, room: number) {
	const words = evidenceWords(query);
	if (words.size < 2 || words.size > 24) {
		return;
	}
	const last = new Map<string, number>();
	let best: { hit: number; length: number; count: number } | undefined;
	for (const m of text.matchAll(/[\p{L}\p{N}]{3,}/gu)) {
		const word = m[0].toLowerCase();
		if (!words.has(word)) {
			continue;
		}
		last.delete(word);
		last.set(word, m.index);
		const end = m.index + m[0].length;
		for (const [key, start] of last) {
			if (end - start > room) {
				last.delete(key);
				continue;
			}
			if (
				last.size >= 2 &&
				(!best ||
					last.size > best.count ||
					(last.size === best.count && end - start < best.length))
			) {
				best = { hit: start, length: end - start, count: last.size };
			}
			break;
		}
	}
	return best;
}

export function explicitReferences(term: string) {
	return term
		.match(
			/"[^"\n]+"|`[^`\n]+`|“[^”\n]+”|„[^“\n]+“|‘[^’\n]+’|(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])|\b[a-z][a-z0-9]*-\d+\b/giu,
		)
		?.map((ref) => (/^[“„‘']/.test(ref) ? `"${ref.slice(1, -1)}"` : ref))
		?.filter((ref) => !/^(?:utf|gpt|phase|sprint)-\d+$/i.test(ref));
}
function referencePosition(lowered: string, reference: string) {
	const literal = reference.toLowerCase().replace(/^["`]|["`]$/g, "");
	// A quoted issue key still needs a whole-key match.
	const ref = /^[a-z][a-z0-9]*-\d+$/.test(literal)
		? literal
		: reference.toLowerCase();
	if (ref.startsWith('"') || ref.startsWith("`")) {
		return {
			hit: lowered.indexOf(ref.slice(1, -1)),
			length: ref.length - 2,
		};
	}
	for (const ticket of lowered.matchAll(/\b[a-z][a-z0-9]*-\d+\b/g)) {
		if (ticket[0] === ref) {
			return { hit: ticket.index, length: ref.length };
		}
	}
	return { hit: -1, length: ref.length };
}

// A ticket or quoted phrase can occur in both an index and a decision.
// Prefer the occurrence with more distinct question words nearby, never a
// partial key. Ties preserve source order. Keep the anchor's exact offsets.
function rankedReference(
	text: string,
	ref: string,
	query: string,
	room: number,
) {
	const first = referencePosition(text, ref);
	if (first.hit < 0 || first.length >= room || first.length < 2) {
		return first;
	}
	const words = evidenceWords(query.replace(ref, ""));
	for (const word of evidenceWords(ref)) {
		words.delete(word);
	}
	if (!words.size) {
		return first;
	}
	const literal = text.slice(first.hit, first.hit + first.length);
	const ticket = /^[a-z][a-z0-9]*-\d+$/.test(literal);
	const radius = Math.min(160, Math.floor((room - first.length) / 2));
	let best = first.hit;
	let score = -1;
	for (
		let hit = first.hit;
		hit >= 0;
		hit = text.indexOf(literal, hit + literal.length)
	) {
		const end = hit + literal.length;
		if (
			ticket &&
			(/\w/.test(text.charAt(hit - 1)) || /\w/.test(text.charAt(end)))
		) {
			continue;
		}
		const nearby = new Set<string>();
		for (const match of text
			.slice(Math.max(0, hit - Math.min(64, radius)), end + radius)
			.matchAll(/[\p{L}\p{N}]{3,}/gu)) {
			if (words.has(match[0])) {
				nearby.add(match[0]);
			}
		}
		if (nearby.size > score) {
			best = hit;
			score = nearby.size;
			if (score === words.size) {
				break;
			}
		}
	}
	return { hit: best, length: first.length };
}

// A single explicit code symbol, phrase or issue key can break a semantic
// tie. Comparisons retain the hybrid ranking for both sides.
export function discoveryReference(query: string) {
	const refs = explicitReferences(query);
	if (refs?.length !== 1) {
		return undefined;
	}
	const ref = refs[0];
	return {
		literal: ref.replace(/^["`]|["`]$/g, ""),
		matches: (value: string) =>
			referencePosition(value.toLowerCase(), ref).hit >= 0,
	};
}

// Keep a literal match in view when the semantic hit is longer than its
// allocation. No extra model call. Preserve retrieval order and the opening
// excerpt when the query was a paraphrase.
export function discoveryExcerpt(text: string, query: string, limit: number) {
	if (text.length <= limit) {
		return text;
	}
	const room = limit - 2;
	const match = discoveryMatch(text, query, room, "discovery");
	if (!match) {
		return text.slice(0, limit);
	}
	const { hit, length } = match;
	const start = Math.min(
		text.length - room,
		hit - Math.floor((room - length) / 2),
	);
	return start <= 0
		? text.slice(0, limit)
		: `… ${text.slice(start, start + room)}`;
}

// UTF-16 offsets into the original source, without synthetic ellipses.
export function discoveryMatch(
	text: string,
	query: string,
	room: number,
	mode: "discovery" | "focus",
) {
	// Default Unicode lowercasing expands dotted capital I into two code
	// points. Fold it first so literal offsets still address the input.
	const term = query.trim().replaceAll("İ", "I");
	if (term.length < 2 || room < 2) {
		return;
	}
	// A whole question rarely appears verbatim in notes or a diff. Center
	// on a single explicit reference instead. Do not pick a side in comparisons.
	const references = explicitReferences(term);
	const lowered = text.replaceAll("İ", "I").toLowerCase();
	// An explicit selection is evaluated per source. Two compared issues
	// can live in separate sources. Start with the first complete reference
	// in each source and include neighboring references when they fit.
	if (mode === "focus" && references?.length) {
		return references
			.map((ref) =>
				references.length === 1
					? rankedReference(lowered, ref, term, room)
					: referencePosition(lowered, ref),
			)
			.filter(
				(position) =>
					position.hit >= 0 &&
					position.length > 0 &&
					position.length <= room,
			)
			.sort((a, b) => a.hit - b.hit)[0];
	}
	let length = term.length;
	let hit = length <= room ? lowered.indexOf(term.toLowerCase()) : -1;
	if (references?.length === 1 && (hit < 0 || references[0] === term)) {
		({ hit, length } = rankedReference(lowered, references[0], term, room));
	}
	if (hit < 0 && !references?.length) {
		const span = matchingWindow(text, term, room);
		if (span) {
			({ hit, length } = span);
		}
	}
	if (hit < 0 || length < 2 || length > room) {
		return;
	}
	return { hit, length };
}

// Keep provenance apart from the untrusted body. Never parse headings or
// metadata back out of a transcript to decide which source to cite.
export function packDiscovery(
	blocks: {
		sourceId?: string;
		title: string;
		content: string;
		metadata?: string;
	}[],
	budget: number,
	query: string,
) {
	const excerpts: string[] = [];
	const discoveryRanges: { title: string; start: number; end: number }[] = [];
	// Track only packed records. Keep IDs out of the text sent to the model.
	const discoverySourceIds: string[] = [];
	const titles: string[] = [];
	let remaining = budget;
	let limited = false;
	for (const [index, block] of blocks.entries()) {
		const share = Math.floor(
			(remaining - 2 * (blocks.length - index - 1)) /
				(blocks.length - index),
		);
		const header = `### From: ${block.title}\n${block.metadata ?? ""}`;
		const available = share - header.length;
		if (available <= 0 || !block.content.trim()) {
			limited = true;
			continue;
		}
		const excerpt =
			header + discoveryExcerpt(block.content, query, available);
		if (block.content.length > available) {
			limited = true;
		}
		// Offsets into the packed text, never a second copy of a passage.
		// A header inside a document cannot change the attributed source.
		const offset = budget - remaining;
		discoveryRanges.push({
			title: block.title,
			start: offset + header.length,
			end: offset + excerpt.length,
		});
		excerpts.push(excerpt);
		if (block.sourceId) {
			discoverySourceIds.push(block.sourceId);
		}
		titles.push(block.title);
		remaining -= excerpt.length + 2;
	}
	return {
		context: evidenceIndex(titles) + excerpts.join("\n\n"),
		chunkCount: excerpts.length,
		discoveryRanges,
		...(discoverySourceIds.length === excerpts.length && {
			discoverySourceIds,
		}),
		limited,
	};
}
