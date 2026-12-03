import { defineFabricTools } from "./fabric-tool-definition";

/** Fabric's public product docs, kept apart from every project's own context. */
export const FABRIC_DOCS_TOOL_DEFINITIONS = defineFabricTools([
	{
		name: "fabric_search_docs",
		description:
			"Searches Fabric's public product docs (how to use Fabric). Returns sections with docs URLs to cite. Never project data.",
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", minLength: 1, maxLength: 200 },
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
	},
]);

export type FabricDocsToolName =
	(typeof FABRIC_DOCS_TOOL_DEFINITIONS)[number]["name"];
