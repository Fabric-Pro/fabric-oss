import { AiUsageLimitExceededError } from "@repo/payments/lib/ai-usage-limit-error";
import { isStepCount, streamText, type ToolSet, tool } from "ai";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { toolFailure } from "../../shared/tool-failure";
import { throwIfTurnCancelled } from "../turn-cancellation";
import { createTurnToolPolicy } from "../turn-tool-policy";

it.each([
	{ isError: true },
	{ success: false },
	{ error: { code: 503 } },
	{ authorityRequired: true },
	{ unavailable: true },
	{ error: "Permission denied" },
])("recognizes a failed tool envelope %j", (output) => {
	expect(toolFailure(output)).toBeTruthy();
});
it.each([
	null,
	"ok",
	{ error: null, results: [] },
	{ data: { error: "example" } },
	{ coverage: { unavailable: true }, items: [1] },
])("retains valid and partial results %j", (output) => {
	expect(toolFailure(output)).toBeUndefined();
});

it("claims a write before parallel execution while allowing other distinct writes", async () => {
	const policy = createTurnToolPolicy(false);
	const send = vi.fn(async () => ({ id: "example" }));
	const post = policy.protectMcp("post", "WRITE", send);
	const [first, second] = await Promise.all([
		post({ body: { title: "A", text: "Hello" } }),
		post({ body: { text: "Hello", title: "A" } }),
	]);
	expect(first).toEqual({ id: "example" });
	expect(second).toMatchObject({
		error: expect.stringContaining("Duplicate"),
	});
	await post({ body: { text: "Hello", title: "A" } });
	await post({ body: { text: "Hello", title: "B" } });
	expect(send).toHaveBeenCalledTimes(2);
	expect(policy.writes.has("post")).toBe(true);
});

it("does not reissue a change on an activity retry, but still allows verification", async () => {
	const policy = createTurnToolPolicy(true);
	const run = vi.fn(async () => "verified");
	expect(await policy.protectMcp("post", "WRITE", run)({})).toMatchObject({
		error: expect.stringContaining("Check the destination"),
	});
	expect(await policy.protectMcp("list", "READ", run)({})).toBe("verified");
	expect(run).toHaveBeenCalledTimes(1);
});

it("stops a late dispatch after a timeout and does not leak thrown diagnostics", async () => {
	const policy = createTurnToolPolicy(false);
	const run = vi.fn();
	const post = policy.protectMcp(
		"post",
		"WRITE",
		async (_, { abortSignal }, abort) => {
			abort();
			throwIfTurnCancelled(abortSignal);
			return run();
		},
	);
	expect(await post({})).toMatchObject({
		error: expect.stringContaining("could not be confirmed"),
	});
	expect(run).not.toHaveBeenCalled();
	const read = policy.protectMcp("list", "READ", async () => {
		throw new Error("private detail");
	});
	expect(JSON.stringify(await read({}))).not.toContain("private detail");
	expect(policy.unavailable).toEqual(new Set(["post", "list"]));
});

it("preserves quota errors, cancellation and approval results", async () => {
	const policy = createTurnToolPolicy(false);
	const limit = new AiUsageLimitExceededError({
		message: "limit",
		limitId: "example",
		dimension: "TOKENS",
		window: "MONTHLY",
		used: 1n,
		max: 1n,
		manageLimitsUrl: "https://example.com",
	});
	await expect(
		policy.protectMcp("generate", "READ", async () => {
			throw limit;
		})({}),
	).rejects.toBe(limit);
	const controller = new AbortController();
	await expect(
		policy.protectMcp("list", "READ", async () => {
			controller.abort();
		})({}, { abortSignal: controller.signal }),
	).rejects.toThrow(/cancel/i);
	const pending = { authorityRequired: true, pendingSessionId: "example" };
	expect(
		await policy.protectMcp("post", "WRITE", async () => pending)({}),
	).toBe(pending);
	expect(policy.unavailable.has("post")).toBe(true);
});

it("uses the SDK to continue with a healthy tool and reserve the final step for an answer", async () => {
	const policy = createTurnToolPolicy(false);
	const healthy = vi.fn(async () => ({ count: 2 }));
	const tools: ToolSet = {
		post: tool({
			inputSchema: z.object({}),
			execute: policy.protectMcp("post", "WRITE", async () => ({
				isError: true,
				content: [],
			})),
		}),
		list: tool({
			inputSchema: z.object({}),
			execute: policy.protectMcp("list", "READ", healthy),
		}),
	};
	let index = 0;
	const model = new MockLanguageModelV4({
		doStream: async () => {
			const name = ["post", "list"][index++];
			return {
				stream: simulateReadableStream({
					chunks: [
						{ type: "stream-start", warnings: [] },
						...(name
							? [
									{
										type: "tool-call" as const,
										toolCallId: name,
										toolName: name,
										input: "{}",
									},
								]
							: [
									{ type: "text-start" as const, id: "text" },
									{
										type: "text-delta" as const,
										id: "text",
										delta: "Two found. Change unconfirmed.",
									},
									{ type: "text-end" as const, id: "text" },
								]),
						{
							type: "finish",
							finishReason: {
								unified: name ? "tool-calls" : "stop",
								raw: undefined,
							},
							usage: {
								inputTokens: {
									total: 10,
									noCache: 10,
									cacheRead: 0,
									cacheWrite: 0,
								},
								outputTokens: {
									total: 5,
									text: 5,
									reasoning: 0,
								},
							},
						},
					],
				}),
			};
		},
	});
	const result = streamText({
		model,
		tools,
		prompt: "Check my request",
		toolChoice: { type: "tool", toolName: "post" },
		prepareStep: ({ stepNumber }) => policy.step(stepNumber, 3, tools),
		stopWhen: isStepCount(3),
	});
	await result.consumeStream();
	expect(await result.text).toBe("Two found. Change unconfirmed.");
	expect(healthy).toHaveBeenCalledTimes(1);
	expect(
		model.doStreamCalls.map((call) => call.tools?.map((t) => t.name) ?? []),
	).toEqual([["post", "list"], ["list"], ["list"]]);
	expect(model.doStreamCalls[0].toolChoice).toMatchObject({
		type: "tool",
		toolName: "post",
	});
	expect(model.doStreamCalls[1].toolChoice).toEqual({ type: "auto" });
	expect(model.doStreamCalls[2].toolChoice).toEqual({ type: "none" });
	expect(JSON.stringify(model.doStreamCalls[2].prompt)).toContain("count");
});

it("keeps the last schema and cached history without allowing another action on Anthropic", () => {
	const policy = createTurnToolPolicy(false);
	const tools = { lookup: { description: "Find records", execute: vi.fn() } };
	policy.step(0, 4, tools, ["lookup"]);
	policy.unavailable.add("lookup");
	const history = {
		role: "user" as const,
		content: "Find my records",
		providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
	};
	const final = policy.step(1, 4, tools, [], [history]);
	expect(final).toMatchObject({
		activeTools: ["lookup"],
		toolChoice: "auto",
		messages: [
			history,
			{ role: "user", content: expect.stringContaining("final answer") },
		],
	});
	expect(tools.lookup.description).toBe("Find records");
	expect(tools.lookup.execute).toBeUndefined();
});
