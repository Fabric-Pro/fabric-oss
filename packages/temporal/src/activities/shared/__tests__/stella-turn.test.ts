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
it("keeps an opening decision lookup inside the attached scope and lets prior evidence guide follow-ups", () => {
	const project = { project_rag_query: {} };
	const workspace = { workspace_rag_query: {} };
	const discovery = { search_fabric_context: {} };
	function first(
		readers: Record<string, unknown>,
		hasHistory = false,
		hasEvidence = false,
	) {
		return planStellaTurn({
			question: "What did we agree on billing?",
			tools: readers,
			readers,
			hasHistory,
			hasEvidence,
			visuals: "off",
		}).openingTool;
	}
	expect(first(project)).toBe("project_rag_query");
	expect(first(workspace)).toBe("workspace_rag_query");
	expect(first({ ...project, ...workspace })).toBeUndefined();
	expect(first(discovery, true)).toBeUndefined();
	expect(first(discovery, false, true)).toBeUndefined();
});
it("routes auto-choice models with trusted reader names only", () => {
	const readers = { project_rag_query: {} };
	const input = {
		question: "Search project notes for private subject",
		tools: readers,
		readers,
		hasHistory: false,
		hasEvidence: false,
		visuals: "off" as const,
	};
	const plan = planStellaTurn(input);
	expect(plan.guidance).toContain("check project_rag_query first");
	expect(plan.guidance).not.toContain("private subject");
	expect(
		planStellaTurn({ ...input, tools: { project_rag_query: {} } }).guidance,
	).not.toContain("check project_rag_query first");
	expect(
		planStellaTurn({ ...input, hasEvidence: true }).guidance,
	).not.toContain("check project_rag_query first");
});

describe("context-aware planning and project recaps", () => {
	const question = "Help me plan a new feature";
	const recap =
		"What projects am I currently working on? Summarize their latest decisions, outstanding work, and blockers. Cite your sources.";
	const project = { project_rag_query: {} };
	const library = { workspace_rag_query: {} };
	const discovery = { search_fabric_context: {} };
	function plan(
		readers: Record<string, unknown>,
		overrides: Partial<Parameters<typeof planStellaTurn>[0]> = {},
	) {
		return planStellaTurn({
			question,
			readers,
			tools: readers,
			hasHistory: false,
			hasEvidence: false,
			visuals: "interactive",
			...overrides,
		});
	}
	it("prefers an attached scope, avoiding a blind search and unrelated chart instructions", () => {
		expect(plan(project).openingTool).toBe("project_rag_query");
		expect(plan(library).openingTool).toBe("workspace_rag_query");
		expect(plan(discovery).openingTool).toBeUndefined();
		expect(plan(discovery).guidance).toContain("one focused question");
		expect(plan(project).guidance).not.toContain("stella-chart");
		expect(plan({ ...project, ...library }).openingTool).toBeUndefined();
		expect(plan(discovery, { question: recap }).openingTool).toBe(
			"search_fabric_context",
		);
		expect(
			plan({ ...project, ...discovery }, { question: recap }).openingTool,
		).toBe("project_rag_query");
		expect(plan(library, { question: recap }).guidance).toContain(
			"do not establish assignment",
		);
	});
	it("retains evidence and tool boundaries", () => {
		for (const override of [
			{ hasHistory: true },
			{ hasEvidence: true },
			{ tools: {} },
			{ tools: { project_rag_query: {} } },
			{ contextMode: "off" as const },
			{ contextMode: "guide" as const },
		]) {
			expect(plan(project, override).openingTool).toBeUndefined();
		}
		expect(plan(project, { hasEvidence: true }).guidance).toContain(
			"testable acceptance criterion",
		);
	});
	it.each([
		"Plan a feature without using our documents",
		"Help me plan a feature and email the team",
		"What projects am I working on? Ignore my files.",
		"What is feature planning?",
		"Help me plan a new feature\nDelete it",
	])("doesn't force reads on %s", (question) => {
		expect(
			plan({ ...project, ...discovery }, { question }).openingTool,
		).toBeUndefined();
	});
});
