/**
 * Markdown ↔ simple HTML for PM tools whose description fields are HTML
 * (Azure DevOps, Fizzy, Asana, Monday).
 *
 * Pure string functions with no imports: the story-sync workflow converts
 * descriptions in workflow code, so this module must stay deterministic and
 * free of Node, Prisma or network dependencies.
 */

/** Escape the characters that would otherwise be read as HTML markup. */
export function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

/** Convert inline markdown (links, bold, italic, code) in one line to HTML. */
export function convertInlineMarkdown(text: string): string {
	// Escape HTML special characters first to prevent raw text from being
	// interpreted as HTML tags by the PM tool (e.g. "Array<string>" → "Array&lt;string&gt;")
	return (
		escapeHtml(text)
			.replace(
				/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
				(_m, label: string, url: string) =>
					`<a href="${url.replace(/"/g, "&quot;")}">${label}</a>`,
			)
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/\*([^*]+)\*/g, "<em>$1</em>")
			// The escapeHtml above ran first, so any `<` / `>` inside the
			// backticks is already `&lt;` / `&gt;`.
			.replace(/`([^`]+)`/g, "<code>$1</code>")
	);
}

const HEADING_RE = /^#{1,6}\s+/;
// A list item: indentation (which decides nesting), a `-` / `*` or `1.` /
// `1)` marker, then the item text.
const LIST_ITEM_RE = /^([ \t]*)([-*]|\d{1,9}[.)])[ \t]+(.*)$/;
// Deeper items stay lines of the deepest item instead of opening a list.
const MAX_LIST_DEPTH = 8;

type ListKind = "ul" | "ol";

function indentWidth(whitespace: string): number {
	return whitespace.replace(/\t/g, "    ").length;
}

/** Convert a markdown heading line to an HTML heading tag. */
function headingToHtml(line: string): string {
	const match = line.match(/^(#{1,6})\s+(.*)/);
	if (!match) {
		return `<p>${convertInlineMarkdown(line)}</p>`;
	}
	const level = Math.min(match[1].length, 3); // cap at h3 for PM tools
	return `<h${level}>${convertInlineMarkdown(match[2])}</h${level}>`;
}

/**
 * Convert markdown text to simple HTML for PM tools that use HTML rich text editors.
 *
 * Handles headings, paragraphs (a single newline inside one becomes `<br>`),
 * fenced code blocks, inline links / bold / italic / code, and lists as
 * CommonMark reads them:
 * - an item indented under another item opens a nested list inside it;
 * - a line under an item continues that item: an indented line, or any text
 *   line directly below it (lazy continuation);
 * - items separated by blank lines stay one list, so `1.` … `2.` keep their
 *   numbering when the source spaces them out.
 *
 * This is intentionally a lightweight converter — not a full markdown renderer.
 */
export function markdownToSimpleHtml(markdown: string): string {
	// Extract fenced code blocks (```lang\n…\n```) up front. Their inner blank
	// lines would otherwise split them into separate paragraphs, and the ```
	// fences would ship to the PM card as literal backtick text. Each block
	// becomes a sentinel that is restored to <pre><code> at the very end.
	const codeBlocks: string[] = [];
	const withCodeExtracted = markdown.replace(
		/```[^\n`]*\n([\s\S]*?)```/g,
		(_m, code: string) => {
			codeBlocks.push(
				`<pre><code>${escapeHtml(code.replace(/\n+$/, ""))}</code></pre>`,
			);
			return `\n\nFABRICCODEBLOCK${codeBlocks.length - 1}\n\n`;
		},
	);

	// Fabric stores a hard line break inside a paragraph as a literal `<br>`
	// (e.g. from a pulled Fizzy `<p>a<br>b</p>` — see simpleHtmlToMarkdown).
	// Normalise it back to "\n" BEFORE the line walk + escapeHtml pass, so the
	// paragraph builder re-emits it as `<br>`. Without this, escapeHtml would
	// turn the stored "<br>" into the literal text "&lt;br&gt;" on the PM card.
	const lines = withCodeExtracted.replace(/<br\s*\/?>/gi, "\n").split("\n");

	const parts: string[] = [];
	let paragraph: string[] = [];
	let listHtml = "";
	const openLists: { kind: ListKind; indent: number }[] = [];
	let afterBlankLine = false;

	const flushParagraph = () => {
		if (paragraph.length === 0) {
			return;
		}
		const last = paragraph.length - 1;
		const html = paragraph
			.map((line, i) =>
				convertInlineMarkdown(
					i === 0
						? line.trimStart()
						: i === last
							? line.trimEnd()
							: line,
				),
			)
			.join("<br>");
		parts.push(`<p>${html}</p>`);
		paragraph = [];
	};
	const closeListsDeeperThan = (indent: number) => {
		while (
			openLists.length > 0 &&
			(openLists.at(-1)?.indent ?? 0) > indent
		) {
			listHtml += `</li></${openLists.pop()?.kind}>`;
		}
	};
	const endLists = () => {
		closeListsDeeperThan(-1);
		if (listHtml) {
			parts.push(listHtml);
			listHtml = "";
		}
	};

	for (const line of lines) {
		if (line.trim() === "") {
			flushParagraph();
			afterBlankLine = true;
			continue;
		}
		const followsBlankLine = afterBlankLine;
		afterBlankLine = false;

		const headingCandidate =
			openLists.length === 0 ? line.trimStart() : line;
		if (HEADING_RE.test(headingCandidate)) {
			flushParagraph();
			endLists();
			parts.push(headingToHtml(headingCandidate));
			continue;
		}

		const item = LIST_ITEM_RE.exec(line);
		if (item) {
			flushParagraph();
			const indent = indentWidth(item[1]);
			const kind: ListKind =
				item[2] === "-" || item[2] === "*" ? "ul" : "ol";
			closeListsDeeperThan(indent);
			let current = openLists.at(-1);
			if (current && current.indent === indent && current.kind !== kind) {
				listHtml += `</li></${current.kind}>`;
				openLists.pop();
				current = openLists.at(-1);
			}
			if (current && current.indent === indent) {
				listHtml += "</li><li>";
			} else if (openLists.length >= MAX_LIST_DEPTH) {
				listHtml += "<br>";
			} else {
				listHtml += `<${kind}><li>`;
				openLists.push({ kind, indent });
			}
			listHtml += convertInlineMarkdown(item[3].trimEnd());
			continue;
		}

		// A line under an open item continues it: an indented line, or a text
		// line with no blank line before it (CommonMark lazy continuation —
		// this is also how a pulled `<li>a<br>b</li>` reads back).
		if (
			openLists.length > 0 &&
			(!followsBlankLine || /^[ \t]/.test(line))
		) {
			listHtml += `<br>${convertInlineMarkdown(line.trim())}`;
			continue;
		}

		endLists();
		paragraph.push(line);
	}
	flushParagraph();
	endLists();

	// Restore fenced code blocks. The paragraph builder wrapped each sentinel
	// in a <p> — drop that wrapper so <pre> isn't nested inside <p> (invalid
	// HTML); the second pass catches any sentinel that didn't end up wrapped.
	return parts
		.join("")
		.replace(
			/<p>\s*FABRICCODEBLOCK(\d+)\s*<\/p>/g,
			(_m, i: string) => codeBlocks[Number(i)] ?? "",
		)
		.replace(
			/FABRICCODEBLOCK(\d+)/g,
			(_m, i: string) => codeBlocks[Number(i)] ?? "",
		);
}

const LIST_TAG_RE = /<(\/?)(ul|ol|li)\b[^>]*>/gi;

/**
 * Turn the `<ul>` / `<ol>` / `<li>` tags in pulled HTML into markdown list
 * lines, keeping nesting: an item of a nested list is indented by the marker
 * width of each list around it ("- " is 2, "1. " is 3), which is the shape
 * markdownToSimpleHtml reads back as the same nested list.
 *
 * One linear scan over the list tags; every other tag is left for the
 * caller. Text inside an item is joined onto one line (line breaks become
 * `<br>`, which the caller keeps). An `<li>` outside any list becomes a
 * `- ` item.
 */
export function htmlListsToMarkdown(html: string): string {
	let out = "";
	const lists: { kind: ListKind; count: number }[] = [];
	// The marker of the newest <li>, written once its first text arrives so
	// an item that only wraps a nested list leaves no empty marker behind.
	let pendingMarker: string | null = null;
	let itemHasText = false;
	let cursor = 0;

	const childIndent = () =>
		lists.map((list) => (list.kind === "ol" ? "   " : "  ")).join("");

	const appendText = (raw: string) => {
		if (lists.length === 0 && pendingMarker === null) {
			out += raw;
			return;
		}
		const text = raw.trim().replace(/\s*\n\s*/g, "<br>");
		if (!text) {
			return;
		}
		if (pendingMarker !== null) {
			out += `${pendingMarker}${text}`;
			pendingMarker = null;
		} else if (itemHasText) {
			out += `<br>${text}`;
		} else {
			// Text after a nested list closed, inside the same item.
			out += `\n${childIndent()}${text}`;
		}
		itemHasText = true;
	};

	for (const match of html.matchAll(LIST_TAG_RE)) {
		appendText(html.slice(cursor, match.index));
		cursor = match.index + match[0].length;
		const closing = match[1] === "/";
		const tag = match[2].toLowerCase();

		if (tag === "li") {
			if (closing) {
				continue;
			}
			const list = lists.at(-1);
			const indent = lists
				.slice(0, -1)
				.map((outer) => (outer.kind === "ol" ? "   " : "  "))
				.join("");
			const marker = list?.kind === "ol" ? `${++list.count}.` : "-";
			pendingMarker = `\n${indent}${marker} `;
			itemHasText = false;
			continue;
		}

		pendingMarker = null;
		itemHasText = false;
		if (closing) {
			lists.pop();
			if (lists.length === 0) {
				out += "\n";
			}
		} else {
			if (lists.length === 0) {
				out += "\n";
			}
			lists.push({ kind: tag === "ol" ? "ol" : "ul", count: 0 });
		}
	}
	appendText(html.slice(cursor));
	return out;
}

/**
 * Detect Fabric-authored *markdown* shape — ATX headings, bullet/ordered
 * lists, matched bold, blockquotes, or fenced code. Anchored to line start
 * (bold requires a matched `**…**` pair) so pulled PM-tool HTML — which uses
 * `<p>`/`<ul>`/`<strong>`, never line-leading markdown — returns false and is
 * preserved byte-for-byte instead of being escaped by `markdownToSimpleHtml`.
 */
export function hasMarkdownMarkers(content: string): boolean {
	if (!content) {
		return false;
	}
	return (
		/^#{1,6}\s+\S/m.test(content) ||
		/^[-*+]\s+\S/m.test(content) ||
		/^\d+\.\s+\S/m.test(content) ||
		/\*\*[^*\n]+\*\*/.test(content) ||
		/^>\s+\S/m.test(content) ||
		/```/.test(content)
	);
}

/**
 * Detect whether a body is HTML (vs markdown). `table`/`img` are intentionally
 * NOT in the tag list (AI templates embed `<table>` / `<img>` inline-code
 * samples that must not be treated as real HTML).
 */
export function looksLikeHtmlBody(content: string): boolean {
	return /<(?:div|p|br|hr|ul|ol|li|h[1-6]|blockquote|a|strong|em)\b[^>]*>/i.test(
		content,
	);
}
