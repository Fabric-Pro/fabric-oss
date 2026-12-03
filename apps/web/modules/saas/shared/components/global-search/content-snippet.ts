const LEAD_CHARACTERS = 40;
const SNIPPET_LENGTH = 160;

/** A document type such as `PRD` or `TECHNICAL_SPEC`, as "PRD" or "Technical spec". */
export function sourceTypeLabel(type: string): string {
	if (/^[A-Z]{2,4}$/.test(type)) {
		return type;
	}
	const words = type.toLowerCase().split("_").filter(Boolean).join(" ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Keeps a link's or image's text, then drops paired bold and inline-code
 * marks; underscores stay, as in `__init__`.
 */
function plainInline(value: string): string {
	return value
		.replace(/!?\[([^\]]*)\]\(\s*[^)\s]*(?:\s+"[^"]*")?\s*\)/g, "$1")
		.replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "$1")
		.replace(/`([^`\n]+)`/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * Plain text around the first match, short enough that the match stays inside
 * a two-line result. The excerpt is source text; it is rendered as text only.
 */
export function contentSnippet(excerpt: string, query: string): string {
	// Some documents store their Markdown inside JSON. The excerpt is a slice
	// of it, so it cannot be parsed: drop keys and brackets, decode escapes.
	const prose = /"[\w-]+"\s*:\s*["{[]/.test(excerpt)
		? excerpt
				.replace(/"[\w-]+"\s*:\s*/g, "")
				.replace(/[{}[\]]|(?<!\\)"\s*,?/g, "\n")
				.replace(/\\[nrt]/g, "\n")
				.replace(/\\"/g, '"')
		: excerpt;
	// Documents are Markdown: drop heading and quote marks (some editors store
	// them escaped, as `\##`), then backslash escapes, bold and code marks.
	const text = plainInline(
		prose
			.replace(/^[ \t]*\\?(#{1,6}|>)[ \t]+/gm, "")
			.replace(/\\([\\`*_{}[\]()#+\-.!>|~])/g, "$1"),
	);
	// The query gets the same clean-up, so a query typed with marks still matches.
	const match = text.toLowerCase().indexOf(plainInline(query).toLowerCase());
	const start = match > LEAD_CHARACTERS ? match - LEAD_CHARACTERS : 0;
	const snippet = text.slice(start, start + SNIPPET_LENGTH);
	return `${start > 0 ? "…" : ""}${snippet}${
		start + SNIPPET_LENGTH < text.length ? "…" : ""
	}`;
}
