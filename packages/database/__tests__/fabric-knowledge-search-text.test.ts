import { describe, expect, it } from "vitest";
import { fabricKnowledgeSearchText } from "../prisma/queries/fabric-knowledge";

describe("fabricKnowledgeSearchText", () => {
	it.each([
		["searchFabricKnowledge", "search fabric knowledge"],
		["SearchFabricKnowledge", "search fabric knowledge"],
		["search_fabric_knowledge", "search fabric knowledge"],
		["search-fabric-knowledge", "search fabric knowledge"],
		["FABRIC_SELF_KNOWLEDGE", "fabric self knowledge"],
		["HTMLParser", "html parser"],
		["parseJSONLine", "parse json line"],
		["v2Client", "v2 client"],
	])("splits %s into words", (identifier, words) => {
		expect(fabricKnowledgeSearchText(identifier)).toBe(words);
	});

	it("joins title, path and text, splitting a path into its names", () => {
		expect(
			fabricKnowledgeSearchText(
				"loadFabricKnowledge",
				"packages/temporal/src/fabric-knowledge.ts",
				"export async function loadFabricKnowledge() {}",
			),
		).toBe(
			"load fabric knowledge packages temporal src fabric knowledge ts export async function load fabric knowledge",
		);
	});

	it("keeps letters outside ASCII and drops punctuation", () => {
		expect(fabricKnowledgeSearchText("Größe — überall!")).toBe(
			"größe überall",
		);
	});

	it("is empty for text with no letters or digits", () => {
		expect(fabricKnowledgeSearchText("  -- !! ")).toBe("");
	});
});
