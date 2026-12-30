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
vi.mock("@repo/rag", async () => ({
	retrieveProjectContexts: h.retrieve,
	packContextPassagesForPrompt: (
		await import("@repo/rag/lib/project-contexts/retrieval")
	).packContextPassagesForPrompt,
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
			includeMatchedPassages: true,
		}),
	);
	expect(result.output?.response).toContain("Refresh overdue");
	expect(result.output?.response).toContain("current text");
	expect(JSON.stringify(result)).not.toContain("withdrawn");
});

it("keeps the matched excerpt and sync note without sending the whole source", async () => {
	const row = {
		id: "example-source",
		type: "FILE",
		sourceTitle: "Order contract",
		score: 0.9,
		content: `${"irrelevant detail ".repeat(8000)}Ship on approval.`,
		matchedPassages: [{ content: "Ship on approval.", score: 0.9 }],
	};
	h.retrieve.mockResolvedValue([row]);
	h.check.mockResolvedValue({
		results: [row],
		notes: new Map([[row.id, "Refresh overdue\n"]]),
	});
	const { output } = await run();
	expect(output?.response).toContain("Order contract");
	expect(output?.response).toContain("Ship on approval.");
	expect(output?.response).toContain("Refresh overdue");
	expect(output?.response).not.toContain("irrelevant detail");
	expect(output?.response?.length).toBeLessThanOrEqual(10_000);
});
it("keeps citation metadata aligned when a source header cannot fit", async () => {
	const rows = [
		{
			id: "first",
			type: "TEXT",
			sourceTitle: "First",
			score: 1,
			content: "x".repeat(15000),
		},
		{
			id: "second",
			type: "TEXT",
			sourceTitle: "Second",
			score: 0.9,
			aiInstructions: "q".repeat(14000),
			content: "omitted",
		},
	];
	h.retrieve.mockResolvedValue(rows);
	h.check.mockResolvedValue({ results: rows, notes: new Map() });
	const { output } = await run();
	expect(output?.response?.length).toBeLessThanOrEqual(10_000);
	expect(output?.toolCalls?.[0]?.result).toMatchObject({
		contextCount: 1,
		sources: [{ name: "First" }],
	});
	expect(JSON.stringify(output)).not.toContain("Second");
});
