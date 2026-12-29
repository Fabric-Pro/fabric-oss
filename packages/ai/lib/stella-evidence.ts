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

// Keep a literal match in view when the semantic hit is longer than its
// allocation. No extra model call. Preserve retrieval order and the opening
// excerpt when the query was a paraphrase.
export function discoveryExcerpt(text: string, query: string, limit: number) {
	if (text.length <= limit) {
		return text;
	}
	const term = query.trim();
	const room = limit - 2;
	if (term.length < 2 || term.length > room) {
		return text.slice(0, limit);
	}
	const hit = text.toLowerCase().indexOf(term.toLowerCase());
	const start = Math.min(
		text.length - room,
		hit - Math.floor((room - term.length) / 2),
	);
	// A miss or an early hit can put the centered window before the start.
	return start <= 0
		? text.slice(0, limit)
		: `… ${text.slice(start, start + room)}`;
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
		...(discoverySourceIds.length === excerpts.length && {
			discoverySourceIds,
		}),
		limited,
	};
}
