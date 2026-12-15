/**
 * Reads the style tokens a prototype needs out of a project's generated
 * DESIGN_SYSTEM document (Fizzy #2611).
 *
 * The document follows the seeded template: a "Color Palette & Roles" section
 * of `- **Name** (`value`): role` bullets under Primary / Accent / Semantic /
 * Neutral / Surface subsections, and a "Typography Rules" section whose "Font
 * Families" list names the primary stack. Anything the generator could not
 * ground is left as `TBD` or as the template's `<placeholder>`, and is skipped
 * here rather than guessed at.
 */

export const PROTOTYPE_TOKEN_FIELDS = [
	"primary",
	"accent",
	"background",
	"foreground",
	"muted",
	"mutedForeground",
	"border",
	"destructive",
	"success",
	"fontFamily",
] as const;

export type PrototypeTokenField = (typeof PROTOTYPE_TOKEN_FIELDS)[number];

export type PrototypeTokens = Record<PrototypeTokenField, string>;

export type ParsedDesignTokens = Partial<PrototypeTokens>;

const COLOR_VALUE =
	/^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\([\w\s.,%/+-]*\))$/i;

/** A value with no characters that could leave a CSS declaration. */
const SAFE_FONT_STACK = /^[\w\s,"'-]+$/;

const MAX_FONT_STACK_LENGTH = 200;

function sectionBody(markdown: string, heading: RegExp): string | null {
	const lines = markdown.split(/\r?\n/);
	const start = lines.findIndex(
		(line) => /^##\s/.test(line) && heading.test(line),
	);
	if (start === -1) {
		return null;
	}
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => /^##\s/.test(line));
	return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

function isPlaceholder(value: string): boolean {
	const trimmed = value.trim();
	return (
		trimmed === "" ||
		/^tbd\b/i.test(trimmed) ||
		/^n\/?a$/i.test(trimmed) ||
		/^<.*>$/.test(trimmed)
	);
}

function concreteColor(raw: string): string | null {
	const value = raw.trim();
	if (isPlaceholder(value)) {
		return null;
	}
	return COLOR_VALUE.test(value) ? value : null;
}

interface PaletteEntry {
	subsection: string;
	name: string;
	value: string;
}

/**
 * Try the possible ends of the bold name in order. Multiple candidates can
 * open a function before the same closing parenthesis. Reuse that close
 * instead of scanning the rest of the line again for each candidate.
 */
function paletteBullet(line: string): { name: string; value: string } | null {
	const prefix = /^\s*[-*]\s+\*\*(?=.)/.exec(line);
	if (!prefix) {
		return null;
	}
	const nameStart = prefix[0].length;
	const nameEnd = /\*\*\s*\(/g;
	nameEnd.lastIndex = nameStart + 1;
	const valueStart = /`?([^`()]*)(\(|`?\))/y;
	let close = -1;
	for (let end = nameEnd.exec(line); end; end = nameEnd.exec(line)) {
		valueStart.lastIndex = nameEnd.lastIndex;
		const match = valueStart.exec(line);
		if (!match) {
			continue;
		}
		let value = match[1];
		if (match[2] === "(") {
			const open = valueStart.lastIndex - 1;
			if (close < open) {
				close = line.indexOf(")", open + 1);
			}
			if (close === -1) {
				return null;
			}
			if (line[close + 1] !== ")" && !line.startsWith("`)", close + 1)) {
				continue;
			}
			value += line.slice(open, close + 1);
		}
		const name = line.slice(nameStart, end.index);
		// The original single-line name cannot cross a line separator.
		return /^.+$/.test(name) ? { name, value } : null;
	}
	return null;
}

