/**
 * The project context types the context detail page
 * (`projects/[id]/contexts/[contextId]`) shows: a web link and a meeting
 * transcript. Any other type redirects to the project's Context tab, so a
 * link to that page is useful only for these (Fizzy #2188).
 */
const CONTEXT_TYPES_WITH_DETAIL_PAGE: ReadonlySet<string> = new Set([
	"LINK",
	"MEETING_TRANSCRIPT",
]);

export function hasContextDetailPage(
	contextType: string | null | undefined,
): boolean {
	return (
		contextType !== null &&
		contextType !== undefined &&
		CONTEXT_TYPES_WITH_DETAIL_PAGE.has(contextType)
	);
}
