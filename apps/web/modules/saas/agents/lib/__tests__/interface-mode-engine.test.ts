import { describe, expect, it } from "vitest";
import {
	conversationEngineFromMetadata,
	resolveChatEngine,
	stellaExecutionMode,
} from "../interface-mode-engine";

describe("resolveChatEngine", () => {
	it.each([
		[null, false, "orchestrator"],
		[null, true, "research"],
		["direct", false, "direct"],
		["direct", true, "direct"],
		["research", false, "research"],
		["research", true, "research"],
		["orchestrator", false, "orchestrator"],
		["orchestrator", true, "orchestrator"],
	] as const)(
		"restores %s with research=%s on %s without switching history formats",
		(conversationEngine, deepResearch, expected) => {
			const input = { conversationEngine, deepResearch };
			expect(
				resolveChatEngine({ ...input, isAgentInstance: false }),
			).toBe(expected);
			expect(resolveChatEngine({ ...input, isAgentInstance: true })).toBe(
				"direct",
			);
		},
	);
	it.each([
		["lite", "fast"],
		["balanced", "iterative"],
		["deep", "accurate"],
		["planner", "accurate"],
	] as const)(
		"keeps %s in the agent loop with %s effort",
		(input, expected) => {
			expect(stellaExecutionMode(input)).toBe(expected);
		},
	);
});
describe("conversationEngineFromMetadata", () => {
	it("reads the recorded engine", () => {
		expect(conversationEngineFromMetadata({ mode: "orchestrator" })).toBe(
			"orchestrator",
		);
		expect(conversationEngineFromMetadata({ mode: "research" })).toBe(
			"research",
		);
		expect(conversationEngineFromMetadata({ mode: "direct" })).toBe(
			"direct",
		);
	});

	it("treats a thread without a recognised mode as Direct", () => {
		expect(conversationEngineFromMetadata(null)).toBe("direct");
		expect(conversationEngineFromMetadata(undefined)).toBe("direct");
		expect(conversationEngineFromMetadata({})).toBe("direct");
		expect(conversationEngineFromMetadata({ mode: "unknown" })).toBe(
			"direct",
		);
	});
});
