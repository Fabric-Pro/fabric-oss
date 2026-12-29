import { listAnchorPaths, resolveAnchor } from "@repo/agent-prompts";

export const SECTION_RULES =
	"\nThe supplied text is the entire target section. Replace the original wording directly. Never repeat the input, add a heading or append a second version. For acceptance criteria replace each bullet with a single Given/When/Then check. Keep table headers, row and column counts, and Mermaid fences and diagram types intact.";

export interface SectionRange {
	start: number;
	end: number;
	length: number;
}

// Offsets are relative to the node-entry draft, never to a previous preview.
export function replaceBody(source: string, range: SectionRange, body: string) {
	if (
		source.length !== range.length ||
		!Number.isInteger(range.start) ||
		!Number.isInteger(range.end) ||
		range.start < 0 ||
		range.end <= range.start ||
		range.end > source.length
	) {
		return null;
	}
	return source.slice(0, range.start) + body + source.slice(range.end);
}

// The source already owns the heading. A model may echo it even when
// asked for only the body. Strip exactly one identical first line before
// preview and validation. Other headings must still fail the shape check.
export function sectionBody(
	source: string,
	range: SectionRange,
	text: string,
	streaming = false,
) {
	if (!/^\s*#/.test(text)) {
		return text;
	}
	const prefix = source.slice(0, range.start).trimEnd();
	const heading = prefix.slice(prefix.lastIndexOf("\n") + 1);
	const first = text.replace(/^(?:[ \t]*\r?\n)+/, "");
	const newline = first.indexOf("\n");
	if (newline < 0) {
		// Never flash the beginning of a repeated heading as a second title.
		return streaming && heading.startsWith(first.trimEnd()) ? "" : text;
	}
	return first.slice(0, newline).trimEnd() === heading
		? first.slice(newline + 1).replace(/^(?:[ \t]*\r?\n)+/, "")
		: text;
}

// Only the conservative subset can take this shortcut. Richer structures
// stay with the patch agent and its full preservation instructions.
function structure(body: string) {
	if (
		/story-media\/|!\[|<\/?[a-z]|~~~|^ {0,3}#{1,6}(?:\s|$)|^ {0,3}(?:=+|-+)\s*$/im.test(
			body,
		)
	) {
		return null;
	}
	const shape: string[] = [];
	let inDiagram = false;
	let kind = "";
	let hasBody = false;
	let columns = 0;
	for (const line of body.split("\n")) {
		const row = line.trim();
		if (
			((!inDiagram && row.includes("|")) || row.includes("```")) &&
			/^(?: {4}| {0,3}\t)/.test(line)
		) {
			return null;
		}
		if (row.includes("```")) {
			if (
				inDiagram
					? row !== "```" || !kind || !hasBody
					: row !== "```mermaid"
			) {
				return null;
			}
			inDiagram = !inDiagram;
			hasBody = false;
			kind = "";
			columns = 0;
		} else if (inDiagram) {
			if (!row || row.startsWith("%%")) {
				continue;
			}
			if (kind) {
				hasBody = true;
			} else {
				kind = row;
				shape.push(`mermaid:${kind}`);
			}
		} else if (row.includes("|")) {
			if (
				!row.startsWith("|") ||
				!row.endsWith("|") ||
				row.includes("\\|")
			) {
				return null;
			}
			const width = row.split("|").length - 2;
			if (!columns) {
				shape.push(`header:${row}`);
				columns = width;
			} else if (width !== columns) {
				return null;
			}
			shape.push(/^\|(?:\s*:?-+:?\s*\|)+$/.test(row) ? "divider" : "row");
		} else {
			columns = 0;
		}
	}
	return inDiagram ? null : JSON.stringify(shape);
}

function findSection(source: string, name: string) {
	const paths = listAnchorPaths(source).filter(
		(path) =>
			path
				.split(" > ")
				.at(-1)
				?.replace(/^#+\s+/, "")
				.toLowerCase() === name,
	);
	if (paths.length !== 1) {
		return;
	}
	const anchor = resolveAnchor(source, paths[0]);
	if ("code" in anchor) {
		return;
	}
	return anchor;
}

// Limit evidence only for literal requests for the contents of one section.
// Broader questions may depend on surrounding prose or other sections.
export function sectionEvidence(source: string, request: string) {
	const match =
		/^what does the (scope|acceptance criteria|requirements|brief) section say\?(?: answer in one sentence\.?)?$/i.exec(
			request.trim(),
		);
	if (
		!match ||
		source.includes("\r") ||
		/resolved decisions \(pending integration\)/i.test(source)
	) {
		return;
	}
	const anchor = findSection(source, match[1].toLowerCase());
	if (!anchor) {
		return;
	}
	const lines = source
		.split("\n")
		.slice(anchor.startLine - 1, anchor.endLine);
	if (lines.slice(1).join("\n").trim()) {
		return lines.join("\n");
	}
}

export function planSection(source: string, request: string) {
	if (
		request.length > 180 ||
		source.includes("\r") ||
		/resolved decisions \(pending integration\)/i.test(source)
	) {
		return;
	}
	const match =
		/^(?:please )?(?:(?:can|could|would) you (?:please )?)?(?:improve|tighten|revise|rewrite|edit|refine|clarify|polish|simplify|strengthen|update) (?:(?:the|this|my|our|these) )?(.+?)[.!?]?$/i.exec(
			request.trim(),
		);
	if (!match) {
		return;
	}
	const name = match[1]
		.replace(/ section$/i, "")
		.replace(/^"(.+)"$/, "$1")
		.toLowerCase();
	if (/^(?:document|draft)$/.test(name)) {
		return;
	}
	const anchor = findSection(source, name);
	if (!anchor) {
		return;
	}
	const lines = source.split("\n");
	const raw = lines.slice(anchor.startLine, anchor.endLine).join("\n");
	const body = raw.trimEnd().replace(/^\n+/, "");
	if (!body.trim() || body.length > 12000) {
		return;
	}
	const shape = structure(body);
	if (shape === null) {
		return;
	}
	const start =
		lines.slice(0, anchor.startLine).join("\n").length +
		1 +
		raw.indexOf(body);
	return {
		range: { start, end: start + body.length, length: source.length },
		body,
		heading: lines[anchor.startLine - 1],
		accepts: (candidate: string) =>
			candidate.trim() !== body.trim() &&
			candidate.trim().length >= body.trim().length * 0.5 &&
			structure(candidate) === shape,
	};
}
