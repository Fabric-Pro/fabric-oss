/**
 * The activity and workflow both read legacy sections embedded in acceptance
 * criteria. A heading can start mid-line. Start a whitespace run only at its
 * first character or after a nonempty hash prefix, so a failed match doesn't
 * retry the run at each space.
 */
const NOTES_HEADER =
	/(?:\n?#{1,6}\s*|(?<!\s)\s*)\*{0,2}Notes\s*[/&]\s*Links\*{0,2}\s*\n/i;
export const RELEASE_NOTES_SECTION =
	/(?:\n?#{1,6}\s*|(?<!\s)\s*)\*{0,2}Release Notes\*{0,2}\s*\n([\s\S]*)$/i;

// A release boundary requires a newline, but no trailing header decoration.
// For a plain header, find the whole whitespace run and keep its first newline.
const RELEASE_BOUNDARY =
	/(?:\n#{1,6}\s*|(?<!\s)[^\S\n]*\n\s*)\*{0,2}Release Notes/i;

export function matchNotesLinks(
	ac: string,
): [section: string, body: string] | null {
	const header = NOTES_HEADER.exec(ac);
	if (!header) {
		return null;
	}
	const start = header.index + header[0].length;
	const rest = ac.slice(start);
	const boundary = RELEASE_BOUNDARY.exec(rest);
	const end = boundary
		? start + boundary.index + boundary[0].indexOf("\n")
		: ac.length;
	return [ac.slice(header.index, end), ac.slice(start, end)];
}
