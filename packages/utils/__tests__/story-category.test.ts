import { describe, expect, it } from "vitest";
import {
	categoryKeyFromName,
	categoryMatchKey,
	categoryTagValue,
	categoryValueSlug,
	findCategoryValueMatch,
	maxValueSlugLength,
	parseCategoryTag,
	slugifyCategoryText,
} from "../lib/story-category";
import { MAX_TAG_LENGTH } from "../lib/tag-value";

describe("slugifyCategoryText", () => {
	it("lowercases, strips accents and joins words with one hyphen", () => {
		expect(slugifyCategoryText("  Payments & Billing  ")).toBe(
			"payments-billing",
		);
		expect(slugifyCategoryText("Café Menü")).toBe("cafe-menu");
		expect(slugifyCategoryText("AI_Assistant/v2")).toBe("ai-assistant-v2");
	});

	it("keeps letters of other scripts", () => {
		expect(slugifyCategoryText("Платежі")).toBe("платежі");
	});
});

describe("categoryMatchKey", () => {
	it("matches case, plural and separator variants of one name", () => {
		const key = categoryMatchKey("Payment");
		expect(categoryMatchKey("payments")).toBe(key);
		expect(categoryMatchKey("PAYMENTS")).toBe(key);
		expect(categoryMatchKey(" payment ")).toBe(key);
	});

	it("matches spaced and hyphenated forms", () => {
		expect(categoryMatchKey("AI Assistant")).toBe(
			categoryMatchKey("ai-assistant"),
		);
	});

	it("singularizes only the last word and leaves -ss words alone", () => {
		expect(categoryMatchKey("Categories")).toBe(
			categoryMatchKey("category"),
		);
		expect(categoryMatchKey("Access")).toBe("access");
		expect(categoryMatchKey("roadmaps settings")).toBe("roadmapssetting");
	});

	it("keeps different names apart", () => {
		expect(categoryMatchKey("Roadmap")).not.toBe(
			categoryMatchKey("Reports"),
		);
	});
});

describe("category tags", () => {
	it("builds and parses `<key>:<slug>`", () => {
		const tag = categoryTagValue("area", "payments");
		expect(tag).toBe("area:payments");
		expect(parseCategoryTag(tag)).toEqual({
			key: "area",
			text: "payments",
		});
	});

	it("reads legacy tags written with the raw name", () => {
		expect(parseCategoryTag("area:Payments Module")).toEqual({
			key: "area",
			text: "Payments Module",
		});
	});

	it("rejects plain tags and invalid prefixes", () => {
		expect(parseCategoryTag("payments")).toBeNull();
		expect(parseCategoryTag(":payments")).toBeNull();
		expect(parseCategoryTag("area:")).toBeNull();
		expect(parseCategoryTag("1st:value")).toBeNull();
	});

	it("trims value slugs so the tag fits the tag length limit", () => {
		const slug = categoryValueSlug("area", "x".repeat(200));
		expect(slug.length).toBe(maxValueSlugLength("area"));
		expect(categoryTagValue("area", slug).length).toBe(MAX_TAG_LENGTH);
	});

	it("derives a category key from a display name", () => {
		expect(categoryKeyFromName("Product Area")).toBe("product-area");
	});
});

describe("findCategoryValueMatch", () => {
	const values = [
		{ id: "v1", slug: "payment", aliases: ["billing"] },
		{ id: "v2", slug: "roadmap", aliases: [] },
	];

	it("resolves the slug in any spelling", () => {
		expect(findCategoryValueMatch(values, "Payments")?.id).toBe("v1");
	});

	it("resolves an alias", () => {
		expect(findCategoryValueMatch(values, "Billing")?.id).toBe("v1");
	});

	it("returns null when nothing matches", () => {
		expect(findCategoryValueMatch(values, "Reports")).toBeNull();
		expect(findCategoryValueMatch(values, "  ")).toBeNull();
	});
});
