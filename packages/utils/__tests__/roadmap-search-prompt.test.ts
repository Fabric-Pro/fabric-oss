import { describe, expect, it } from "vitest";
import {
	ROADMAP_SEARCH_FALLBACK_BODY,
	ROADMAP_SEARCH_MAX_TURNS,
	ROADMAP_SEARCH_PROMPT_AGENT_KEY,
} from "../lib/roadmap-search-prompt";
import { renderTemplate } from "../template-renderer";

const render = async (variables: Record<string, unknown>) => {
	const result = await renderTemplate({
		format: "HANDLEBARS",
		template: ROADMAP_SEARCH_FALLBACK_BODY,
		variables,
		escape: false,
	});
	expect(result.error).toBeUndefined();
	return result.rendered;
};

describe("agent key", () => {
	it("is the exact string the seed, the catalog and the service share", () => {
		// A typo resolves no binding and falls back forever, silently.
		expect(ROADMAP_SEARCH_PROMPT_AGENT_KEY).toBe("roadmap_search");
	});

	it("allows four turns per search thread", () => {
		expect(ROADMAP_SEARCH_MAX_TURNS).toBe(4);
	});
});

describe("the default roadmap search instructions", () => {
	it("limit the model to the candidate list", async () => {
		const rendered = await render({
			turn: 1,
			max_turns: 4,
			final_turn: false,
		});

		expect(rendered).toContain(
			"You only pick items from that candidate list",
		);
	});

	it("decide by confidence between matches, one question, or both", async () => {
		const rendered = await render({
			turn: 1,
			max_turns: 4,
			final_turn: false,
		});

		expect(rendered).toContain("High confidence");
		expect(rendered).toContain("ask ONE short clarifying question");
		expect(rendered).toContain("Moderate confidence");
	});

	it("favour title matches and recent items unless the person says otherwise", async () => {
		const rendered = await render({
			turn: 1,
			max_turns: 4,
			final_turn: false,
		});

		expect(rendered).toContain("Favour items whose title matches");
		expect(rendered).toContain("updated or created more recently");
		expect(rendered).toContain("it's an old ticket");
	});

	it("state the turn and the turn limit", async () => {
		const rendered = await render({
			turn: 2,
			max_turns: 4,
			final_turn: false,
		});

		expect(rendered).toContain("This is turn 2 of at most 4.");
	});

	it("forbid another question on the final turn", async () => {
		const rendered = await render({
			turn: 4,
			max_turns: 4,
			final_turn: true,
		});

		expect(rendered).toContain("This is the final turn");
		expect(rendered).toContain("could not find a confident match");
	});

	it("leave out the final-turn rule before the final turn", async () => {
		const rendered = await render({
			turn: 3,
			max_turns: 4,
			final_turn: false,
		});

		expect(rendered).not.toContain("This is the final turn");
	});
});
