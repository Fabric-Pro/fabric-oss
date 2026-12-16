import { PROTOTYPE_REWRITE_REPLY } from "./prototype-prompt-parts";

/**
 * Edits to a prototype page as the model returns them (Fizzy #2611), applied
 * all together or not at all: a page with half of its edits would be a version
 * nobody asked for.
 */

export interface PagePatch {
	find: string;
	replace: string;
}

export type ParsedPatchReply =
	| { kind: "patches"; patches: PagePatch[] }
	| { kind: "rewrite" }
	| { kind: "document"; html: string }
	| { kind: "unusable"; reason: string };

export type AppliedPatches =
	| { ok: true; html: string }
	| { ok: false; reason: string };

const BLOCK =
	/<{7} (?:FIND|SEARCH)\r?\n([\s\S]*?)\r?\n={7}\r?\n([\s\S]*?)\r?\n?>{7} REPLACE/g;
const OPENER = /^<{7} /gm;
const MARKER_LINE = /^(?:<{7}|={7}|>{7})/m;

const WHOLE_DOCUMENT = /^(?:<!doctype html|<html[\s>])/i;

export function parsePatchReply(reply: string): ParsedPatchReply {
	const text = reply.trim();
	if (text === PROTOTYPE_REWRITE_REPLY) {
		return { kind: "rewrite" };
	}
	const patches = [...text.matchAll(BLOCK)].map(([, find, replace]) => ({
		find,
		replace,
	}));
	const openers = text.match(OPENER)?.length ?? 0;
	if (openers > 0 && openers !== patches.length) {
		return {
			kind: "unusable",
			reason: "an edit block that does not parse",
		};
	}
	if (patches.length > 0) {
		if (patches.some((patch) => !patch.find.trim())) {
			return { kind: "unusable", reason: "an edit with nothing to find" };
		}
		if (
			patches.some(
				(patch) =>
					MARKER_LINE.test(patch.find) ||
					MARKER_LINE.test(patch.replace),
			)
		) {
			return {
				kind: "unusable",
				reason: "an edit block that does not parse",
			};
		}
		return { kind: "patches", patches };
	}
	if (WHOLE_DOCUMENT.test(text) && /<\/html>\s*$/i.test(text)) {
		return { kind: "document", html: text };
	}
	return { kind: "unusable", reason: "no edit blocks in the reply" };
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Where `find` occurs exactly once, by exact text, then ignoring whitespace differences. */
function uniqueSpan(
	html: string,
	find: string,
): { start: number; end: number } | string {
	const first = html.indexOf(find);
	if (first !== -1) {
		return html.indexOf(find, first + 1) === -1
			? { start: first, end: first + find.length }
			: "an edit whose text occurs more than once";
	}
	const pattern = new RegExp(
		find.trim().split(/\s+/).map(escapeRegExp).join("\\s+"),
		"g",
	);
	const matches = [...html.matchAll(pattern)];
	if (matches.length === 1) {
		const start = matches[0].index ?? 0;
		return { start, end: start + matches[0][0].length };
	}
	return matches.length === 0
		? "an edit whose text is not on the page"
		: "an edit whose text occurs more than once";
}

export function applyPagePatches(
	html: string,
	patches: PagePatch[],
): AppliedPatches {
	let page = html;
	for (const patch of patches) {
		const span = uniqueSpan(page, patch.find);
		if (typeof span === "string") {
			return { ok: false, reason: span };
		}
		page = page.slice(0, span.start) + patch.replace + page.slice(span.end);
	}
	return { ok: true, html: page };
}
