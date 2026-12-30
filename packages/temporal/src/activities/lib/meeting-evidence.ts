import { disputedLine } from "@repo/agent-prompts/feature-brief";
import {
	hasPastedMeetingNotes,
	meetingOpening,
	meetingPastePrefix,
	meetingTableHeader,
	referencesMeetingUpload,
} from "@repo/agent-prompts/meeting-decisions";
import {
	AI_CHAT_ATTACHMENT_TAG_CLOSE,
	AI_CHAT_ATTACHMENT_TAG_OPEN,
	formatInlineAiChatAttachmentSection,
	inspectAiChatAttachmentEntry,
} from "@repo/utils/ai-chat-attachment";

type Source = { name: string; text: string };

/** Quote an explicit open item at the end of the paste. Never extract a
 * preceding question without checking what happened afterwards. */
export function closingOpenItem(paste: { text: string; question: string }) {
	if (!/\b(?:open|unresolved)\?$/i.test(paste.question)) {
		return;
	}
	const sentences = paste.text.split(/(?<=[.!?])\s+/);
	const last = sentences.pop();
	if (
		!last ||
		!/^[\p{L}\p{N} ,’'-]{4,300}[.!]$/u.test(last) ||
		!/(?:\bno decision (?:was made|has been made|yet)|\b(?:remains?|is still) (?:undecided|unresolved|open))[.!]$/i.test(
			last,
		) ||
		/^(?:this|it|that|no decision)\b/i.test(last) ||
		sentences.some((line) =>
			/\?|\b(?:unresolved|undecided|open|pending|no decision|not decided|deferred|proposal)\b/i.test(
				line,
			),
		)
	) {
		return;
	}
	return `The meeting notes say “${last}”`;
}

export function meetingSource(
	message: string,
	documents: number,
	plain: boolean,
): Source | null {
	if (plain && !documents && hasPastedMeetingNotes(message)) {
		return {
			name: "Pasted notes",
			text: message.slice(meetingPastePrefix.length).replace(/^> /gm, ""),
		};
	}
	const opening = message.split("\n\n## Files Attached This Turn", 1)[0];
	if (
		documents !== 1 ||
		(opening !== meetingOpening && !referencesMeetingUpload(opening))
	) {
		return null;
	}
	const start = message.indexOf(AI_CHAT_ATTACHMENT_TAG_OPEN);
	if (
		start < 0 ||
		message.lastIndexOf(AI_CHAT_ATTACHMENT_TAG_OPEN) !== start ||
		!message.endsWith(AI_CHAT_ATTACHMENT_TAG_CLOSE) ||
		message.indexOf(AI_CHAT_ATTACHMENT_TAG_CLOSE) !==
			message.length - AI_CHAT_ATTACHMENT_TAG_CLOSE.length
	) {
		return null;
	}
	const entry = message.slice(start);
	if (
		message !==
		`${opening}\n\n${formatInlineAiChatAttachmentSection([entry])}`
	) {
		return null;
	}
	const info = inspectAiChatAttachmentEntry(entry);
	if (info?.status !== "extracted" || info.charCount > 12000) {
		return null;
	}
	const header =
		AI_CHAT_ATTACHMENT_TAG_OPEN +
		"\n[Uploaded Document: " +
		info.name +
		"]\n";
	if (!entry.startsWith(header)) {
		return null;
	}
	return {
		name: info.name,
		text: entry.slice(
			header.length,
			-AI_CHAT_ATTACHMENT_TAG_CLOSE.length - 1,
		),
	};
}

// Escape untrusted source text as literal Markdown, including table delimiters.
function literal(value: string) {
	return value.replace(
		/[\\`*_{}[\]()<>|&~!$]/g,
		(c) => `&#${c.charCodeAt(0)};`,
	);
}

// Decode exactly one layer for classification only. Never render this value.
// Preserve literal references like "&amp;" or "&#33;" from the original notes.
function readLiteral(value: string) {
	return value.replace(/&#(\d{2,3});/g, (entity, code) => {
		const character = String.fromCharCode(Number(code));
		return literal(character) === entity ? character : entity;
	});
}

// Only promote an affirmative clause. A word like "approved" can also
// describe a pending request, a condition or the object being discussed.
const namedSpeaker =
	/^([\p{Lu}][\p{L}’'-]*(?: [\p{Lu}][\p{L}’'-]*){0,2})(?::\s*| (?=said |asked |proposed |suggested |confirmed |will |committed |agreed |decided |approved ))/u;
