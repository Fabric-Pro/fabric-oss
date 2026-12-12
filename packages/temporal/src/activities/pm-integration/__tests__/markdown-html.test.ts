import { describe, expect, it } from "vitest";
import { htmlListsToMarkdown, markdownToSimpleHtml } from "../markdown-html";

describe("markdownToSimpleHtml — lists", () => {
	it("nests an indented item inside the item above it", () => {
		expect(
			markdownToSimpleHtml(
				"- Gap: data\n  - Impact: blocked\n  - Owner: product\n- Gap: filter",
			),
		).toBe(
			"<ul><li>Gap: data<ul><li>Impact: blocked</li><li>Owner: product</li></ul></li><li>Gap: filter</li></ul>",
		);
	});

	it("keeps indented continuation lines in their item and numbers items across blank lines", () => {
		const criteria =
			"1. GIVEN a user signs in  \n   WHEN the page loads  \n   THEN the dashboard shows\n\n2. GIVEN no data\n   WHEN the page loads\n   THEN an empty state shows";
		expect(markdownToSimpleHtml(criteria)).toBe(
			"<ol><li>GIVEN a user signs in<br>WHEN the page loads<br>THEN the dashboard shows</li><li>GIVEN no data<br>WHEN the page loads<br>THEN an empty state shows</li></ol>",
		);
	});

	it("nests a bullet list inside a numbered item", () => {
		expect(markdownToSimpleHtml("1. Step\n   - detail\n2. Next")).toBe(
			"<ol><li>Step<ul><li>detail</li></ul></li><li>Next</li></ol>",
		);
	});

	it("continues an item with a text line directly below it, and ends the list after a blank line", () => {
		expect(markdownToSimpleHtml("- a\n**Label:** text")).toBe(
			"<ul><li>a<br><strong>Label:</strong> text</li></ul>",
		);
		expect(markdownToSimpleHtml("- a\n\n**Label:** text")).toBe(
			"<ul><li>a</li></ul><p><strong>Label:</strong> text</p>",
		);
	});

	it("keeps headings, paragraphs and lists apart", () => {
		expect(
			markdownToSimpleHtml("## Scope\nIntro line\n- a\n- b\n\nOutro"),
		).toBe(
			"<h2>Scope</h2><p>Intro line</p><ul><li>a</li><li>b</li></ul><p>Outro</p>",
		);
	});

	it("caps nesting depth: deeper items become lines of the deepest item", () => {
		const markdown = Array.from(
			{ length: 10 },
			(_, level) => `${"  ".repeat(level)}- l${level}`,
		).join("\n");
		const html = markdownToSimpleHtml(markdown);
		expect(html.match(/<ul>/g)).toHaveLength(8);
		expect(html).toContain("l7<br>l8<br>l9");
	});
});

describe("htmlListsToMarkdown", () => {
	it("indents nested items by the marker width of the lists around them", () => {
		expect(
			htmlListsToMarkdown(
				"<ol><li>Step<ul><li>detail</li></ul></li><li>Next</li></ol>",
			).trim(),
		).toBe("1. Step\n   - detail\n2. Next");
	});

	it("drops the marker of an item that only wraps a nested list", () => {
		expect(
			htmlListsToMarkdown(
				"<ul><li>a</li><li><ul><li>b</li></ul></li></ul>",
			).trim(),
		).toBe("- a\n  - b");
	});

	it("turns an <li> outside any list into a bullet", () => {
		expect(htmlListsToMarkdown("<li>orphan</li>").trim()).toBe("- orphan");
	});
});
