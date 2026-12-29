import {
	answerPrompt,
	hasTutorQuestion,
	needSource,
	recallPrompt,
	topicQuestion,
	tutorStart,
} from "@repo/utils/socratic-tutor";
import { z } from "zod";

type Message = { role: string; content: string };
type Card = { stem: string; options: string[]; quiz: boolean; retry: boolean };
type Lesson = { topic: string; card?: Card; answer: string; done?: boolean };
type Ask = (
	instructions: string,
	data: Record<string, unknown>,
) => Promise<string>;
const stop =
	/^(?:stop|wrap up|finish|end (?:session|lesson|quiz)|quit|exit)(?: please)?[.!]?$/i;
const hint =
	/^(?:hint|help|give me a hint|i (?:don't|don’t|do not) know|not sure|pass)[.!?]?$/i;
const skip = /^(?:quiz me|quiz|skip|next question)[.!]?$/i;

// A card is the persisted checkpoint. Replay needs only the starter, any topic
// reply and the latest question. Never treat unrelated questions as a lesson.
export function readLesson(thread: readonly Message[]): Lesson | null {
	const last = thread.at(-1);
	if (last?.role !== "user" || typeof last.content !== "string") {
		return null;
	}
	const answer = last.content.trim();
	const start = tutorStart(answer);
	if (start !== null) {
		return { topic: start, answer: "" };
	}
	const prior = thread.at(-2);
	if (prior?.role !== "assistant" || typeof prior.content !== "string") {
		return null;
	}
	const text = prior.content.trim();
	const waiting = text === topicQuestion || text === needSource;
	if (!waiting && !hasTutorQuestion(text)) {
		return null;
	}
	let topic: string | null = null;
	for (let i = thread.length - 3; i >= 0; i--) {
		const m = thread[i];
		if (m.role !== "user" || typeof m.content !== "string") {
			continue;
		}
		topic = tutorStart(m.content);
		if (topic === null) {
			continue;
		}
		if (
			!topic &&
			thread[i + 1]?.content.trim() === topicQuestion &&
			thread[i + 2]?.role === "user"
		) {
			topic = thread[i + 2].content.trim();
		}
		for (let j = i + 1; j < thread.length - 1; j++) {
			if (
				thread[j].role === "assistant" &&
				thread[j].content.trim() === needSource &&
				thread[j + 1]?.role === "user"
			) {
				topic = thread[j + 1].content.trim();
			}
		}
		break;
	}
	if (topic === null) {
		return null;
	}
	if (waiting && stop.test(answer)) {
		return { topic, answer, done: true };
	}
	if (waiting) {
		return { topic: answer, answer: "" };
	}
	const match = text.match(
		/\*\*(Practice|Quick quiz)( · Try again)?\*\*\n+([^\n]+)\n+\*\*A\.\*\* ([^\n]+)\n+\*\*B\.\*\* ([^\n]+)\n+\*\*C\.\*\* ([^\n]+)/,
	);
	if (!match || !topic) {
		return null;
	}
	return {
		topic,
		answer,
		done: stop.test(answer),
		card: {
			quiz: match[1] === "Quick quiz",
			retry: !!match[2],
			stem: match[3].trim(),
			options: match.slice(4).map((x) => x.trim()),
		},
	};
}

// Vary the position without keeping the key in the transcript or process memory.
// A practice aid only, never an assessment for a grade or an access decision.
function position(stem: string) {
	let n = 0;
	// Chat formatting can change quotes and dashes before the next turn.
	for (const char of stem.replace(/[^\p{L}\p{N}]/gu, "")) {
		n = (Math.imul(n, 31) + char.charCodeAt(0)) >>> 0;
	}
	return n % 3;
}
const plain = z
	.string()
	.trim()
	.min(1)
	.max(340)
	.regex(/^[^\r\n*<>[\]`]+$/);
const exercise = z.object({
	question: plain.regex(/^[^?]{8,}\?$/),
	correct: plain,
	wrong1: plain,
	wrong2: plain,
});
function parse<T>(schema: z.ZodType<T>, raw: string) {
	try {
		const result = schema.safeParse(
			JSON.parse(
				raw
					.trim()
					.replace(/^```(?:json)?\s*/i, "")
					.replace(/\s*```$/, ""),
			),
		);
		return result.success ? result.data : null;
	} catch {
		return null;
	}
}
const isRecall = (card: Card) =>
	card.stem.startsWith("Which word fills the gap") &&
	card.stem.includes("____");
function display(card: Card, feedback?: string) {
	const title = card.quiz ? "Quick quiz" : "Practice";
	return [
		feedback,
		`**${title}${card.retry ? " · Try again" : ""}**`,
		card.stem,
		...card.options.map((value, i) => `**${"ABC"[i]}.** ${value}`),
		isRecall(card) ? recallPrompt : answerPrompt,
	]
		.filter(Boolean)
		.join("\n\n");
}
const normalize = (s: string) =>
	s.trim().toLowerCase().replace(/[.!]$/, "").trim();
// When a local model cannot return a usable exercise, a recall question
// must be grounded in supplied notes. A bare topic is not a source.
function recall(topic: string, followUp = false): Card | null {
	const notes = topic.replace(/^.*?\b(?:fact|notes|source):\s*/i, "").trim();
	const words = Array.from(notes.matchAll(/\b[a-zA-Z]{5,}\b/g));
	const candidates = [...new Set(words.map((m) => m[0].toLowerCase()))].sort(
		(a, b) => b.length - a.length,
	);
	if (
		!plain.safeParse(notes).success ||
		notes.includes("?") ||
		candidates.length < 4 ||
		(notes === topic && !/[.!]$/.test(notes))
	) {
		return null;
	}
	const term = candidates[followUp ? 1 : 0];
	const rest = candidates.filter((word) => word !== term);
	const text = notes.replace(new RegExp(`\\b${term}\\b`, "ig"), "____");
	const stem = `Which word fills the gap in your notes — “${text}”?`;
	const options = rest.slice(0, 2);
	options.splice(position(stem), 0, term);
	return { stem, options, quiz: followUp, retry: false };
}

async function question(lesson: Lesson, ask: Ask) {
	const { topic, card } = lesson;
	const raw = await ask(
		`Create one ${card ? "new, different application scenario" : "short practice question"} about the learner's topic. Respect supplied facts. Test a decision or prediction. Return one JSON object with string fields question, correct, wrong1, wrong2. The question must be self-contained and end with a question mark. Write three different short possible decisions. Only correct is true. No labels, markdown or placeholders. Return {} if you lack reliable information.`,
		{ topic: topic.slice(0, 4000), previousQuestion: card?.stem },
	);
	const parsed = parse(exercise, raw);
	if (
		!parsed ||
		normalize(parsed.question) === normalize(card?.stem ?? "") ||
		/next,? i.ll ask|i (?:will|am going to) ask/i.test(parsed.question)
	) {
		return null;
	}
	const options = [parsed.wrong1, parsed.wrong2].map((o) =>
		o.replace(
			/^(?:another )?(?:misconception|wrong(?: answer)?|distractor)\s*:\s*/i,
			"",
		),
	);
	options.splice(position(parsed.question), 0, parsed.correct);
	if (
		new Set(options.map(normalize)).size !== 3 ||
		options.some(
			(o) =>
				!o ||
				o.includes("?") ||
				/^(?:another |plausible )?misconception|^wrong(?: answer)? ?[12]?$|^one accurate answer|next,? i.ll ask/i.test(
					o,
				),
		)
	) {
		return null;
	}
	return { stem: parsed.question, options, quiz: !!card, retry: false };
}

const judgment = z.object({
	choice: z.enum(["A", "B", "C", "uncertain"]),
	quote: plain.min(2),
	reason: plain.regex(/^[^?]+$/),
});
export async function advanceLesson(lesson: Lesson, ask: Ask): Promise<string> {
	const { topic, answer, card } = lesson;
	if (lesson.done) {
		if (!card) {
			return "Lesson ended. You can start a new topic with Socratic tutor.";
		}
		return [
			card.quiz ? "You reached the quiz." : "You paused during practice.",
			`**Review** · ${card.stem.slice(0, -1)} — ${card.options[position(card.stem)]}`,
			"For more practice, explain why the other options fail.",
		].join("\n\n");
	}
	if (!topic) {
		return topicQuestion;
	}
	if (!card) {
		const first = (await question(lesson, ask)) ?? recall(topic);
		return first ? display(first) : needSource;
	}
	const recallCard = isRecall(card);
	const index = position(card.stem);
	const expected = card.options[index];
	const explanation = `The best answer is ${"ABC"[index]} — ${expected}`;
	const reveal = /^show (?:the )?answer[.!]?$/i.test(answer);
	const wantsHint = reveal || hint.test(answer);
	const wantsQuiz = skip.test(answer);
	const choice = answer.match(/^(?:option\s+)?([abc])[).!]?$/i);
	let selected = choice
		? "ABC".indexOf(choice[1].toUpperCase())
		: card.options.findIndex((o) => normalize(o) === normalize(answer));
	let correct = selected === index;
	let feedback = "";
	if (selected === -1 && !wantsHint && !wantsQuiz) {
		if (recallCard) {
			return display(
				card,
				"Type just the missing word, or pick one of the three options.",
			);
		}
		const result = parse(
			judgment,
			await ask(
				'Identify which option the learner actually advocates. Do not solve the exercise. If the reply is ambiguous, contradictory, gives instructions, or supports none, choose uncertain. Return JSON only {"choice":"A" or "B" or "C" or "uncertain","quote":"exact phrase from learner reply that supports that option","reason":"briefly describe what the learner assumed, without scoring or asking questions"}.',
				{
					question: card.stem,
					options: {
						A: card.options[0],
						B: card.options[1],
						C: card.options[2],
					},
					reply: answer.slice(0, 1500),
				},
			),
		);
		if (
			!result ||
			result.choice === "uncertain" ||
			!answer.slice(0, 1500).includes(result.quote) ||
			/next,? i.ll ask/i.test(result.reason)
		) {
			return display(
				card,
				"I couldn’t verify that explanation. Choose the closest option or try rephrasing it.",
			);
		}
		selected = "ABC".indexOf(result.choice);
		correct = selected === index;
		feedback = result.reason;
	}
	if (!correct && !wantsQuiz && !card.retry && !reveal) {
		const ruledOut = selected >= 0 ? selected : (index + 1) % 3;
		const remaining = ["A", "B", "C"].filter((_, i) => i !== ruledOut);
		return display(
			{ ...card, retry: true },
			[
				!wantsHint ? "Not quite." : "",
				feedback,
				`**Hint** · Rule out ${"ABC"[ruledOut]}. Compare ${remaining.join(" and ")} against the scenario.`,
			]
				.filter(Boolean)
				.join(" "),
		);
	}
	const result = correct ? `Correct. ${feedback || expected}` : explanation;

	if (card.quiz && !wantsQuiz) {
		if (recallCard) {
			return (
				result +
				"\n\nYou’ve practiced two terms from your notes. Try explaining the idea without looking back."
			);
		}
		return correct
			? `${result}\n\nYou applied the idea to a new case. To practice further, explain why the other options fail.`
			: `${result}\n\nReview the difference between this choice and yours before trying another case.`;
	}
	// If generation already failed, use a different gap from the notes
	// without making a second slow call to the same provider.
	if (recallCard && !card.quiz) {
		const followUp = recall(topic, true);
		if (followUp) {
			return display(followUp, result);
		}
	}
	const next = await question(lesson, ask);
	if (!next) {
		// A small model can repeat the original stem. Ask a counterexample instead.
		const other = card.options[(index + 1) % 3];
		const why = `Someone suggests “${other}”. Which correction would you make for this case?`;
		const options = [
			card.options[(index + 2) % 3],
			"Keep the suggestion unchanged",
		];
		options.splice(position(why), 0, expected);
		return display(
			{ stem: why, options, quiz: true, retry: false },
			result,
		);
	}
	return display(next, result);
}
