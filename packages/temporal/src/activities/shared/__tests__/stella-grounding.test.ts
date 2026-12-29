import { expect, it } from "vitest";
import { researchOpening, stellaVisuals } from "../stella-grounding";

const names = [
	"search_fabric_context",
	"project_rag_query",
	"workspace_rag_query",
	"search_company_context",
];
it.each([
	["Search our internal files for the launch date", 0],
	["Find the delay in project notes", 1],
	["Look up orders in workspace files", 2],
	["Verify the company handbook policy", 3],
] as const)(
	"prefers only an admitted internal reader for %s",
	(question, index) => {
		const name = names[index];
		expect(researchOpening(question, { [name]: {} })).toBe(name);
		expect(researchOpening(question, {})).toBeUndefined();
	},
);
it.each([
	"Search the web for project patterns",
	"What is a project?",
	"Find workspace plans without using search",
	"Do not search this project",
	"Summarize this file",
])("does not force internal search for %s", (question) => {
	expect(
		researchOpening(
			question,
			Object.fromEntries(names.map((name) => [name, {}])),
		),
	).toBeUndefined();
});
it("gives only relevant visual instructions on demand", () => {
	expect(stellaVisuals("Hello", false)).toBe("");
	expect(stellaVisuals("Diagram this workflow", false)).toContain("mermaid");
	expect(stellaVisuals("Compare in a chart", false)).toContain("series");
});

it("always supplies a usable chart shape when advertising the renderer", () => {
	expect(stellaVisuals("Summarize orders", true)).toContain('"points":');
	expect(
		stellaVisuals("How many orders did we ship each week?", false),
	).toContain('"points":');
	expect(stellaVisuals("sequence diagram", false)).toContain("accTitle:");
	expect(stellaVisuals("Show a bar chart", false)).toContain(
		"```stella-chart\n",
	);
	expect(stellaVisuals("Draw a flowchart", false)).toContain(
		"```mermaid\nflowchart LR",
	);
	expect(stellaVisuals("Draw a flowchart", true)).not.toContain(
		"stella-chart",
	);
});

it("selects discovery for a named roadmap search when available", () => {
	const question =
		"In the Orders project roadmap, search for shipment review and verify any delay. What day is it? Cite both work item identifiers.";
	expect(researchOpening(question, { search_fabric_context: {} })).toBe(
		"search_fabric_context",
	);
	expect(researchOpening(question, {})).toBeUndefined();
});

it.each([
	["What does our company handbook say about leave?", 3],
	["What are this project's requirements?", 1],
	["Who approved the launch in the Orders project?", 0],
	["Which of our workspace documents mention the delay?", 2],
] as const)("routes %s to its admitted internal reader", (question, index) => {
	const reader = names[index];
	expect(researchOpening(question, { [reader]: {} })).toBe(reader);
	expect(researchOpening(question, {})).toBeUndefined();
});
it.each([
	"What is the critical path in a project?",
	"Why use TypeScript for a React project?",
	"What is a risk register for a new project?",
])("does not force an internal read for %s", (question) => {
	expect(
		researchOpening(question, {
			project_rag_query: {},
			search_fabric_context: {},
		}),
	).toBeUndefined();
});
