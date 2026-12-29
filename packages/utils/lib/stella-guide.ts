// Each interview has an explicit entry point. A normal chat, an edited prompt
// or an ordinary document review should never enter this state machine.
export const guides = {
	discovery: {
		title: "Requirements discovery",
		source: "What did a customer say or do?",
		fields: ["Customer need", "Success measure"],
		questions: [
			"What was the customer trying to accomplish when this happened?",
			"What observable change would show the problem is solved?",
		],
	},
	prd: {
		title: "Document review",
		source: "Paste the requirement or document excerpt you want to review.",
		fields: ["Intended behavior", "Boundary case"],
		questions: [
			"What outcome should a reader be able to verify?",
			"Which exception or boundary case must the wording cover?",
		],
	},
	meeting: {
		title: "Meeting analysis",
		source: "Paste your meeting notes or transcript.",
		fields: ["Confirmed decisions", "Next steps"],
		questions: [
			"Which decisions were confirmed, if any?",
			"Which follow-ups have a confirmed owner or due date?",
		],
	},
	brief: {
		title: "Feature planning",
		source: "Who needs this feature and what are they trying to do?",
		fields: ["First release", "Acceptance check"],
		questions: [
			"What is the smallest useful change, and what should wait?",
			"What example should pass before the team ships it?",
		],
	},
} as const;
export type GuideId = keyof typeof guides;
export function isGuideId(id: string): id is GuideId {
	return Object.hasOwn(guides, id);
}
export function guideDraft(id: GuideId, notes = "") {
	const start = `Guide me through ${guides[id].title.toLowerCase()}. Ask one question at a time, then let me review the answers before drafting in chat. Leave external records unchanged.`;
	return notes.trim()
		? `${start}\n\nReference material:\n${notes.trim().replace(/^/gm, "> ")}`
		: start;
}
export function guideStart(text: string) {
	for (const id of Object.keys(guides) as GuideId[]) {
		const start = guideDraft(id);
		if (text.trim() === start) {
			return { id, source: "" };
		}
		const prefix = `${start}\n\nReference material:\n`;
		if (text.startsWith(prefix)) {
			const quoted = text.slice(prefix.length).trimEnd();
			if (
				quoted.startsWith("> ") &&
				quoted
					.split("\n")
					.every((line) => line.startsWith("> ") || line === ">")
			) {
				return { id, source: quoted.replace(/^> ?/gm, "").trim() };
			}
		}
	}
	return null;
}
export const guideSteps = [
	"Add context",
	"Question 1 of 2",
	"Question 2 of 2",
	"Review answers",
] as const;
export const guideReview = "Ready to draft from these answers?";
export function guideCheckpoint(content: string) {
	const text = content.trim();
	for (const id of Object.keys(guides) as GuideId[]) {
		const g = guides[id];
		if (!text.startsWith(`**${g.title} · `)) {
			continue;
		}
		const ends = [g.source, ...g.questions, guideReview];
		const step = guideSteps.findIndex(
			(label, i) =>
				text.startsWith(`**${g.title} · ${label}**\n\n`) &&
				text.endsWith(ends[i]),
		);
		if (step >= 0) {
			return { id, step };
		}
	}
	return null;
}
export function guideActions(step: number) {
	if (step === 0) {
		return ["Cancel guide"];
	}
	return step === 3
		? ["Create draft", "Back", "Cancel guide"]
		: ["Skip", "Back", "Cancel guide"];
}

export function guideAwaitingReply(summary: string) {
	return Object.values(guides).some(({ title }) => {
		const i = summary.lastIndexOf(`**${title} · `);
		return i !== -1 && guideCheckpoint(summary.slice(i)) !== null;
	});
}

// Keep the editable starter, the server's bounded read and the worker's
// clarity check aligned. A custom message follows normal project chat.
export const projectBriefStarters = {
	en: "Summarize this project from its available sources. Cite the source for each key fact and distinguish decisions from proposals. Flag missing or conflicting evidence and suggest the next three actions. If you cannot read the sources, say so. Make no changes.",
	de: "Fasse dieses Projekt anhand seiner verfügbaren Quellen zusammen. Belege jede Kernaussage und trenne Entscheidungen von Vorschlägen. Nenne Lücken oder Widersprüche und schlage drei nächste Schritte vor. Sage, wenn du die Quellen nicht lesen kannst. Ändere nichts.",
} as const;
export function isProjectBriefStarter(message: string) {
	return Object.values(projectBriefStarters).some(
		(starter) => starter === message.trim(),
	);
}

// Brief requests run without tool results. Supply the actual source list
// even when the model omits it. Only handle standalone, numeric citations
// in prose, leaving Markdown links, code and array indices alone.
export function formatProjectBrief(
	answer: string,
	titles: readonly string[],
	message: string,
	notes?: readonly string[],
) {
	if (!titles.length || !answer.trim()) {
		return answer;
	}
	const prose = answer.replace(
		/(?:```[\s\S]*?```|`[^`\n]*`)| \[(\d+)\](?=$|[.,;!?\s])/gu,
		(match, index: string | undefined) =>
			index && (Number(index) < 1 || Number(index) > titles.length)
				? ""
				: match,
	);
	const label =
		message.trim() === projectBriefStarters.de
			? "Verwendete Quellen"
			: "Sources consulted";
	const entries = titles.map(
		(title, i) =>
			`[${i + 1}] \`${title.replaceAll("`", "’")}\`${notes?.[i] ? ` — ${notes[i]}` : ""}`,
	);
	return `${prose.trimEnd()}\n\n**${label}**\n\n${entries.join("  \n")}`;
}
