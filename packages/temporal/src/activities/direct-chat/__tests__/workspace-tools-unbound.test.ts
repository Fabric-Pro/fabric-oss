/**
 * The workspace reads are offered only when a workspace is attached
 * (Fizzy #3215). Without one every call failed and spent a turn step.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@repo/ai", () => ({ tool: (definition: unknown) => definition }));
vi.mock("@repo/database", () => ({ db: {} }));
vi.mock("../../lib/get-search-provider", () => ({
	resolveSearchProviderForTenant: async () => null,
}));
vi.mock("../rag-retrieval", () => ({
	retrieveWorkspaceDocumentsActivity: vi.fn(),
}));

import { createBuiltInTools } from "../built-in-tools";

const WORKSPACE_TOOL_IDS = ["workspace_rag_query", "workspace_rag_summarize"];
const base = { userId: "user-example", organizationId: "org-example" };

describe("workspace tools without an attached workspace", () => {
	it.each([{ workspaceIds: undefined }, { workspaceIds: [] }])(
		"are not bound from an explicit tool list (workspaceIds: $workspaceIds)",
		async ({ workspaceIds }) => {
			const tools = await createBuiltInTools({
				...base,
				workspaceIds,
				enabledFabricToolIds: [
					...WORKSPACE_TOOL_IDS,
					"fabric_scrape_url",
				],
			});
			expect(Object.keys(tools)).toEqual(["fabric_scrape_url"]);
		},
	);

	it.each([{ workspaceIds: undefined }, { workspaceIds: [] }])(
		"are not bound as additional tools (workspaceIds: $workspaceIds)",
		async ({ workspaceIds }) => {
			const tools = await createBuiltInTools({
				...base,
				workspaceIds,
				additionalFabricToolIds: WORKSPACE_TOOL_IDS,
			});
			for (const id of WORKSPACE_TOOL_IDS) {
				expect(tools).not.toHaveProperty(id);
			}
		},
	);

	it("are bound once a workspace is attached", async () => {
		const tools = await createBuiltInTools({
			...base,
			workspaceIds: ["workspace-example"],
			enabledFabricToolIds: WORKSPACE_TOOL_IDS,
		});
		expect(Object.keys(tools).sort()).toEqual(WORKSPACE_TOOL_IDS);
	});
});

it("does not offer an unbound project reader even when explicitly requested", async () => {
	const ids = ["project_rag_query"];
	for (const options of [
		{ enabledFabricToolIds: ids },
		{ additionalFabricToolIds: ids },
	]) {
		const tools = await createBuiltInTools({ ...base, ...options });
		expect(tools).not.toHaveProperty("project_rag_query");
	}
	const attached = await createBuiltInTools({
		...base,
		projectId: "project-example",
		enabledFabricToolIds: ids,
	});
	expect(attached).toHaveProperty("project_rag_query");
});

const readProject = vi.hoisted(() =>
	vi.fn(async (..._args: unknown[]) => ({ context: "Notes", chunkCount: 1 })),
);
vi.mock("../../project-metadata", () => ({
	retrieveProjectContextsActivity: readProject,
}));
it("bounds the project read and uses the planning subject only on the first query", async () => {
	const tools = await createBuiltInTools({
		...base,
		projectId: "p",
		enabledFabricToolIds: ["search_fabric_context"],
		additionalFabricToolIds: ["project_rag_query"],
		projectOpeningQuery: "Order pickup",
	});
	const tool = tools.project_rag_query as {
		execute: (args: Record<string, unknown>) => Promise<unknown>;
	};
	await tool.execute({ query: "broad", topK: 500 });
	await tool.execute({ query: "status", topK: 40 });
	expect(readProject.mock.calls.map((call) => call.slice(0, 5))).toEqual(
		["Order pickup", "status"].map((query) => [
			query,
			"p",
			base.userId,
			base.organizationId,
			4,
		]),
	);
});
