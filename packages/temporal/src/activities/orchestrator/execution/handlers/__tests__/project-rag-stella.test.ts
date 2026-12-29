import { beforeEach, expect, it, vi } from "vitest";
import { ProjectRagHandler } from "../project-rag-handler";

const h = vi.hoisted(() => ({
	allowed: vi.fn(),
	check: vi.fn(),
	retrieve: vi.fn(),
}));
vi.mock("../../../../shared/stella-context", () => ({
	canUseProjectSources: h.allowed,
	checkProjectSources: h.check,
}));
vi.mock("../../../../shared/chat-project-access", () => ({
	canReadChatProject: async () => true,
}));
vi.mock("@repo/rag", () => ({
	retrieveProjectContexts: h.retrieve,
	formatContextsForPrompt: (rows: { content: string }[]) =>
		rows.map((r) => r.content).join(" "),
}));
const actor = {
	userId: "example-user",
	organizationId: "example-org",
	projectId: "example-project",
};
const run = () =>
	new ProjectRagHandler().execute({
		input: {
			...actor,
			message: "orders",
			systemPrompt: "",
			variables: {},
			executionMode: "iterative",
			totalSteps: 1,
			stepIndex: 1,
			previousStepResults: [],
			step: {
				id: "example-step",
				description: "Orders",
				type: "api",
				status: "in_progress",
				order: 1,
				app: "project_rag_query",
				inputs: { query: "orders" },
			},
		},
		variables: {},
		toolCalls: [],
		startTime: Date.now(),
	});
beforeEach(() => {
	vi.resetAllMocks();
	h.allowed.mockResolvedValue(true);
	h.retrieve.mockResolvedValue([{ id: "hidden", content: "withdrawn" }]);
});
it("never starts a read without context permission", async () => {
	h.allowed.mockResolvedValue(false);
	expect((await run()).handled).toBe(false);
	expect(h.retrieve).not.toHaveBeenCalled();
});
it("drops evidence if permission changes during the read", async () => {
	h.check.mockResolvedValue({ results: [], denied: true, notes: new Map() });
	const result = await run();
	expect(result.handled).toBe(false);
	expect(JSON.stringify(result)).not.toContain("withdrawn");
});
it("formats only rechecked rows with their own sync notes", async () => {
	const row = {
		id: "visible",
		type: "TEXT",
		content: "current text",
		score: 0.8,
		sourceTitle: "Orders",
	};
	h.retrieve.mockResolvedValue([row, { id: "hidden", content: "withdrawn" }]);
	h.check.mockResolvedValue({
		results: [row],
		notes: new Map([["visible", "Refresh overdue\n"]]),
	});
	const result = await run();
	expect(h.retrieve).toHaveBeenCalledWith(
		expect.objectContaining({
			...actor,
			scopeHydratedContext: true,
			chatSources: true,
		}),
	);
	expect(result.output?.response).toContain("Refresh overdue\ncurrent text");
	expect(JSON.stringify(result)).not.toContain("withdrawn");
});