// A title-cased word is not sufficient attribution. Exclude section
// headings, timing prefixes, pronouns and common non-person subjects.
const anonymousSubject =
	/^(?:a|an|the|this|that|it|there|these|those|we|you|they|he|she|i|someone|somebody|anyone|anybody|nobody|everyone|everybody|each|either|neither|both|another|others?|some|any|many|few|several|most|one|two|three|no|none|nothing|all|never|not|who(?:ever)?|what|when|where|why|how|if|unless|without|maybe|perhaps|pending|once|unapproved)\b/i;
const nonPerson =
	/^(?:open items?|blockers?|risks?|minutes|actions?|tasks?|owners?|notes?|to[ -]?dos?|reminders?|agenda|follow[ -]?ups?|next|decisions?|proposals?|updates?|summary|migration|rollout|automation|sprint|deployment|release|budget|pricing|vendor|project|plan|build|feature|system|service|work|scope|approval|launch|team|tbd)\b/i;
const discourseOrTimePrefix =
	/^(?:am|pm|ok(?:ay)?|so|and|also|yes|finally|then|later|now|today|tomorrow|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
function namedActor(candidate?: string) {
	return candidate &&
		!anonymousSubject.test(candidate) &&
		!nonPerson.test(candidate) &&
		!discourseOrTimePrefix.test(candidate) &&
		candidate.split(" ").every((part) => /\p{Ll}/u.test(part))
		? candidate
		: undefined;
}
const deadline =
	/\bby ((?:next |this )?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|today|tomorrow|EOD|\d{4}-\d\d-\d\d))[.!]?$/i;

// Keep forecasts and passive constructions out of named assignments.
// Unknown verbs remain available for review alongside their original quotes.
const actionVerbs = new Set(
	`add arrange ask build call check circulate clarify close collect complete
confirm contact coordinate create deliver deploy design discuss distribute
document draft email finalise finalize finish fix follow gather implement
investigate lead merge notify open organise organize own post prepare present
provide publish raise reach remove report review revise run schedule send
share submit summarise summarize take talk test track update validate verify
write`.split(/\s+/),
);
function isActionVerb(phrase: string) {
	// Require an object or complement, not just a forecast and a date.
	const word =
		/^([a-z]+) (?!by\b|on\b|at\b|in\b|today\b|tomorrow\b|next\b|this week\b)\S/i
			.exec(phrase)?.[1]
			.toLowerCase();
	if (!word) {
		return false;
	}
	if (actionVerbs.has(word)) {
		return true;
	}
	if (!word.endsWith("ing")) {
		return false;
	}
	const stem = word.slice(0, -3);
	return actionVerbs.has(stem) || actionVerbs.has(`${stem}e`);
}

