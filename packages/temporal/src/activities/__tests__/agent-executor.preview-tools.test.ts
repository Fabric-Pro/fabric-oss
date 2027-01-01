/**
 * A preview of a draft agent has no run that could ask for approval, so
 * `previewAgentTurn` offers only the connected tools that a real run may use
 * without asking. The connected server, the model lookup and the AI SDK stream
 * are stand-ins; the `streamText` request is captured.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const m = vi.hoisted(() => ({
	stream: vi.fn(),
	model: vi.fn(),
	configs: vi.fn(),
	mcp: vi.fn(),
}));
vi.mock("@repo/ai", async (original) => ({
	...(await original<typeof import("@repo/ai")>()),
	streamText: m.stream,
}));
vi.mock("@repo/database", async (original) => ({
	...(await original<typeof import("@repo/database")>()),
	db: { mCPConfig: { findMany: m.configs } },
}));
vi.mock("@repo/mcp", async (original) => ({
	...(await original<typeof import("@repo/mcp")>()),
	getCachedMcpClientForConfig: m.mcp,
}));
vi.mock("../orchestrator/utils/model-selector", () => ({
	getAiModelWithSelection: m.model,
}));

import { previewAgentTurn } from "../agent-execution-core/agent-executor";

/** Previews an agent whose connected server has the named tools. */
async function previewWith(...toolNames: string[]) {
	m.mcp.mockResolvedValue({
		serverName: "example-tools",
		client: {
			tools: async () =>
				Object.fromEntries(
					toolNames.map((name) => [
						name,
						{
							description: name,
							inputSchema: z.object({}),
							execute: vi.fn(),
						},
					]),
				),
		},
	});
	const result = await previewAgentTurn({
		systemPrompt: "Example instructions",
		userMessage: "Create an issue",
		userId: "example-user",
		organizationId: "example-org",
		mcpConfigIds: ["example-config"],
	});
	expect(result).toEqual({ response: "Example answer", success: true });
	return m.stream.mock.calls[0][0];
}

beforeEach(() => {
	vi.clearAllMocks();
	m.configs.mockResolvedValue([
		{ id: "example-config", displayName: "Example tools" },
	]);
	m.model.mockResolvedValue({
		model: { id: "example-model" },
		provider: "openai",
		modelString: "example-model",
	});
	m.stream.mockReturnValue({ text: Promise.resolve("Example answer") });
});

describe("previewAgentTurn with connected tools", () => {
	it("offers only the tools that read, and tells the agent", async () => {
		const request = await previewWith(
			"search_issues",
			"notion-search",
			"create_issue",
			"add_list_item",
			"search_and_replace",
		);

		expect(Object.keys(request.tools)).toEqual([
			"search_issues",
			"notion-search",
		]);
		expect(request.instructions).toMatch(
			/^Example instructions\n\nThis is a preview\./,
		);
	});

	it("runs without tools when every connected tool writes", async () => {
		const request = await previewWith("create_issue");

		expect(request.tools).toBeUndefined();
		expect(request.instructions).toContain("This is a preview.");
	});

	it("keeps the instructions as they are when no tool writes", async () => {
		const request = await previewWith("search_issues");

		expect(request.instructions).toBe("Example instructions");
	});
});
