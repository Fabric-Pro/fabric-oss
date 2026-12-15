import { describe, expect, it } from "vitest";
import {
	buildClarityProjectContext,
	currentPageBlock,
} from "../attached-project-context";

describe("currentPageBlock", () => {
	it("takes the page the panel wrote into the system prompt", () => {
		const page =
			"<current_page>\nThe user sees 2 work items:\n- #1 Item\n</current_page>";
		expect(
			currentPageBlock(`You are Fabric.\n\n${page}\n\nBe concise.`),
		).toBe(page);
	});

	it("returns the first opening through the first following close", () => {
		const first = "<current_page>A<current_page>B</current_page>";
		expect(
			currentPageBlock(
				`</current_page>${first}<current_page>C</current_page>`,
			),
		).toBe(first);
		expect(currentPageBlock("<current_page></current_page>")).toBe(
			"<current_page></current_page>",
		);
		expect(currentPageBlock("</current_page><current_page>")).toBe("");
		expect(currentPageBlock("No opening tag here</current_page>")).toBe("");
	});

	it("scans unclosed page tags promptly", () => {
		const prompt = "<current_page>".repeat(46_000);
		const start = performance.now();
		expect(currentPageBlock(prompt)).toBe("");
		expect(performance.now() - start).toBeLessThan(1_000);
	});

	it("is empty without one", () => {
		expect(currentPageBlock("You are Fabric.")).toBe("");
		expect(currentPageBlock(undefined)).toBe("");
	});
});

describe("buildClarityProjectContext", () => {
	it("adds the project's work item categories when it has them", () => {
		expect(
			buildClarityProjectContext({
				name: "Example project",
				description: "Bookings.",
				workItemCategories: "Work item categories:\n- Area: payments",
			}),
		).toBe(
			"Attached project: Example project\nDescription: Bookings.\nWork item categories:\n- Area: payments",
		);
	});
});