function evidence(text: string, label?: string) {
	const subject = namedSpeaker.exec(text);
	const name = namedActor(subject?.[1]);
	const speaker = name ?? "-";
	const unassigned = (category: string) => ({
		category,
		speaker,
		owner: "-",
		due: "-",
	});
	if (
		disputedLine(text) ||
		/\b(?:disagree\w*|objected|dissent\w*|opposed|rejected|unresolved|undecided|withdrawn|withdrew|reversed|rescinded|cancell?ed|revoked|backed out|changed (?:our|their|my) minds?|wrong|incorrect|false|nobody|no one|never|did not|didn['’]t)\b/i.test(
			text,
		)
	) {
		return unassigned("Disputed");
	}
	if (text.includes("?")) {
		return unassigned("Open");
	}
	if (
		/\b(?:propos(?:e|ed|al)|suggest(?:ed|ion)?|might|could|consider|should|if|unless|subject to|pending|maybe|perhaps|would|in principle|tentatively|provisionally|conditionally)\b/i.test(
			text,
		)
	) {
		return unassigned("Proposal");
	}
	// A compound or conditional statement needs a reader to resolve its scope.
	if (
		// One row cannot safely assign the second clause's deadline to
		// the first actor. Allow conjunctions in simple objects.
		/\b(?:and|or)\b.*\b(?:will|committed|agreed|decided|approved)\b/i.test(
			text,
		) ||
		/[,—]|\b(?:then|later|without|barring|minus)\b/i.test(text) ||
		/[.;!]\s+/.test(text.replace(/&#\d{1,7};/g, " ")) ||
		/\b(?:but|except(?:ion|ions)?|apart from|aside from|excluding|besides|other than|save for|however|although|though|despite|awaiting|assuming|provided|providing|contingent|conditional|on condition|(?:as|so) long as|as soon as|in the event|once|when(?:ever)?|after|until|depending|requires?|upon|nothing|none|zero|no one|neither|not yet|no longer)\b/i.test(
			text,
		)
	) {
		return unassigned("Review");
	}
	const attributed = name && subject ? text.slice(subject[0].length) : text;
	const speakerPrefix = subject?.[0].includes(":");
	const spoken = attributed.replace(/^(?:said|confirmed) (?:that )?/i, "");
	// Only accept a stated outcome. "Everyone agreed" followed by an
	// exception or a speaker label followed by an adjective isn't one.
	const decision =
		/^(?:agreed (?:not to|to|on|that)|decided (?:not to|to|on|that|against)|approved) (?!no\b)\S/i;
	const report =
		/^(?:we|the team|the group|everyone|i) (?:(?:have|has) )?(.+)$/i.exec(
			spoken,
		);
	if (
		(report && decision.test(report[1])) ||
		(name && !speakerPrefix && decision.test(attributed))
	) {
		return unassigned("Decision");
	}
	// Require the named actor to commit to an action. A model-provided owner
	// or a pronoun in a forecast is not evidence of an assignment.
	const action =
		name &&
		(speakerPrefix
			? /^I (?:will|committed to) (.+)$/i
			: /^(?:will|committed to) (.+)$/i
		).exec(attributed);
	if (
		name &&
		action &&
		!/\b(?:not|no|none|nobody|nowhere|probably|possibly|likely|only if|won't|won’t|unable)\b/i.test(
			action[1],
		) &&
		isActionVerb(action[1])
	) {
		return {
			category: "Follow-up",
			speaker,
			owner: name,
			due: deadline.exec(text)?.[1] ?? "-",
		};
	}
	// A refusal, forecast or pending approval isn't an open question just
	// because a model (or a previous extraction) supplied that label.
	if (/\b(?:will|committed to|agreed|approved|decided)\b/i.test(text)) {
		return unassigned("Review");
	}
	return {
		...unassigned(
			label === "Open" || label === "Proposal" ? label : "Review",
		),
		needsModel: true,
	};
}

export function meetingTableStream(source: Source) {
	// A timestamp must uniquely identify a single transcript line. Prose and
	// ambiguous timestamps retain ordinary generation instead of guessing a span.
	const remaining = new Map<string, string>();
	for (const line of source.text.split(/\r?\n/)) {
		if (!line.trim()) {
			continue;
		}
		const row =
			/^\s*\[?((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?: (?:AM|PM|am|pm)(?!\s+(?:will|committed)\b))?)\]?\s+(.+?)\s*$/.exec(
				line,
			);
		if (
			!row ||
			(row[1].includes(" ") && !/^(?:0?[1-9]|1[0-2]):/.test(row[1])) ||
			row[2].length > 500 ||
			remaining.has(row[1]) ||
			remaining.size >= 60
		) {
			return null;
		}
		remaining.set(row[1], row[2]);
	}
	if (!remaining.size) {
		return null;
	}
	let buffer = "";
	let started = false;
	function row(time: string, fields: string[]) {
		const text = remaining.get(time);
		if (!text) {
			return "";
		}
		remaining.delete(time);
		const prefix = started
			? ""
			: `${meetingTableHeader}\n| --- | --- | --- | --- | --- | --- |\n`;
		started = true;
		const { speaker, category, owner, due } = evidence(text, fields[3]);
		const cells = [speaker, time, text, category, owner, due].map(literal);
		return `${prefix}| ${cells.join(" | ")} |\n`;
	}
	function consume(line: string) {
		const fields = line
			.trim()
			.replace(/^\||\|$/g, "")
			.split("|")
			.map((cell) => cell.trim());
		if (fields.length !== 6) {
			return "";
		}
		return row(fields[1], fields);
	}
	const complete = Array.from(remaining.values()).every(
		(text) => !("needsModel" in evidence(text)),
	);
	return {
		complete,
		push(delta: string) {
			const lines = (buffer + delta).split("\n");
			buffer = lines.pop() ?? "";
			return lines.map(consume).join("");
		},
		finish() {
			const last = consume(buffer);
			return (
				last +
				Array.from(remaining.keys(), (time) => row(time, [])).join("") +
				"\nSource · " +
				literal(source.name) +
				" (timestamps in the notes)"
			);
		},
		reset() {
			buffer = "";
		},
	};
}

// The saved answer carries the evidence after the inline upload is gone.
// Treat chat history as untrusted text. Only quote complete, literal table
// cells. Never reinterpret a relative deadline or infer an accepted proposal.
export function meetingRecord(
	table: string,
	question: string,
	kind: "brief" | "question",
) {
	const [heading, divider, ...lines] = table.split("\n");
	const source = lines.pop();
	if (
		heading !== meetingTableHeader ||
		divider !== "| --- | --- | --- | --- | --- | --- |" ||
		!source?.startsWith("Source · ") ||
		!source.endsWith(" (timestamps in the notes)") ||
		lines.pop() !== "" ||
		!lines.length ||
		lines.length > 60
	) {
		return null;
	}
	if (/[\\`*_{}[\]<>~!$]/.test(table)) {
		return null;
	}
	const decisions: string[] = [];
	const actions: string[] = [];
	const open: string[] = [];
	const pending: string[] = [];
	let disputed = false;
	for (const line of lines) {
		const cells = line.split("|").map((cell) => cell.trim());
		const [, , time, quote, previous] = cells;
		if (
			cells.length !== 8 ||
			cells[0] ||
			cells[7] ||
			!/^\d\d?:\d\d(?::\d\d)?(?: [AaPp][Mm])?$/.test(time) ||
			!quote
		) {
			return null;
		}
		// Recheck older tables. A stale label must not invent or upgrade a commitment.
		const checked = evidence(readLiteral(quote), previous);
		const { owner, due } = checked;
		const category =
			checked.category === previous || checked.category === "Disputed"
				? checked.category
				: "Review";
		const item = `- **${time}** · ${quote}`;
		if (category === "Decision") {
			decisions.push(item);
		} else if (category === "Follow-up") {
			actions.push(
				`${item}  \n  Owner · ${owner === "-" ? "Not stated" : owner}   ·   Due · ${due === "-" ? "Not stated" : due}`,
			);
		} else if (category === "Open") {
			open.push(item);
		} else {
			if (category === "Disputed") {
				disputed = true;
			}
			pending.push(`${item} (${category})`);
		}
	}
	const scope = disputed
		? "Confirm the disputed points before treating these decisions as final."
		: "";
	const blocks: string[] = [];
	const section = (title: string, entries: string[]) => {
		if (entries.length) {
			blocks.push(`### ${title}\n\n${entries.join("\n")}`);
		}
	};
	if (kind === "brief") {
		blocks.push("## Implementation brief");
		if (scope) {
			blocks.push(scope);
		}
		section(
			disputed ? "Decisions to verify" : "Agreed scope",
			decisions.length ? decisions : ["No decision recorded."],
		);
		section("Follow-ups", actions);
		section("Open questions", open);
		section("Outside agreed scope", pending);
	} else if (/\b(?:decide|decisions|agree)\b/i.test(question)) {
		if (scope) {
			blocks.push(scope);
		}
		blocks.push(decisions.join("\n") || "No decision recorded.");
	} else if (/open questions/i.test(question)) {
		blocks.push(open.join("\n") || "No open questions recorded.");
	} else {
		blocks.push(actions.join("\n") || "No follow-up recorded.");
	}
	return [...blocks, source].join("\n\n");
}
