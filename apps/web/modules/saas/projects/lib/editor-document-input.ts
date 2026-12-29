/** The page, editor, and optimistic saves must address the same cache entry.
 * DocumentVersionHistory requests historical bodies only when opened. */
export function editorDocumentInput(
	id: string,
	projectId: string,
	organizationId: string | null | undefined,
) {
	return { id, projectId, organizationId, includeVersions: false };
}
