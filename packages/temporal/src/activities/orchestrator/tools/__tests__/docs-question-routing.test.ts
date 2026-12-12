import { describe, expect, it } from "vitest";
import {
	matchAlwaysAvailableCapabilities,
	matchesFabricSelfKnowledgeCapability,
} from "../capability-keywords";

function matched(message: string, selfKnowledge = true): string[] {
	return matchAlwaysAvailableCapabilities(message, { selfKnowledge }).map(
		(match) => match.id,
	);
}

const ABOUT_FABRIC_ITSELF = [
	"What can Fabric do?",
	"in one short sentence, what can Fabric do?",
	"What is Fabric?",
	"How is Fabric implemented for feature flags?",
	"Where in the Fabric source code are schedules registered?",
	"Show me the Fabric codebase for the MCP gateway",
];

const HOW_TO = [
	"How do I invite members to my organization in Fabric?",
	"How do I add members?",
	// The search_tools query the Orchestrator wrote on staging, word for word.
	"Fabric invite members to organization how organization settings invitations documentation",
];

describe("Fabric product questions reach the docs tool", () => {
	it.each([...HOW_TO, ...ABOUT_FABRIC_ITSELF, "How do I get started?"])(
		"offers fabric_search_docs for %s",
		(message) => {
			expect(matched(message)).toContain("fabric_search_docs");
		},
	);

	it("leaves it out of a page write that only names Fabric", () => {
		expect(
			matched(
				"Fabric page data set/update record for existing workspace page add one decision record",
			),
		).not.toContain("fabric_search_docs");
	});
});

describe("with Fabric self-knowledge off", () => {
	it.each(HOW_TO)("still offers fabric_search_docs for %s", (message) => {
		expect(matched(message, false)).toContain("fabric_search_docs");
	});

	it.each(ABOUT_FABRIC_ITSELF)(
		"does not route %s to fabric_search_docs",
		(message) => {
			expect(matched(message, false)).not.toContain("fabric_search_docs");
		},
	);
});

describe("matchesFabricSelfKnowledgeCapability", () => {
	it.each(ABOUT_FABRIC_ITSELF)("is true for %s", (message) => {
		expect(matchesFabricSelfKnowledgeCapability(message)).toBe(true);
	});

	it("is false for a how-to question the flag does not affect", () => {
		expect(
			matchesFabricSelfKnowledgeCapability("How do I add members?"),
		).toBe(false);
	});
});
