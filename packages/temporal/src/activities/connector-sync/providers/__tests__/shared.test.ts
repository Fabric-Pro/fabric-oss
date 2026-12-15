import { expect, it } from "vitest";
import { convertHtmlToText } from "../shared";

it("decodes one layer of connector HTML entities", () => {
	expect(convertHtmlToText("<p>&amp;quot; &amp;lt; &lt;x&gt;</p>")).toBe(
		"&quot; &lt; <x>",
	);
});
