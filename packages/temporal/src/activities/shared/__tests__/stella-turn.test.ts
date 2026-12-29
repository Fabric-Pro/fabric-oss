import { describe, expect, it } from "vitest";
import { planStellaTurn, requestedArtifact } from "../stella-turn";

describe("shared Stella turn policy", () => {
	it.each([
		["Create a chart of orders", null],
		["What is a dashboard?", null],
		["What is a slideshow?", null],
		["Draft a PRD for a dashboard", null],
		["Give me feedback on the presentation", null],
		["Create a deck of cards", null],
		["Please create a sales dashboard", "frame"],
		["Can you make me a short presentation?", "slideshow"],
		["Create a dashboard without filters", "frame"],
		["How can I improve my presentation skills?", null],
		["Make a slide deck about logging", "slideshow"],
		["Build a dashboard", "frame"],
		["Do not create a frame", null],
		["Create a frame with a Mermaid diagram", "frame"],
	] as const)("selects the output for %s", (message, expected) =>
		expect(requestedArtifact(message)).toBe(expected),
	);
	it("prefers a host-bound project reader but never a connector with its name", () => {
		const reader = {};
		const input = {
			question: "Find the release date in project notes",
			readers: { project_rag_query: reader },
			tools: { project_rag_query: reader },
			hasHistory: true,
			hasEvidence: false,
			visuals: "inline" as const,
		};
		expect(planStellaTurn(input).openingTool).toBe("project_rag_query");
		expect(
			planStellaTurn({ ...input, tools: { project_rag_query: {} } })
				.openingTool,
		).toBeUndefined();
		expect(
			planStellaTurn({ ...input, tools: {} }).openingTool,
		).toBeUndefined();
		expect(
			planStellaTurn({ ...input, question: "Build a dashboard" })
				.openingTool,
		).toBe("fabric_create_frame");
		expect(
			planStellaTurn({ ...input, question: "Plot a chart" }).guidance,
		).toContain("stella-chart");
	});
});
