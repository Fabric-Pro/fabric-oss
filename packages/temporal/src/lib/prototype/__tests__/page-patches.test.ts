import { describe, expect, it } from "vitest";
import { applyPagePatches, parsePatchReply } from "../page-patches";

const block = (find: string, replace: string) =>
	`<<<<<<< FIND\n${find}\n=======\n${replace}\n>>>>>>> REPLACE`;

const PAGE = [
	"<html><body>",
	'  <header><span class="logo" style="color: red">Rooms</span></header>',
	"  <main><p>Book a room</p></main>",
	"</body></html>",
].join("\n");

describe("parsePatchReply", () => {
	it("reads every edit block, multi-line and deletions included", () => {
		const reply = [
			block("<p>Book a room</p>", "<p>Book a room</p>\n<p>Today</p>"),
			"",
			block("  <main>", ""),
		].join("\n");

		expect(parsePatchReply(reply)).toEqual({
			kind: "patches",
			patches: [
				{
					find: "<p>Book a room</p>",
					replace: "<p>Book a room</p>\n<p>Today</p>",
				},
				{ find: "  <main>", replace: "" },
			],
		});
	});

	it("reads SEARCH as well as FIND, and ignores prose around the blocks", () => {
		const reply = `I will change the colour.\n\n${block("red", "blue").replace("FIND", "SEARCH")}`;

		expect(parsePatchReply(reply)).toEqual({
			kind: "patches",
			patches: [{ find: "red", replace: "blue" }],
		});
	});

	it("refuses the whole reply when one block does not parse, so no edit applies alone", () => {
		const unknownOpener = `${block("red", "blue")}\n${block("a", "b").replace("FIND", "FIX")}`;
		const unclosed = `${block("red", "blue").replace(">>>>>>> REPLACE", "")}\n${block("a", "b")}`;

		expect(parsePatchReply(unknownOpener)).toEqual({
			kind: "unusable",
			reason: "an edit block that does not parse",
		});
		expect(parsePatchReply(unclosed)).toEqual({
			kind: "unusable",
			reason: "an edit block that does not parse",
		});
	});

	it("reads a request to rewrite the page", () => {
		expect(parsePatchReply("  REWRITE\n")).toEqual({ kind: "rewrite" });
	});

	it("takes a whole page when the model returns one", () => {
		expect(parsePatchReply(`<!DOCTYPE html>\n${PAGE}`)).toEqual({
			kind: "document",
			html: `<!DOCTYPE html>\n${PAGE}`,
		});
	});

	it("refuses a reply with no edits, a page that does not end, or an edit with nothing to find", () => {
		expect(parsePatchReply("Here you go.").kind).toBe("unusable");
		expect(parsePatchReply("<html><body><p>half").kind).toBe("unusable");
		expect(parsePatchReply(block("   ", "<p>x</p>")).kind).toBe("unusable");
	});
});

describe("applyPagePatches", () => {
	it("applies the edits in order", () => {
		const result = applyPagePatches(PAGE, [
			{ find: "color: red", replace: "color: blue" },
			{
				find: 'color: blue">Rooms',
				replace: 'color: blue">Meeting rooms',
			},
		]);

		expect(result).toEqual({
			ok: true,
			html: PAGE.replace(
				'style="color: red">Rooms',
				'style="color: blue">Meeting rooms',
			),
		});
	});

	it("matches text whose whitespace differs from the page", () => {
		const result = applyPagePatches(PAGE, [
			{
				find: "Rooms</span></header>\n<main>",
				replace: "Rooms</span></header>\n  <nav>Rooms</nav>\n  <main>",
			},
		]);

		expect(result.ok && result.html).toContain(
			"</header>\n  <nav>Rooms</nav>\n  <main><p>Book",
		);
	});

	it("inserts a replacement literally, with no $ patterns expanded", () => {
		const result = applyPagePatches(PAGE, [
			{ find: "Book a room", replace: "Costs $& and $1" },
		]);

		expect(result.ok && result.html).toContain("<p>Costs $& and $1</p>");
	});

	it("rejects the whole set when one edit's text is missing or repeated", () => {
		expect(
			applyPagePatches(PAGE, [
				{ find: "color: red", replace: "color: blue" },
				{ find: "<footer>", replace: "" },
			]),
		).toEqual({
			ok: false,
			reason: "an edit whose text is not on the page",
		});
		expect(applyPagePatches(PAGE, [{ find: "<", replace: "[" }])).toEqual({
			ok: false,
			reason: "an edit whose text occurs more than once",
		});
	});
});
