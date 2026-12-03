import { describe, expect, it } from "vitest";
import { contentSearchSnippet } from "../content-search-snippet";

describe("contentSearchSnippet", () => {
	it("shows a mention as its visible text, not its attributes", () => {
		expect(
			contentSearchSnippet(
				'Ask <span class="mention" data-type="mention" data-id="example-user" data-label="Example User">@Example User</span> about retention',
			),
		).toBe("Ask @Example User about retention");
	});

	it("names a mention stored without visible text by its label", () => {
		expect(
			contentSearchSnippet(
				'Ask <span class="mention" data-id="example-user" data-label="Example User"></span> about retention',
			),
		).toBe("Ask @Example User about retention");
	});

	it("drops tags, breaks blocks apart and decodes entities", () => {
		expect(
			contentSearchSnippet(
				"<p>Keep retention</p><p>rules &lt;strict&gt; &amp; &#39;now&#39; &#x2014; done</p>",
			),
		).toBe("\nKeep retention\n\nrules <strict> & 'now' — done\n");
	});

	it("drops a tag the excerpt slice cuts at either end", () => {
		expect(
			contentSearchSnippet(
				'ention" data-id="example-user" data-label="Example User">@Example User</span> retention rules <span class="ment',
			),
		).toBe("@Example User retention rules ");
	});

	it("keeps Markdown and code text that only looks like markup", () => {
		expect(
			contentSearchSnippet(
				"**Use** `List<T>` when a < b and x > y for retention",
			),
		).toBe("**Use** `List<T>` when a < b and x > y for retention");
		expect(contentSearchSnippet('if a = "b" then retention > y')).toBe(
			'if a = "b" then retention > y',
		);
	});

	it("strips markup inside a JSON-stored body", () => {
		expect(
			contentSearchSnippet(
				'{"content":"Ask <span class=\\"mention\\" data-label=\\"Example User\\"></span> about retention"}',
			),
		).toBe('{"content":"Ask @Example User about retention"}');
	});
});
