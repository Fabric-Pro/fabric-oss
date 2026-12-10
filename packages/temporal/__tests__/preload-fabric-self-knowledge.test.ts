/**
 * The Orchestrator preload hands initialization the Fabric product hint only
 * for a turn that runs the iterative loop, where fabric_search_docs is
 * pre-registered, and omits it when the resolver answers nothing (the flag
 * off).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	resolveFabricSelfKnowledgeHint: vi.fn(),
}));

vi.mock("@repo/database", () => {
	// Every model the preload touches reads as empty.
	const emptyModel = {
		findUnique: async () => null,
		findFirst: async () => null,
		findMany: async () => [],
	};
	return {
		db: new Proxy({}, { get: () => emptyModel }),
		loadProjectDatabricksKnowledgeBinding: vi.fn().mockResolvedValue(null),
	};
});

vi.mock("../src/activities/shared/databricks-knowledge", () => ({
	buildDatabricksKnowledgeToolDefinition: vi.fn(),
	databricksKnowledgeToolName: vi.fn(),
	loadAgentDatabricksBindings: vi.fn().mockResolvedValue([]),
	mergeDatabricksBindings: () => [],
}));

vi.mock("@repo/mcp-registry", () => ({
	GITHUB_ACCOUNT: { id: "github", mcps: [] },
	MICROSOFT_TEAMS_ACCOUNT: { id: "teams", mcps: [] },
	getAlwaysEnabledWorkflowGuidance: () => "",
	getGuidanceByServerName: () => undefined,
}));

vi.mock("../src/lib/company-context-chat-access", () => ({
	resolveCompanyContextChatAccess: vi.fn(),
}));
vi.mock("../src/lib/company-context-search", () => ({
	searchCompanyContext: vi.fn(),
}));
vi.mock("@repo/ai", () => ({ tool: (definition: unknown) => definition }));

vi.mock("../src/activities/lib/fabric-self-knowledge", () => ({
	resolveFabricSelfKnowledgeHint: h.resolveFabricSelfKnowledgeHint,
}));

import { preloadResourcesActivity } from "../src/activities/orchestrator/preload/preload-resources";

const BASE = { userId: "user-1", organizationId: "example-org" };
const HINT = "FABRIC PRODUCT:\n- Fabric is the product you run inside.";

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, "log").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	h.resolveFabricSelfKnowledgeHint.mockResolvedValue(HINT);
});

describe("preloadResourcesActivity — Fabric self-knowledge", () => {
	it("resolves the hint with the docs tool available for an iterative-loop turn", async () => {
		const result = await preloadResourcesActivity({
			...BASE,
			projectId: "project-1",
			runsIterativeLoop: true,
		});

		expect(h.resolveFabricSelfKnowledgeHint).toHaveBeenCalledTimes(1);
		expect(h.resolveFabricSelfKnowledgeHint).toHaveBeenCalledWith(
			expect.objectContaining({
				userId: "user-1",
				organizationId: "example-org",
				projectId: "project-1",
				docsToolAvailable: true,
			}),
		);
		expect(result.fabricSelfKnowledge).toEqual({ hint: HINT });
	});

	it.each([
		["absent", {}],
		["false", { runsIterativeLoop: false }],
	])(
		"does not resolve the hint when runsIterativeLoop is %s",
		async (_label, extra) => {
			const result = await preloadResourcesActivity({
				...BASE,
				...extra,
			});

			expect(h.resolveFabricSelfKnowledgeHint).not.toHaveBeenCalled();
			expect(result).not.toHaveProperty("fabricSelfKnowledge");
		},
	);

	it("omits the field when the resolver answers nothing (flag off)", async () => {
		h.resolveFabricSelfKnowledgeHint.mockResolvedValue(null);
		const result = await preloadResourcesActivity({
			...BASE,
			runsIterativeLoop: true,
		});

		expect(h.resolveFabricSelfKnowledgeHint).toHaveBeenCalledTimes(1);
		expect(result).not.toHaveProperty("fabricSelfKnowledge");
	});
});
