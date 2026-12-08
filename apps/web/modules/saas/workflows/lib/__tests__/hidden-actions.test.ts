import { describe, expect, it } from "vitest";
import { getNodeDefinition, paletteNodeDefinitions } from "../node-definitions";
import { findActionById, getIntegration, getVisibleActions } from "../plugins";

const HIDDEN = [
	"bitbucket-create-issue",
	"bitbucket-search-issues",
	"zendesk-create-ticket",
	"zendesk-search-tickets",
	"intercom-create-contact",
	"intercom-search-conversations",
];

describe("hidden workflow actions", () => {
	it.each(HIDDEN)("%s is not offered for new steps", (type) => {
		expect(paletteNodeDefinitions.some((n) => n.type === type)).toBe(false);
	});

	it.each(HIDDEN)("%s still resolves for saved workflows", (type) => {
		expect(getNodeDefinition(type)).toBeDefined();
		expect(findActionById(type)?.stepFunction).toBeTruthy();
	});

	it("keeps Bitbucket, Zendesk and Intercom registered with no visible actions", () => {
		for (const type of ["BITBUCKET", "ZENDESK", "INTERCOM"] as const) {
			const plugin = getIntegration(type);
			expect(plugin).toBeDefined();
			if (!plugin) {
				throw new Error(type);
			}
			expect(getVisibleActions(plugin)).toEqual([]);
		}
	});

	it("still offers other steps", () => {
		expect(
			paletteNodeDefinitions.some(
				(n) => n.type === "github-create-issue",
			),
		).toBe(true);
	});
});
