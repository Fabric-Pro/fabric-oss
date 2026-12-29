/** The exact result recorded by the tool loop, including its empty-match text. */
export function ragToolResultText(
	owner: "project" | "workspace",
	query: string,
	result: { context: string; chunkCount: number; unavailable?: boolean },
): string {
	// Only new activity results carry this flag. Keep old histories byte-for-byte.
	if (result.unavailable) {
		return `The ${owner} search was unavailable. Tell the user what could not be checked. Do not infer that the information is absent.`;
	}
	return result.context && result.chunkCount > 0
		? result.context
		: `No relevant content found in ${owner === "project" ? "project contexts" : "workspace documents"} for query: "${query}".`;
}
