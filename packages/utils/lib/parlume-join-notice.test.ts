import { describe, expect, it } from "vitest";
import { parlumeJoinNoticeText } from "./parlume-join-notice";

const PAGE = "https://fabric.example/app/example-org/projects/p1/parlume";

describe("parlumeJoinNoticeText", () => {
	it("is the title, the body and the pause line when nobody was allowed", () => {
		expect(parlumeJoinNoticeText(PAGE).split("\n")).toEqual([
			"**Fabric Parlume (AI assistant) is in this meeting**",
			"I transcribe the meeting and write notes. I keep transcripts for up to 90 days, and notes until someone deletes them.",
			`To pause me, say or type "Parlume, pause". [Parlume page](${PAGE})`,
		]);
	});

	it("adds one line per participant allowed for this meeting, naming who allowed them", () => {
		const lines = parlumeJoinNoticeText(PAGE, [
			{ approver: "Dev One", participant: "Guest One" },
			{ approver: "Dev Two", participant: "Notetaker" },
		]).split("\n");

		expect(lines).toHaveLength(5);
		expect(lines.slice(3)).toEqual([
			"Dev One allowed Guest One for this meeting.",
			"Dev Two allowed Notetaker for this meeting.",
		]);
	});
});
