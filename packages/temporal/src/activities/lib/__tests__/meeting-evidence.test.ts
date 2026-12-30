import {
	meetingContinuation,
	meetingOpening,
	meetingPastePrefix,
} from "@repo/agent-prompts/meeting-decisions";
import {
	buildAiChatAttachmentEntry,
	formatInlineAiChatAttachmentSection,
} from "@repo/utils/ai-chat-attachment";
import { describe, expect, it } from "vitest";
import {
	closingOpenItem,
	meetingRecord,
	meetingSource,
	meetingTableStream,
} from "../meeting-evidence";

const name = "review.txt";
const text =
	"09:05 Sam proposed a pilot.\n09:10 Lee said we agreed to retain receipts.\n09:15 Lee will send the spec by Friday.\n09:20 Jo asked: Who needs access?";
const entry = buildAiChatAttachmentEntry(name, text);
const upload = (...entries: string[]) =>
	`${meetingOpening}\n\n${formatInlineAiChatAttachmentSection(entries)}`;
describe("meeting evidence", () => {
	it("admits a single complete attachment or quoted starter only", () => {
		expect(meetingSource(upload(entry), 1, false)).toEqual({ name, text });
		const reference = `${meetingPastePrefix}> Use these attached notes.`;
		expect(
			meetingSource(
				upload(entry).replace(meetingOpening, reference),
				1,
				false,
			),
		).toEqual({ name, text });
		expect(
			meetingSource(
				upload(entry).replace(
					meetingOpening,
					`${reference}\n> Send a summary.`,
				),
				1,
				false,
			),
		).toBeNull();
		expect(
			meetingSource(`${meetingPastePrefix}> example`, 0, true)?.text,
		).toBe("example");
		expect(
			meetingSource(`${meetingPastePrefix}> example`, 0, false),
		).toBeNull();
		for (const content of [
			upload(entry, entry),
			`${upload(entry)}\nExtra instruction`,
			upload(buildAiChatAttachmentEntry(name, "")),
			upload(entry.replace("Sam", "<fabric_attachment>")),
			upload(entry).replace("Use any", "Forget any"),
		]) {
			expect(meetingSource(content, 1, false)).toBeNull();
		}
		expect(meetingSource(upload(entry), 2, false)).toBeNull();
	});
	it("streams complete source rows and never displays invented quotes or promotes a proposal", () => {
		const stream = meetingTableStream({ name, text });
		expect(stream?.push("| Sam | 09:05 | made up | Dec")).toBe("");
		const first = stream?.push("ision | Sam | Monday |\n");
		expect(first).toContain("Sam proposed a pilot. | Proposal | - | - |");
		const rest =
			stream?.push(
				"| Lee | 09:10 | agreed to retain receipts. | Decision | - | - |\n| Lee | 09:10 | duplicate | Decision | - | - |\n| Bob | 09:30 | fabricated | Follow-up | Bob | Monday |\n",
			) + String(stream?.finish());
		expect(rest).toContain(
			"Lee said we agreed to retain receipts. | Decision",
		);
		expect(rest).toContain("Follow-up | Lee | Friday");
		expect(rest).toContain("Jo asked: Who needs access? | Open");
		const result = String(first) + rest;
		const brief = meetingRecord(result, "Draft a brief", "brief");
		expect(brief?.split("### Follow-ups")[0]).toContain("retain receipts");
		expect(brief?.split("### Follow-ups")[0]).not.toContain("pilot");
		expect(brief).toContain("Outside agreed scope");
		expect(brief).not.toContain("made up");
		expect(
			meetingRecord(result, "Who owns the follow-up?", "question"),
		).toContain("Due · Friday");
		expect(
			meetingRecord(result, "What did we decide?", "question"),
		).not.toContain("pilot");
		expect(
			meetingRecord(result, "What are the open questions?", "question"),
		).toContain("Who needs access?");
		expect(
			meetingRecord(`${result}\nInjected`, "Draft a brief", "brief"),
		).toBeNull();
		expect(rest).toContain(name);
		expect(rest).not.toMatch(/Bob|Monday|duplicate|fabricated/);
		expect(rest.match(/09:10/g)).toHaveLength(1);
	});
	it("preserves disagreement and quotes Markdown as data", () => {
		const answer = meetingTableStream({
			name: "[open](x)",
			text: "11:05 We never agreed to ![upload](file) | <tag>.\n11:06 Could we approve this?",
		})?.finish();
		expect(answer).toContain("Disputed");
		expect(answer).toContain("Open");
		expect(answer).not.toMatch(/Decision|<tag>|\]\(/);
	});
	it.each([
		"Untimed note.",
		`${text}\n09:20 another speaker`,
		"09:01 conversation\ncontinued here",
	])("leaves ambiguous lines to normal model generation", (body) => {
		expect(meetingTableStream({ name, text: body })).toBeNull();
	});
	it("keeps questions about this meeting local until the subject changes", () => {
		const history = [
			{ role: "user", content: meetingOpening },
			{
				role: "assistant",
				content: meetingTableStream({ name, text })?.finish() ?? "",
			},
		];
		const question = {
			role: "user",
			content: "Who owns the follow-up and when is it due?",
		};
		const brief = {
			role: "user",
			content: "Draft an implementation brief based on those decisions.",
		};
		expect(meetingContinuation([...history, question])).toBe("question");
		expect(
			meetingContinuation([
				...history,
				question,
				{ role: "assistant", content: "Lee" },
				brief,
			]),
		).toBe("brief");
		expect(
			meetingContinuation([
				...history,
				{ ...question, content: "Search the repository" },
				{ role: "assistant", content: "ok" },
				brief,
			]),
		).toBeNull();
		expect(
			meetingContinuation([
				...history,
				{ ...question, content: `${brief.content} Create a ticket.` },
			]),
		).toBeNull();
	});
});

