import { isStepCount, streamText, tool } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
	fitPlainExchanges,
	fitRetrievedText,
	planningWindow,
	toolFootprint,
} from "../../lib/chat-context-budget";
import { guardToolsAgainstCancellation } from "../turn-cancellation";
import { planToolDiscovery } from "../turn-tool-discovery";

it("sends only active definitions to the SDK, then promotes an allowed tool without executing it", async () => {
	const execute = vi.fn(async () => "image");
	const tools = {
		fabric_generate_image: tool({
			description: "Generate an image",
			inputSchema: z.object({ subject: z.string() }),
			execute,
		}),
		search_fabric_context: tool({
			description: "Search",
			inputSchema: z.object({ query: z.string() }),
		}),
	};
	const plan = planToolDiscovery(
		{ ...tools },
		[],
		true,
		"What is a catalog?",
	);
	if (!plan) {
		throw new Error("Expected discovery");
	}
	const model = new MockLanguageModelV4({
		doStream: async () => ({
			stream: simulateReadableStream({
				chunks: [
					{ type: "stream-start", warnings: [] },
					{
						type: "tool-call",
						toolCallId: "example",
						toolName: "load_chat_tools",
						input: JSON.stringify({
							names: ["fabric_generate_image"],
						}),
					},
					{
						type: "finish",
						finishReason: { unified: "tool-calls", raw: undefined },
						usage: {
							inputTokens: {
								total: 10,
								noCache: 10,
								cacheRead: 0,
								cacheWrite: 0,
							},
							outputTokens: { total: 5, text: 5, reasoning: 0 },
						},
					},
				],
			}),
		}),
	});
	const result = streamText({
		model,
		prompt: "What is a catalog?",
		tools: { ...tools, load_chat_tools: plan.loader },
		prepareStep: () => ({
			activeTools: plan.activeTools() as (
				| keyof typeof tools
				| "load_chat_tools"
			)[],
		}),
		stopWhen: isStepCount(2),
	});
	await result.consumeStream();
	const seen = model.doStreamCalls.map((call) =>
		call.tools?.map((t) => t.name),
	);
	expect(seen[0]).toEqual(["search_fabric_context", "load_chat_tools"]);
	expect(seen[1]).toContain("fabric_generate_image");
	expect(execute).not.toHaveBeenCalled();
	expect(
		planToolDiscovery(tools, [], false, "Draw a picture"),
	).toBeUndefined();
	expect(
		planToolDiscovery(tools, [], true, "Other question")?.activeTools(),
	).not.toContain("fabric_generate_image");
});

it("keeps matching MCP tools and forced artifacts while deferring unrelated oversized schemas", () => {
	const tools = {
		search_orders: { description: "a".repeat(13000) },
		read_calendar: {},
		fabric_create_frame: {},
	};
	const plan = planToolDiscovery(
		tools,
		["search_orders", "read_calendar"],
		false,
		"List orders",
	);
	expect(plan?.activeTools()).toEqual([
		"search_orders",
		"fabric_create_frame",
		"load_chat_tools",
	]);
	expect(toolFootprint(tools)).toBeGreaterThan(13000);
	expect(
		planToolDiscovery(
			{ ...tools, load_chat_tools: {} },
			["search_orders"],
			true,
			"Explain",
		),
	).toBeUndefined();
});
it("limits local overrides without inflating an explicitly smaller window", () => {
	expect(planningWindow("CUSTOM", "alias", "qwen3:4b", 1000000)).toBe(4096);
	expect(planningWindow("CUSTOM", "ollama:example", undefined, 2048)).toBe(
		2048,
	);
	expect(planningWindow("CUSTOM", "alias", undefined, 1000000)).toBe(32000);
	expect(planningWindow("OPENAI_DIRECT", "example", undefined, 128000)).toBe(
		128000,
	);
});
it("shares retrieval space without truncating a short source or damaging Unicode", () => {
	const fitted = fitRetrievedText(
		["short", null, "文".repeat(5000), "history"],
		800,
	);
	expect(fitted[0]).toBe("short");
	expect(fitted[2]).toContain("Excerpt shortened");
	expect(fitted[2]).not.toContain("�");
	expect(fitted[3]).toBe("history");
	expect(Buffer.byteLength(fitted.join(""))).toBeLessThanOrEqual(800);
});
it("preserves image and tool exchanges, and always keeps the current question", () => {
	const question = { role: "user", content: "Why?" };
	const messages = [{ role: "tool", content: [] }, question];
	expect(fitPlainExchanges(messages, 0)).toBe(messages);
	expect(
		fitPlainExchanges([{ role: "assistant", content: "old" }, question], 0),
	).toEqual([question]);
});

