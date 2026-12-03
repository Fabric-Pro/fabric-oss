// Only real HTML element names count as markup, so Markdown or code text such
// as `List<T>` or `a < b` stays as written.
const HTML_TAG_NAMES =
	"a|b|blockquote|br|code|del|div|em|h[1-6]|hr|i|img|li|mark|ol|p|pre|s|span|strong|sub|sup|table|tbody|td|th|thead|tr|u|ul";
const BLOCK_TAG =
	/<\/?(?:blockquote|br|div|h[1-6]|hr|li|ol|p|pre|table|tbody|td|th|thead|tr|ul)\b[^<>]*>/gi;
const INLINE_TAG = new RegExp(`</?(?:${HTML_TAG_NAMES})\\b[^<>]*>`, "gi");
// The excerpt is a slice of the stored body, so it can end inside a tag.
const TRAILING_PARTIAL_TAG = new RegExp(
	`</?(?:${HTML_TAG_NAMES})\\b[^<>]*$`,
	"i",
);
// ...or start inside one: text up to the first `>` that holds an attribute
// (`name="`) or closes a quoted value.
// A JSON-stored body escapes the quotes, hence the optional backslash.
const LEADING_PARTIAL_TAG = /^[^<>]*(?:[\w:-]=\\?["'][^<>]*|["']\s*\/?)>/;
// A mention chip stored without its visible text shows its label instead.
const EMPTY_MENTION =
	/<span\b[^<>]*\bdata-label=\\?["']([^"'\\]*)\\?["'][^<>]*>\s*<\/span>/gi;

const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

function decodeEntities(value: string): string {
	return value.replace(
		/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
		(entity, code: string) => {
			const lower = code.toLowerCase();
			if (lower.startsWith("#")) {
				const point = lower.startsWith("#x")
					? Number.parseInt(lower.slice(2), 16)
					: Number.parseInt(lower.slice(1), 10);
				return point > 0 && point <= 0x10ffff
					? String.fromCodePoint(point)
					: entity;
			}
			return NAMED_ENTITIES[lower] ?? entity;
		},
	);
}

/**
 * The stored body excerpt as text: HTML elements are removed while their
 * visible text stays (a mention reads `@Name`), and entities are decoded.
 * Markdown and JSON-stored text pass through for the client to tidy.
 */
export function contentSearchSnippet(excerpt: string): string {
	const text = excerpt
		.replace(LEADING_PARTIAL_TAG, "")
		.replace(TRAILING_PARTIAL_TAG, "")
		.replace(EMPTY_MENTION, (_, label: string) => `@${label}`)
		.replace(BLOCK_TAG, "\n")
		.replace(INLINE_TAG, "");
	return decodeEntities(text);
}