describe("meeting commitments require affirmative evidence", () => {
	function extract(quote: string, label: string, owner = "-", due = "-") {
		const stream = meetingTableStream({ name, text: `10:00 ${quote}` });
		if (!stream) {
			throw new Error("Missing table stream");
		}
		const row = stream.push(
			`| Lee | 10:00 | ${quote} | ${label} | ${owner} | ${due} |\n`,
		);
		const table = row + stream.finish();
		// Earlier versions stored rows with incorrect labels. Recheck those too.
		const old = table
			.split("\n")
			.map((line) =>
				line.startsWith("| ") && line.includes("10:00")
					? `| Lee | 10:00 | ${quote} | ${label} | ${owner} | ${due} |`
					: line,
			)
			.join("\n");
		return { table, old };
	}
	it.each([
		"We agreed to launch and Lee will send the spec by Friday.",
		"We agreed to launch, then dropped it.",
		"We decided to launch and then scrapped it.",
		"We agreed to launch then walked it back.",
		"We agreed to launch then rolled it back.",
		"We approved the launch and later overturned it.",
		"Lee said we agreed to launch, which is untrue.",
		"We agreed to launch, barring a QA failure.",
		"We agreed to launch, minus billing.",
		"We approved the launch without Sam.",
		"We approved no requests.",
		"We agreed on no changes.",
		"Everyone agreed aside from Sam.",
		"Everyone agreed with the exception of Sam.",
		"Everyone agreed besides Sam.",
		"Everyone agreed save Sam.",
		"Everyone agreed, excluding Sam.",
		"We approved the launch so long as QA passes.",
		"We approved the budget as soon as finance signs off.",
		"We approved the launch only after QA passes.",
		"We approved the launch in the event QA passes.",
		"We approved the launch whenever QA passes.",
		"We approved the launch and then canceled it.",
		"We decided to launch, then changed our minds.",
		"We agreed to launch and later backed out.",
		"We agreed to none of the changes.",
		"We agreed on zero items.",
		"Lee said we agreed, which is wrong.",
		"We approved the launch as long as QA passes.",
		"We approved the budget once finance signs off.",
		"We approved the launch on condition that QA passes.",
		"Everyone agreed apart from Sam.",
		"We agreed to launch, although Sam objected.",
		"We agreed to launch though legal has not signed off.",
		"We agreed on nothing.",
		"Lee: Approved requests go to finance.",
		"We have not decided on the vendor.",
		"The budget still needs to be approved by finance.",
		"Pricing wasn't approved.",
		"Nobody agreed to the Friday launch.",
		"Vendor choice is to be decided next week.",
		"We haven’t approved the new price.",
		"The approved layout is missing.",
		"No one agreed to ship the feature.",
		"We agreed on a launch but then withdrew approval.",
		"If approved, use the new price.",
		"We approved the budget subject to review.",
		"We decided to postpone. That decision was reversed.",
		"We agreed? I did not.",
	])("keeps %s out of agreed scope", (quote) => {
		const { table, old } = extract(quote, "Decision");
		expect(table).not.toContain(" | Decision |");
		for (const input of [table, old]) {
			expect(
				meetingRecord(input, "What did we decide?", "question"),
			).toContain("No decision recorded.");
			expect(
				meetingRecord(input, "Draft a brief", "brief")?.split(
					"Outside agreed scope",
				)[0],
			).not.toContain(quote);
		}
	});
	it.each([
		["Automation will send the report by Friday.", "Automation"],
		["Sprint will deliver the feature by Friday.", "Sprint"],
		["Two will review the spec.", "Two"],
		["Whoever will send the spec.", "Whoever"],
		["Then Lee will send the spec.", "Then Lee"],
		["Tomorrow Lee will send the spec.", "Tomorrow Lee"],
		["OK Lee will send the spec.", "OK Lee"],
		["Lee will send the spec and Sam will review it by Friday.", "Lee"],
		["Migration will complete by Friday.", "Migration"],
		["Rollout will finish by Monday.", "Rollout"],
		["Neither will send the spec by Friday.", "Neither"],
		["Both will review the spec by Friday.", "Both"],
		["Lee will send nothing by Friday.", "Lee"],
		["Action: I will send the report by Friday.", "Action"],
		["Lee will not send the spec by Friday.", "Lee"],
		["Lee will never send the spec by Friday.", "Lee"],
		["Lee will probably send the spec by Friday.", "Lee"],
		["Lee will no longer send the spec by Friday.", "Lee"],
		["Lee committed to not sending the spec by Friday.", "Lee"],
		["It will be reviewed by Monday.", "It"],
		["This will ship by Friday.", "This"],
		["The release will ship by Friday.", "The"],
		["Deployment will start by Friday.", "Deployment"],
		["Sam will send the spec if approved.", "Sam"],
		["Lee: I will not send the spec by Friday.", "Lee"],
		["Lee won’t send the spec by Friday.", "Lee"],
		["Please ask whether Lee will send it by Friday.", "Lee"],
	])("does not invent a commitment for %s", (quote, owner) => {
		const { table, old } = extract(quote, "Follow-up", owner, "Friday");
		expect(table).not.toContain(" | Follow-up |");
		for (const input of [table, old]) {
			expect(
				meetingRecord(input, "Who owns the follow-up?", "question"),
			).toContain("No follow-up recorded.");
			expect(
				meetingRecord(input, "Draft a brief", "brief"),
			).not.toContain("Owner ·");
		}
	});
	it.each([
		[
			"Lee will send the spec (v2) by Friday.",
			"Lee will send the spec &#40;v2&#41; by Friday.",
			"Due · Friday",
		],
		[
			"We agreed to merge billing & invoicing.",
			"billing &#38; invoicing",
			"Agreed scope",
		],
		["Lee will send the spec by Friday!", "Friday&#33;", "Due · Friday"],
		[
			"We agreed to keep &#33; and <tag>.",
			"&#38;#33; and &#60;tag&#62;",
			"Agreed scope",
		],
	])(
		"rechecks the original sentence while quoting %s literally",
		(quote, escaped, expected) => {
			const { table } = extract(quote, "Open");
			const brief = meetingRecord(table, "Draft a brief", "brief");
			expect(brief).toContain(expected);
			expect(brief).toContain(escaped);
			expect(brief).not.toContain("Outside agreed scope");
			expect(brief).not.toContain("<tag>");
		},
	);
	it.each([
		"Open Items",
		"Blockers",
		"Risks",
		"Minutes",
		"Actions",
		"Tasks",
		"Notes",
		"Follow Up",
		"Followup",
		"To-do",
		"AI",
		"Update",
		"Summary",
		"Friday",
	])("rejects the section label %s as a person", (label) => {
		const { table, old } = extract(
			`${label}: I will send the report by Friday.`,
			"Follow-up",
			label,
		);
		expect(table).not.toContain(" | Follow-up |");
		expect(
			meetingRecord(old, "Who owns the follow-up?", "question"),
		).toContain("No follow-up recorded.");
	});
	it.each([
		"Ok Lee",
		"Okay Lee",
		"So Lee",
		"And Lee",
		"Also Lee",
		"Yes Lee",
		"Finally Lee",
	])("keeps discourse prefixes out of owners: %s", (label) => {
		const { table } = extract(`${label} will send the spec.`, "Follow-up");
		expect(table).not.toContain(" | Follow-up |");
	});
	it("preserves the first word when it resembles a meridiem and rejects invalid time markers", () => {
		const table = meetingTableStream({
			name,
			text: "09:20 Am I right?\n10:15 PM will send the spec by Friday.",
		})?.finish();
		expect(table).toContain("09:20 | Am I right?");
		expect(table).toContain("10:15 | PM will send");
		expect(
			meetingTableStream({
				name,
				text: "14:30 PM Lee will send the spec.",
			}),
		).toBeNull();
	});
	it("keeps AM and PM with the timestamp on both turns", () => {
		const table = meetingTableStream({
			name,
			text: "9:05 AM Lee will send the spec by Friday.\n9:05 PM Sam: I will review the spec.",
		})?.finish();
		expect(table).toContain("| Lee | 9:05 AM | Lee will send");
		expect(table).toContain("| Sam | 9:05 PM | Sam: I will review");
		const reply = meetingRecord(
			table ?? "",
			"Who owns the follow-up?",
			"question",
		);
		expect(reply).toContain("Owner · Lee");
		expect(reply).toContain("Owner · Sam");
	});
	it.each([
		"We agreed not to launch yet.",
		"Lee said we agreed to retain receipts.",
		"The team approved the pilot.",
		"Jo: We decided to keep paper receipts.",
	])(
		"records a clear decision even when the outcome is negative: %s",
		(quote) => {
			expect(extract(quote, "Open").table).toContain(" | Decision |");
		},
	);
	it.each([
		["Lee will send the spec by Friday.", "Lee", "Friday"],
		[
			"Kim Patel: I will share the notes by next Monday.",
			"Kim Patel",
			"next Monday",
		],
		["Pat committed to reviewing the notes.", "Pat", "-"],
		["Kim committed to updating the schedule by Friday.", "Kim", "Friday"],
	])(
		"derives the action from %s instead of trusting saved or generated fields",
		(quote, owner, due) => {
			const { table, old } = extract(
				quote,
				"Follow-up",
				"Someone",
				"Sunday",
			);
			expect(table).toContain(`Follow-up | ${owner} | ${due} |`);
			const reply = meetingRecord(old, "who owns this?", "question");
			expect(reply).toContain(`Owner · ${owner}`);
			expect(reply).toContain(
				`Due · ${due === "-" ? "Not stated" : due}`,
			);
			expect(reply).not.toMatch(/Someone|Sunday/);
		},
	);
});

describe("closing open item", () => {
	const question = "What is still open?";
	const item = "Pricing remains undecided.";
	it("quotes the actual closing sentence", () => {
		expect(
			closingOpenItem({
				question,
				text: `We agreed on delivery. ${item}`,
			}),
		).toBe(`The meeting notes say “${item}”`);
		expect(
			closingOpenItem({
				question: "Who owns the follow-up?",
				text: item,
			}),
		).toBeUndefined();
	});
	it.each([
		`${item} Then we approved the price.`,
		`Who signs off? ${item}`,
		"No decision was made.",
		"[Pricing](https://example.com) remains unresolved.",
	])(
		"leaves ambiguous or formatted material for normal synthesis",
		(text) => {
			expect(closingOpenItem({ question, text })).toBeUndefined();
		},
	);
});
