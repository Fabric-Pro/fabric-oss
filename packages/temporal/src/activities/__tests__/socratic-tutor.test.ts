import {
	hasTutorQuestion,
	tutorOpening,
	tutorWithTopic,
} from "@repo/utils/socratic-tutor";
import { expect, it, vi } from "vitest";
import { advanceLesson, readLesson } from "../socratic-tutor";

const exercise = JSON.stringify({
	question: "What can happen if a payment times out?",
	correct: "It may have succeeded",
	wrong1: "It always fails",
	wrong2: "It never reaches the server",
});
const quiz = JSON.stringify({
	question: "The confirmation for an order disappeared. What should you do?",
	correct: "Check the existing order",
	wrong1: "Place another order",
	wrong2: "Assume failure",
});
const start = tutorWithTopic("> Retrying payments");
const user = (content: string) => ({ role: "user", content });
const assistant = (content: string) => ({ role: "assistant", content });
function session() {
	const messages: ReturnType<typeof user>[] = [];
	const ask = vi.fn(
		async (_instructions: string, _data: Record<string, unknown>) =>
			exercise,
	);
	async function send(content: string) {
		messages.push(user(content));
		const state = readLesson(JSON.parse(JSON.stringify(messages)));
		if (!state) {
			throw new Error("Session lost");
		}
		const text = await advanceLesson(state, ask);
		messages.push(assistant(text));
		return text;
	}
	return { ask, send, messages };
}
it("waits for a topic and an answer, gives one hint, then verifies a different case after reload", async () => {
	const { ask, send, messages } = session();
	expect(await send(tutorOpening)).toBe("What would you like to learn?");
	expect(ask).not.toHaveBeenCalled();
	const question = await send("Retrying payments");
	expect(question.match(/\?/g)).toHaveLength(1);
	expect(question).not.toContain("Next,");
	expect(hasTutorQuestion(question)).toBe(true);
	const retry = await send("It always fails");
	expect(retry).toContain("Hint");
	expect(retry).not.toContain("Correct.");
	ask.mockResolvedValueOnce(quiz);
	const next = await send("It may have succeeded");
	expect(next).toContain("Quick quiz");
	expect(next).not.toContain("What can happen");
	const answer = next.match(
		/\*\*([ABC])\.\*\* Check the existing order/,
	)?.[1];
	expect(answer).toBeTruthy();
	expect(await send(answer ?? "")).toContain("applied");
	expect(ask).toHaveBeenCalledTimes(2);
	expect(readLesson([...messages, user("New request")])).toBeNull();
});
it("checks a typed reply, explains two misses, ends on wrap up and never takes over ordinary questions", async () => {
	const { ask, send, messages } = session();
	const question = await send(start);
	const wrong = question.match(/\*\*([ABC])\.\*\* It always fails/)?.[1];
	expect(wrong).toBeTruthy();
	ask.mockResolvedValueOnce(
		JSON.stringify({
			choice: wrong,
			quote: "never reached",
			reason: "A timeout says nothing about processing.",
		}),
	);
	expect(
		await send("It never reached the server because of the timeout"),
	).toContain("nothing about processing");
	expect(await send("It always fails")).toContain("The best answer");
	expect(await send("Wrap up.")).not.toContain("?");
	expect(readLesson([...messages, user("new task")])).toBeNull();
	expect(
		readLesson([user("hello"), assistant("How can I help?"), user("A")]),
	).toBeNull();
});
it("never grades unverified text, quotes from another answer, or a malformed model response", async () => {
	const { ask, send } = session();
	await send(start);
	for (const raw of [
		"Next, I’ll ask",
		JSON.stringify({
			choice: "B",
			quote: "something else",
			reason: "Great job",
		}),
	]) {
		ask.mockResolvedValueOnce(raw);
		expect(await send("always safe")).toContain("couldn’t verify");
	}
	expect(await send("Hint")).toContain("Try again");
});
it("recovers from malformed cards and repeated questions without exposing raw generations", async () => {
	const { ask, send } = session();
	ask.mockResolvedValueOnce("Next, I'll ask a question");
	expect(await send(start)).toContain("short example");
	await send("A payment may go through even if the response is lost.");
	const next = await send("It may have succeeded");
	expect(next).toContain("Someone suggests");
	expect(hasTutorQuestion(next)).toBe(true);
	expect(await send("It may have succeeded")).toContain("applied");
});
it("falls back to supplied notes for placeholder choices and can finish without calling the model again", async () => {
	const { ask, send } = session();
	ask.mockResolvedValueOnce(
		exercise.replace("It always fails", "another misconception"),
	);
	const first = await send(
		tutorWithTopic(
			"> Notes: A triangle has three straight sides and three angles.",
		),
	);
	expect(first).toContain("Which word fills the gap");
	expect(first).not.toContain("misconception");
	expect(await send("Wrap up")).toContain("Review");
	expect(ask).toHaveBeenCalledTimes(1);
});
it("verifies a free response without providing the correct answer to the classifier", async () => {
	const { ask, send } = session();
	const first = await send(start);
	const choice = first.match(/\*\*([ABC])\.\*\* It may have succeeded/)?.[1];
	ask.mockResolvedValueOnce(
		JSON.stringify({
			choice,
			quote: "already processed",
			reason: "The server may have processed the payment.",
		}),
	).mockResolvedValueOnce(quiz);
	expect(await send("It was possibly already processed.")).toContain(
		"Correct.",
	);
	expect(ask.mock.calls[1]?.[1]).not.toHaveProperty("expected");
	expect(await send("Hint")).toContain("Try again");
	expect(await send("Show answer")).toContain("best answer");
	expect(ask).toHaveBeenCalledTimes(3);
});

it("keeps the answer key across chat punctuation normalization and gives a different recall quiz without another request", async () => {
	const { ask, send, messages } = session();
	ask.mockResolvedValueOnce("{}");
	const first = await send(
		tutorWithTopic(
			"> Notes: A triangle has three straight sides and three angles. A square has four equal sides and four right angles.",
		),
	);
	const letter = first.match(/\*\*([ABC])\.\*\* triangle/)?.[1];
	expect(letter).toBeTruthy();
	messages[1].content = first.replaceAll("—", "-").replace(/[“”]/g, '"');
	expect(await send("I think it may be a shape.")).toContain(
		"Type just the missing word",
	);
	const quiz = await send(letter ?? "");
	expect(quiz).toContain("Correct.");
	expect(quiz).toContain("Quick quiz");
	expect(quiz).toContain("A triangle has three ____ sides");
	expect(await send("straight")).toContain("Correct.");
	expect(ask).toHaveBeenCalledTimes(1);
});