function paletteEntries(body: string): PaletteEntry[] {
	const entries: PaletteEntry[] = [];
	let subsection = "";
	for (const line of body.split(/\r?\n/)) {
		// Keep the final character of a whitespace-only heading, but
		// don't retry a long capture at each leading space.
		const heading = /^###\s+(\S.*|.)$/.exec(line);
		if (heading) {
			subsection = heading[1].toLowerCase();
			continue;
		}
		const bullet = paletteBullet(line);
		if (!bullet) {
			continue;
		}
		const value = concreteColor(bullet.value);
		if (value) {
			entries.push({
				subsection,
				name: bullet.name.toLowerCase(),
				value,
			});
		}
	}
	return entries;
}

function firstMatching(
	entries: PaletteEntry[],
	predicate: (entry: PaletteEntry) => boolean,
): string | undefined {
	return entries.find(predicate)?.value;
}

function parsePalette(body: string): ParsedDesignTokens {
	const entries = paletteEntries(body);
	const inSection = (needle: string) => (entry: PaletteEntry) =>
		entry.subsection.includes(needle);
	const named = (pattern: RegExp) => (entry: PaletteEntry) =>
		pattern.test(entry.name);
	const tokens: ParsedDesignTokens = {
		primary: firstMatching(entries, inSection("primary")),
		accent: firstMatching(entries, inSection("accent")),
		destructive: firstMatching(entries, named(/error|danger|destructive/)),
		success: firstMatching(entries, named(/success/)),
		background: firstMatching(entries, named(/background|surface|canvas/)),
		border: firstMatching(entries, named(/border|divider|stroke|outline/)),
		mutedForeground: firstMatching(
			entries,
			named(/muted|secondary text|subtle|caption/),
		),
		foreground: firstMatching(
			entries,
			(entry) =>
				/text|foreground|ink|body/.test(entry.name) &&
				!/muted|secondary|subtle|caption/.test(entry.name),
		),
		muted: firstMatching(
			entries,
			(entry) =>
				entry.subsection.includes("neutral") &&
				/light|100|50|subtle bg|muted bg/.test(entry.name),
		),
	};
	return Object.fromEntries(
		Object.entries(tokens).filter(([, value]) => value !== undefined),
	);
}

/** An odd quote would leave the rest of the stylesheet inside a string. */
function hasBalancedQuotes(value: string): boolean {
	const count = (quote: string) => value.split(quote).length - 1;
	return count('"') % 2 === 0 && count("'") % 2 === 0;
}

function concreteFontStack(raw: string): string | null {
	const value = raw.replace(/`/g, "").trim();
	if (
		isPlaceholder(value) ||
		value.length > MAX_FONT_STACK_LENGTH ||
		!SAFE_FONT_STACK.test(value) ||
		!hasBalancedQuotes(value)
	) {
		return null;
	}
	return value;
}

function parseFontFamily(body: string): string | undefined {
	for (const line of body.split(/\r?\n/)) {
		const primary = /^\s*[-*]\s+\*\*Primary:?\*\*:?\s*(\S.*|.)$/i.exec(
			line,
		);
		if (primary) {
			const stack = concreteFontStack(primary[1]);
			if (stack) {
				return stack;
			}
		}
	}
	for (const line of body.split(/\r?\n/)) {
		const row = /^\|\s*Body Text\s*\|\s*([^\s|][^|]*|[^|])\|/i.exec(line);
		if (row) {
			const stack = concreteFontStack(row[1]);
			if (stack) {
				return stack;
			}
		}
	}
	return undefined;
}

export function parseDesignDocTokens(markdown: string): ParsedDesignTokens {
	const palette = sectionBody(markdown, /colou?r/i);
	const typography = sectionBody(markdown, /typography|font/i);
	const tokens: ParsedDesignTokens = palette ? parsePalette(palette) : {};
	const fontFamily = typography ? parseFontFamily(typography) : undefined;
	return fontFamily ? { ...tokens, fontFamily } : tokens;
}

/** A design document a prototype can be styled from: a concrete primary colour and font. */
export function isUsableDesignTokens(tokens: ParsedDesignTokens): boolean {
	return Boolean(tokens.primary && tokens.fontFamily);
}
