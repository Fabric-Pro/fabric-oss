import { describe, expect, it } from "vitest";
import {
	planSection,
	replaceBody,
	sectionBody,
} from "../nodes/focused-section";

describe("named section edits", () => {
	const table = "| Check | Result |\n| --- | --- |\n| Save | OK |";
	const diagram = "```mermaid\nflowchart LR\nA --> B\n```";
	const plan = (body: string) =>
		planSection(
			`# Notes\n## Release checks\n${body}`,
			"Please edit the release checks section.",
		);
	it("only removes one identical heading and keeps invalid edits subject to review guards", () => {
		const source = "## Release checks\n\nOriginal";
		const section = planSection(source, "edit release checks");
		if (!section) {
			throw new Error("Expected section");
		}
		const body = (text: string, streaming = false) =>
			sectionBody(source, section.range, text, streaming);
		expect(body("## Relea", true)).toBe("");
		expect(body("## Release checks\n", true)).toBe("");
		expect(body("\n## Release checks\r\n\r\nNew body")).toBe("New body");
		expect(body("## Release checks please")).toBe(
			"## Release checks please",
		);
		for (const text of [
			"## Release checks",
			"## Release checks\nOriginal",
			"## Other\nNew body",
			"## Release checks\n## Release checks\nNew body",
			"## Release checks\nNew body\n## More\nNew scope",
		]) {
			expect(section.accepts(body(text))).toBe(false);
		}
	});
	it("preserves table and diagram shape", () => {
		const body = `${table}\n\n${diagram}`;
		const section = plan(body);
		expect(
			section?.accepts(
				body.replace("OK", "Saved").replace("A --> B", "A --> C"),
			),
		).toBe(true);
		for (const bad of [
			table,
			diagram,
			body.slice(0, -1),
			body.replace("A --> B", "%% empty"),
			body.replace("flowchart LR", "flowchart"),
			body.replace("```mermaid", "    ```mermaid"),
			body.replace("| Check", "    | Check"),
			body.replace("OK |", ""),
			body.replace("flowchart", "graph"),
			`${body}\n## Extra`,
		]) {
			expect(section?.accepts(bad)).toBe(false);
		}
	});
	it("declines ambiguous and complex scopes", () => {
		for (const body of [
			"",
			"First\n### Nested\nMore",
			"First\n## Release checks\nSecond",
			"![photo](url)",
			"```js\nconst x = 1;\n```",
		]) {
			expect(plan(body)).toBeUndefined();
		}
		expect(planSection("# A\nHello", "What is A?")).toBeUndefined();
		expect(
			replaceBody("another", { start: 2, end: 5, length: 6 }, "oops"),
		).toBeNull();
	});
});
