import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	execute: vi.fn(() => new Promise(() => {})), // never settles by default
}));

vi.mock("@repo/mcp", () => ({
	getCachedMcpClientForConfig: vi.fn(async () => ({
		client: {
			tools: async () => ({ fizzy_get_card: { execute: h.execute } }),
		},
		serverName: "Fizzy",
		fromCache: true,
	})),
	invalidateMcpClientCache: vi.fn(),
	isClosedClientRefusedBeforeSend: () => false,
	McpGitLabOriginMismatchError: class extends Error {},
	OAuthAuthorizationRequiredError: class extends Error {},
}));
vi.mock("@temporalio/activity", () => ({ heartbeat: vi.fn() }));
vi.mock("@repo/utils", () => ({ getBaseUrl: () => "http://localhost:3000" }));
vi.mock("@repo/database", () => ({ db: {} }));
vi.mock("@repo/integrations/github", () => ({ executeGitHubTool: vi.fn() }));
vi.mock("@repo/integrations/slack", () => ({ executeSlackTool: vi.fn() }));
vi.mock("../../../letta-memory-activities", () => ({
	cacheToolResult: vi.fn(),
	getCachedToolResult: vi.fn(async () => ({ found: false })),
}));
vi.mock("../../../shared/frame-service", () => ({
	createFirstClassFrame: vi.fn(),
	getFirstClassFrame: vi.fn(),
	listFirstClassFrames: vi.fn(),
	shareFirstClassFrame: vi.fn(),
	updateFirstClassFrame: vi.fn(),
}));
vi.mock("../../../shared/oauth-tool-executors", () => ({
	executeMicrosoftTeamsTool: vi.fn(),
}));

describe("executeMcpTool timeoutMs", () => {
	afterEach(() => {
		vi.useRealTimers();
		h.execute.mockReset();
		h.execute.mockImplementation(() => new Promise(() => {}));
	});

	it("times out a hung MCP call and clears the heartbeat interval (no leak)", async () => {
		vi.useFakeTimers();
		const { executeMcpTool } = await import("../execute-mcp-tool");
		const promise = executeMcpTool({
			toolName: "fizzy_get_card",
			args: { card_number: 1 },
			userId: "u1",
			mcpConfigId: "cfg1",
			timeoutMs: 20_000,
		});
		await vi.advanceTimersByTimeAsync(20_000);
		const res = await promise;
		expect(res.success).toBe(false);
		expect(String((res.output as { error?: string }).error)).toMatch(
			/timed out/i,
		);
		expect(vi.getTimerCount()).toBe(0); // heartbeat interval + race timer both cleared
	});

	it("aborts the underlying tool.execute on timeout (finding 8)", async () => {
		vi.useFakeTimers();
		let captured: AbortSignal | undefined;
		h.execute.mockImplementation((...callArgs: unknown[]) => {
			captured = (
				callArgs[1] as { abortSignal?: AbortSignal } | undefined
			)?.abortSignal;
			return new Promise(() => {}); // never settles
		});
		const { executeMcpTool } = await import("../execute-mcp-tool");
		const promise = executeMcpTool({
			toolName: "fizzy_get_card",
			args: { card_number: 1 },
			userId: "u1",
			mcpConfigId: "cfg1",
			timeoutMs: 20_000,
		});
		await vi.advanceTimersByTimeAsync(20_000);
		await promise;
		expect(captured?.aborted).toBe(true);
	});

	it("is unchanged when no timeoutMs is set (default path)", async () => {
		h.execute.mockResolvedValueOnce({
			content: [
				{
					type: "text",
					text: JSON.stringify({ card_number: 1, title: "X" }),
				},
			],
		});
		const { executeMcpTool } = await import("../execute-mcp-tool");
		const res = await executeMcpTool({
			toolName: "fizzy_get_card",
			args: { card_number: 1 },
			userId: "u1",
			mcpConfigId: "cfg1",
		});
		expect(res.success).toBe(true);
	});

	it("lets caller-owned mode classify a thrown MCP failure without a generic warning", async () => {
		const warn = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);
		h.execute.mockRejectedValueOnce(new Error("network unavailable"));
		const { executeMcpTool } = await import("../execute-mcp-tool");

		const res = await executeMcpTool({
			toolName: "fizzy_get_card",
			args: { card_number: 1 },
			userId: "u1",
			mcpConfigId: "cfg1",
			failureLogging: "caller",
		});

		expect(res).toMatchObject({
			success: false,
			output: { error: "network unavailable" },
		});
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it("lets caller-owned mode classify an MCP isError result without a generic error", async () => {
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		h.execute.mockResolvedValueOnce({
			content: [{ type: "text", text: "HTTP 404 Not Found" }],
			isError: true,
		});
		const { executeMcpTool } = await import("../execute-mcp-tool");

		const res = await executeMcpTool({
			toolName: "fizzy_get_card",
			args: { card_number: 404 },
			userId: "u1",
			mcpConfigId: "cfg1",
			failureLogging: "caller",
		});

		expect(res.success).toBe(false);
		// `content` is kept for the caller to classify; `error` carries the
		// same text as a string for the chat loop and tool card (F42).
		expect(res.output).toEqual({
			content: [{ type: "text", text: "HTTP 404 Not Found" }],
			isError: true,
			error: "HTTP 404 Not Found",
		});
		expect(error).not.toHaveBeenCalled();
		error.mockRestore();
	});

	it("logs the failed tool for default callers without the service response", async () => {
		const error = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		h.execute.mockResolvedValueOnce({
			content: [{ type: "text", text: "HTTP 404 Not Found" }],
			isError: true,
		});
		const { executeMcpTool } = await import("../execute-mcp-tool");

		const res = await executeMcpTool({
			toolName: "fizzy_get_card",
			args: { card_number: 404 },
			userId: "u1",
			mcpConfigId: "cfg1",
		});

		expect(res.success).toBe(false);
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining(
				'MCP tool "fizzy_get_card" reported a failure',
			),
		);
		expect(JSON.stringify(error.mock.calls)).not.toContain(
			"HTTP 404 Not Found",
		);
		error.mockRestore();
	});
});

describe("isFirstPartyFabricTool", () => {
	it("tells Fabric's own tools from a connected server's", async () => {
		const { isFirstPartyFabricTool } = await import("../execute-mcp-tool");
		expect(isFirstPartyFabricTool("fabric_run_pattern")).toBe(true);
		expect(isFirstPartyFabricTool("FABRIC_web_search")).toBe(true);
		expect(isFirstPartyFabricTool("fizzy_get_card")).toBe(false);
	});
});
