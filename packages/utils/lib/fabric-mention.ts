// Shared by the composer and both comment endpoints. A bare mention is
// distinct from no mention, and a question can span several lines.
export function extractFabricMention(content: string): string | null {
	const match = content.match(
		/(?:^|\s)@fabric(?=$|\s|[:,.!?])[:,]?\s*([\s\S]*)$/i,
	);
	return match?.[1]?.trim() ?? null;
}
