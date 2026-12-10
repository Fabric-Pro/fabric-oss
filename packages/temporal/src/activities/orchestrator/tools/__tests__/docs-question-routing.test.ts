import { describe, expect, it } from "vitest";
import { matchAlwaysAvailableCapabilities } from "../capability-keywords";

function matched(message: string): string[] {
	return matchAlwaysAvailableCapabilities(message).map((match) => match.id);
}

describe("Fabric product questions reach the docs tool", () => {
	it.each([
		"How do I invite members to my organization in Fabric?",
		"How do I add members?",
		// The search_tools query the Orchestrator wrote on staging, word for word.
		"Fabric invite members to organization how organization settings invitations documentation",
		"What can Fabric do?",
		"in one short sentence, what can Fabric do?",
		"What is Fabric?",
		"How do I get started?",
		"How is Fabric implemented for feature flags?",
		"Where in the Fabric source code are schedules registered?",
		"Show me the Fabric codebase for the MCP gateway",
	])("offers fabric_search_docs for %s", (message) => {
		expect(matched(message)).toContain("fabric_search_docs");
	});

	it("leaves it out of a page write that only names Fabric", () => {
		expect(
			matched(
				"Fabric page data set/update record for existing workspace page add one decision record",
			),
		).not.toContain("fabric_search_docs");
	});
});
