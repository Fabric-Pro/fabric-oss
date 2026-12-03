import { describe, expect, it } from "vitest";
import { contentSnippet, sourceTypeLabel } from "../content-snippet";

describe("sourceTypeLabel", () => {
	it.each([
		["PRD", "PRD"],
		["TECHNICAL_SPEC", "Technical spec"],
		["CUSTOM", "Custom"],
	])("labels %s as %s", (type, label) => {
		expect(sourceTypeLabel(type)).toBe(label);
	});
});

describe("contentSnippet", () => {
	it("keeps a match near the start of a long excerpt", () => {
		const excerpt = `${"a ".repeat(100)}Retention Policy${" b".repeat(100)}`;
		const snippet = contentSnippet(excerpt, "retention policy");
		expect(snippet.startsWith("…")).toBe(true);
		expect(snippet.endsWith("…")).toBe(true);
		expect(snippet.indexOf("Retention Policy")).toBeLessThanOrEqual(41);
	});

	it("collapses whitespace and leaves a short excerpt whole", () => {
		expect(
			contentSnippet("  Data\n\nretention   rules ", "retention"),
		).toBe("Data retention rules");
	});

	it("drops Markdown heading and emphasis marks", () => {
		expect(
			contentSnippet(
				"## Data retention\n\nKeep **all** `logs`",
				"retention",
			),
		).toBe("Data retention Keep all logs");
	});

	it("keeps the text of Markdown links and images", () => {
		expect(
			contentSnippet(
				"See [the runbook](https://example.com/run) and ![diagram](a.png)",
				"runbook",
			),
		).toBe("See the runbook and diagram");
		expect(
			contentSnippet(
				"Docs - [Release\nrunbook](https://example.com/run ) - next",
				"runbook",
			),
		).toBe("Docs - Release runbook - next");
	});

	it("drops escaped heading marks and Markdown backslash escapes", () => {
		expect(
			contentSnippet(
				"\\## Rollout plan\n\nShip 1\\. then \\*review\\*",
				"rollout",
			),
		).toBe("Rollout plan Ship 1. then *review*");
	});

	it("reads the Markdown out of a document stored as JSON", () => {
		expect(
			contentSnippet(
				'ed", "output": { "content": "## Product Requirements\\n\\nKeep \\"all\\" **logs**',
				"requirements",
			),
		).toBe('ed Product Requirements Keep "all" logs');
	});

	it("keeps quotes and colons in ordinary prose", () => {
		expect(contentSnippet('He said "ready": ship it', "ship")).toBe(
			'He said "ready": ship it',
		);
	});

	it("keeps underscores in identifiers", () => {
		expect(contentSnippet("Call __init__ first", "__init__")).toBe(
			"Call __init__ first",
		);
	});

	it("finds a match typed with Markdown marks deep in a long excerpt", () => {
		const excerpt = `${"a ".repeat(100)}Keep **all** logs${" b".repeat(100)}`;
		expect(contentSnippet(excerpt, "**all** logs")).toContain(
			"Keep all logs",
		);
	});

	it("returns markup as plain text", () => {
		expect(
			contentSnippet("<script>alert(1)</script> needle", "needle"),
		).toBe("<script>alert(1)</script> needle");
	});
});
