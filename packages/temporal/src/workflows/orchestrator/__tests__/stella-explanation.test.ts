import { describe, expect, it } from "vitest";
import {
	continuesGeneralExplanation,
	isSelfContainedExplanation,
} from "../stella-explanation";

describe("standalone explanations", () => {
	it.each([
		"What is the use of ontology in software systems?",
		"How do knowledge graphs work?",
		"What does inference mean?",
		"Define a service catalog",
	])("recognizes %s", (question) =>
		expect(isSelfContainedExplanation(question)).toBe(true),
	);
	it.each([
		"How does this work?",
		"What is Fabric?",
		"What is Stella?",
		"What is a Mermaid diagram?",
		"What is the last decision?",
		"Explain previous chats",
		"What is on the team roadmap?",
		"What is in release 12?",
		"Explain the attached file",
		"What is in our project?",
		"What is a graph? Send a report.",
		"What is the status of INC-42?",
		"Explain earlier notes",
		"Explain the same thing again",
		"What is next?",
		"What is the first one?",
	])("keeps context and review for %s", (question) =>
		expect(isSelfContainedExplanation(question)).toBe(false),
	);
});

describe("general explanation follow-ups", () => {
	const history = [
		{ role: "user", content: "What is an ontology?" },
		{
			role: "assistant",
			content: "It defines relationships between concepts.",
		},
	];
	const followUp = "How does this help with data integration?";
	it("recognizes a direct continuation of a general definition", () => {
		expect(continuesGeneralExplanation(followUp, history)).toBe(true);
	});
	it.each([
		"How does this work in Fabric?",
		"How does this help with my project?",
		"How does this work in settings?",
		"How does this help with our roadmap?",
		"How does this work? Update the ticket.",
		"What about Stella?",
		"How does this help with previous decisions?",
	])("keeps the product hint for %s", (message) => {
		expect(continuesGeneralExplanation(message, history)).toBe(false);
	});
	it("requires an unambiguous exchange and preserves product context", () => {
		for (const prior of [
			[],
			history.slice(1),
			[...history, ...history],
			[{ role: "user", content: "What is Fabric?" }, history[1]],
			[
				history[0],
				{ role: "assistant", content: "In Fabric, use a project." },
			],
		]) {
			expect(continuesGeneralExplanation(followUp, prior)).toBe(false);
		}
	});
});
