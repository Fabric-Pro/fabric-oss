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
