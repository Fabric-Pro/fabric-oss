import { defineFabricTools } from "./fabric-tool-definition";

/**
 * Searches Fabric's public product docs, or the source of its public
 * repository, never a project's own context.
 */
export const FABRIC_SEARCH_DOCS_TOOL_DEFINITION = {
	name: "fabric_search_docs",
	description:
		'Searches Fabric\'s public product docs (how to use Fabric), or with scope "source" its public source code (how Fabric is implemented, where in the code). Returns sections or code with URLs to cite. Never project data.',
	inputSchema: {
		type: "object",
		properties: {
			query: { type: "string", minLength: 1, maxLength: 200 },
			scope: {
				type: "string",
				enum: ["docs", "source"],
				default: "docs",
			},
			limit: {
				type: "integer",
				minimum: 1,
				maximum: 10,
				default: 5,
			},
		},
		required: ["query"],
	},
	annotations: { readOnlyHint: true },
	scope: "projects:read",
} as const;

/** Fabric's public product docs, kept apart from every project's own context. */
export const FABRIC_DOCS_TOOL_DEFINITIONS = defineFabricTools([
	FABRIC_SEARCH_DOCS_TOOL_DEFINITION,
]);

export type FabricDocsToolName =
	(typeof FABRIC_DOCS_TOOL_DEFINITIONS)[number]["name"];