it("keeps requested capabilities active in a follow-up with other optional tools", () => {
	const tools = {
		fabric_generate_image: {},
		list_agents: {},
		get_session: {},
		fabric_scrape_url: {},
	};
	expect(
		planToolDiscovery(
			tools,
			[],
			true,
			"Draw a picture of the agents",
		)?.activeTools(),
	).toEqual(["fabric_generate_image", "list_agents", "load_chat_tools"]);
});

it("retains every schema loaded across parallel and sequential requests in the same turn", async () => {
	const plan = planToolDiscovery(
		{ list_agents: {}, get_session: {}, list_connections: {} },
		[],
		true,
		"What is a catalog?",
	);
	if (!plan) {
		throw new Error("Expected discovery");
	}
	const load = (name: string) =>
		plan.loader.execute(
			{ names: [name] },
			{ toolCallId: name, messages: [], context: {} },
		);
	await Promise.all([load("list_agents"), load("get_session")]);
	await load("list_connections");
	expect(plan.activeTools()).toEqual([
		"list_agents",
		"get_session",
		"list_connections",
		"load_chat_tools",
	]);
});

it("keeps an opening assistant greeting when the complete exchange fits", () => {
	const rows = [
		{ role: "assistant", content: "How can I help?" },
		{ role: "user", content: "Hi" },
	];
	expect(fitPlainExchanges(rows, 500, 100)).toBe(rows);
});

it("does not load schemas when a turn was cancelled", async () => {
	const tools: Record<string, unknown> = { list_agents: {} };
	const plan = planToolDiscovery(tools, [], true, "What is a catalog?");
	const controller = new AbortController();
	guardToolsAgainstCancellation(tools, controller.signal);
	controller.abort();
	const loader = tools.load_chat_tools as {
		execute: (input: unknown) => Promise<unknown>;
	};
	await expect(loader.execute({ names: ["list_agents"] })).rejects.toThrow(
		/cancel/i,
	);
	expect(plan?.activeTools()).not.toContain("list_agents");
});

it("ranks specific operations ahead of provider prefixes and defers unrelated writes", async () => {
	const names = [
		...Array.from({ length: 20 }, (_, i) => `github_list_projects_${i}`),
		"github_create_issue",
		"github_listIssues",
		"github_search_issue",
	];
	const writes = new Set(["github_create_issue"]);
	const unavailable = new Set<string>();
	const plan = (request: string) =>
		planToolDiscovery(
			Object.fromEntries(names.map((name) => [name, {}])),
			names,
			false,
			request,
			writes,
			unavailable,
		);
	const read = plan("List open GitHub issues");
	if (!read) {
		throw new Error("Expected discovery");
	}
	expect(read.activeTools()).toHaveLength(5);
	expect(read.activeTools()).toContain("github_listIssues");
	expect(read.activeTools()).toContain("github_search_issue");
	expect(read.activeTools()).not.toContain("github_create_issue");
	expect(plan("Create a GitHub issue")?.activeTools()).toContain(
		"github_create_issue",
	);
	unavailable.add("github_create_issue");
	expect(
		await read.loader.execute(
			{ names: ["github_create_issue"] },
			{ toolCallId: "example", messages: [], context: {} },
		),
	).toEqual({ available: [] });
	expect(read.activeTools()).not.toContain("github_create_issue");
});
