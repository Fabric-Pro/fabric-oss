/** Story descriptions can contain incomplete HTML and Markdown during edits. */
const IMAGE_TAG = /<img\b[^>]*>?/gi;
const ANCHOR_TAG = /<a\b[^>]*>?/gi;
const IMAGE_OUTSIDE_CODE = /(?<!`)<img\b[^>]*>?/gi;

/**
 * Consume an unfinished suffix once and leave it unchanged. As in the
 * original tag matchers, the first ">" closes even a malformed tag.
 */
export function replaceStoryTags(
	text: string,
	kind: "img" | "a" | "img-outside-code",
	replace: (tag: string) => string,
): string {
	const pattern =
		kind === "a"
			? ANCHOR_TAG
			: kind === "img"
				? IMAGE_TAG
				: IMAGE_OUTSIDE_CODE;
	return text.replace(pattern, (tag) =>
		tag.endsWith(">") ? replace(tag) : tag,
	);
}

export function storyImageTags(html: string): string[] {
	const tags = html.match(IMAGE_TAG) ?? [];
	if (tags.at(-1)?.endsWith(">") === false) {
		tags.pop();
	}
	return tags;
}

type ImageSyntax = "standard" | "outside-code" | "no-title";

/**
 * A nested opener before the first ']' would use the same target. On a
 * failed target, keep looking for labels inside it, but skip URL starts in
 * the same run of URL characters — they would fail at the same delimiter.
 */
export function* markdownImages(
	text: string,
	syntax: ImageSyntax = "standard",
) {
	const label =
		syntax === "outside-code" ? /(?<!`)!\[[^\]]*\]?/g : /!\[[^\]]*\]?/g;
	const url = syntax === "outside-code" ? /[^)\s"]+/y : /[^)\s]+/y;
	const tail = syntax === "no-title" ? /\)/y : /(?:\s+"[^"]*")?\)/y;
	let scannedUntil = 0;
	for (let match = label.exec(text); match; match = label.exec(text)) {
		const start = label.lastIndex + 1;
		if (text[label.lastIndex] !== "(" || start < scannedUntil) {
			continue;
		}
		url.lastIndex = start;
		const target = url.exec(text);
		if (!target) {
			continue;
		}
		scannedUntil = url.lastIndex;
		tail.lastIndex = scannedUntil;
		const ending = tail.exec(text);
		if (!ending) {
			continue;
		}
		label.lastIndex = tail.lastIndex;
		yield {
			index: match.index,
			whole: text.slice(match.index, label.lastIndex),
			alt: match[0].slice(2, -1),
			url: target[0],
			tail: ending[0],
		};
	}
}

export function replaceMarkdownImages(
	text: string,
	replace: (whole: string, alt: string, url: string, tail: string) => string,
	syntax: ImageSyntax = "standard",
): string {
	let result = "";
	let cursor = 0;
	for (const { index, whole, alt, url, tail } of markdownImages(
		text,
		syntax,
	)) {
		result += text.slice(cursor, index) + replace(whole, alt, url, tail);
		cursor = index + whole.length;
	}
	return result + text.slice(cursor);
}

/**
 * Locate a trailing "View in Fabric" back-link (HTML anchor or — for Fizzy —
 * markdown-link form). `createStory`/`placeFabricBackLink` write this anchor at
 * the end of the description BEFORE attachments are appended, so a naive
 * end-append lands the images BELOW "View in Fabric" in the rendered card. We
 * splice the `## Attachments` block in just before the back-link instead, so
 * the images sit ABOVE it — matching what the PM push (`buildStoryDescription`)
 * already produces and mirroring `appendAdoAttachmentLinks` in
 * `pull-image-ingest.ts`. Only the back-link's START offset is used.
 *
 * All '<p' starts up to the same '>' have the same following text,
 * as do all '<a' starts. Check each kind once per such interval.
 */
export function storyBackLinkIndex(text: string): number | null {
	const lastParen = text.lastIndexOf(")");
	const markdown = /\[View in Fabric\]\(/i.exec(
		text.slice(0, Math.max(0, lastParen)),
	);
	let first = markdown?.index ?? text.length;
	const suffix = /\s*View in Fabric\s*<\/a>/iy;
	for (const tag of text.matchAll(ANCHOR_TAG)) {
		suffix.lastIndex = tag.index + tag[0].length;
		if (suffix.test(text)) {
			first = Math.min(first, tag.index);
			break;
		}
	}
	const afterParagraph =
		/\s*(<a\b[^>]*>\s*View in Fabric\s*<\/a>|\[View in Fabric\]\()/iy;
	for (const p of text.matchAll(/<p[^>]*>?/gi)) {
		if (p.index >= first) {
			break;
		}
		afterParagraph.lastIndex = p.index + p[0].length;
		const link = afterParagraph.exec(text);
		if (
			link &&
			(link[1].startsWith("<") || afterParagraph.lastIndex <= lastParen)
		) {
			return p.index;
		}
	}
	return first === text.length ? null : first;
}
