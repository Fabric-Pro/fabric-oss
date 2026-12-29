import { describe, expect, it } from "vitest";
import { criteriaPlan, renderCheck } from "../nodes/acceptance-criteria";

describe("acceptance criteria", () => {
	it("keeps list markers, hard breaks, citations and following siblings outside the replacement", () => {
		const source = [
			"- **Scope**: Show review dates.",
			"- **Acceptance criteria**:  ",
			"  - Test 1: Show changes.  ",
			"    *Source attribution.*  ",
			"  - Test 2: Link the revision. _Source attribution._",
			"- **Open questions**:",
			"  - Who reviews changes?",
		].join("\n");
		const plan = criteriaPlan(source);
		expect(plan?.scope).toBe("Show review dates.");
		expect(plan?.rows).toEqual([
			{
				index: 2,
				prefix: "  - Test 1: ",
				text: "Show changes.",
				suffix: "  ",
			},
			{
				index: 4,
				prefix: "  - Test 2: ",
				text: "Link the revision.",
				suffix: " _Source attribution._",
			},
		]);
	});
	it("preserves checklist and numbered markers under a heading", () => {
		expect(
			criteriaPlan(
				"## Acceptance Criteria\n\n1. [x] Show dates.\n2. [ ] Show changes.\n## Questions\n- Who?",
			)?.rows.map((row) => row.prefix),
		).toEqual(["1. [x] ", "2. [ ] "]);
	});
	it.each([
		"# Scope\n- Show dates.",
		"## Acceptance criteria\n- One\n## Acceptance criteria\n- Two",
		"## Acceptance criteria\n- One\n  - nested",
		"## Acceptance criteria\n- [link](https://example.com)",
		"## Acceptance criteria\n- One\n  continuation",
		`## Acceptance criteria\n${"- A\n".repeat(7)}`,
	])("leaves ambiguous or complex lists on the normal path (%#)", (doc) => {
		expect(criteriaPlan(doc)).toBeUndefined();
	});
	it("formats a single check without duplicating conjunctions", () => {
		expect(
			renderCheck(
				'{"check":{"when":"When a review opens,","expected":"then the date appears."}}',
			),
		).toBe("When a review opens, then the date appears.");
	});
	it.each([
		null,
		"advice",
		'{"check":{}',
		'{"check":{"when":"x","expected":" "}}',
		'{"check":{"when":"x","expected":"a\\n## New heading"}}',
		'{"check":{"when":"x","expected":"<img>"}}',
		'{"check":{"when":"x","expected":"ok","extra":"write"}}',
	])("rejects missing, malformed and multi-block replies (%#)", (content) => {
		expect(renderCheck(content)).toBeUndefined();
	});
});
