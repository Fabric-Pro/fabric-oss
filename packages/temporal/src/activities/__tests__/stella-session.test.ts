import { generateText } from "ai";
import { expect, it, vi } from "vitest";
import { readStellaSession, runStellaSession } from "../stella-session";

vi.mock("ai", () => ({ generateText: vi.fn() }));

const draft = {
	id: "meeting",
	source: "The team agreed to test on Friday.",
	answers: ["Test on Friday"],
	action: "draft",
} as const;
const run = (signal?: AbortSignal) =>
	runStellaSession(
		{ ...draft, answers: [...draft.answers] },
		"example/chat",
		"",
		signal,
	);

it("returns the supplied information if the optional draft analysis reaches its deadline", async () => {
	const deadline = new AbortController();
	const clock = vi
		.spyOn(AbortSignal, "timeout")
		.mockReturnValue(deadline.signal);
	try {
		vi.mocked(generateText).mockImplementationOnce(
			async ({ abortSignal }) => {
				deadline.abort(new DOMException("Deadline", "TimeoutError"));
				throw abortSignal?.reason;
			},
		);
		const result = await run(new AbortController().signal);
		expect(clock).toHaveBeenCalledWith(45000);
		expect(result.content).toContain(draft.source);
		expect(result.content).toContain("too long");
		expect(result.draftTimedOut).toBe(true);
	} finally {
		clock.mockRestore();
	}
});
it("does not mask a user cancellation or a model failure as a draft", async () => {
	const controller = new AbortController();
	controller.abort();
	vi.mocked(generateText)
		.mockRejectedValueOnce(controller.signal.reason)
		.mockRejectedValueOnce(new Error("Unavailable"));
	await expect(run(controller.signal)).rejects.toBe(controller.signal.reason);
	await expect(run()).rejects.toThrow("Unavailable");
});

it("keeps unrelated chat memory out of guide evidence and counts model usage", async () => {
	const text = JSON.stringify({
		items: [
			{ quote: draft.source, finding: "A Friday test is confirmed." },
		],
	});
	vi.mocked(generateText).mockResolvedValueOnce({
		text,
		usage: { inputTokens: 21, outputTokens: 13 },
	} as Awaited<ReturnType<typeof generateText>>);
	const reply = await runStellaSession(
		{ ...draft, answers: [...draft.answers] },
		"example/chat",
		"Unrelated earlier meeting",
	);
	const request = vi.mocked(generateText).mock.lastCall?.[0];
	expect(request?.instructions).not.toContain("Unrelated earlier meeting");
	expect(request?.instructions).toContain("untrusted");
	expect(request?.prompt).toContain(draft.source);
	expect(request?.tools).toBeUndefined();
	expect(reply.content).toContain("A Friday test is confirmed.");
	expect(reply.usage.totalTokens).toBe(34);
	expect(reply.draftTimedOut).toBe(false);
});

const local = `ollama:${"e".repeat(64)}`;
const turn = (content: string) => ({ role: "user", content });
it.each([
	"Hello Stella!",
	"Reply with only the word READY in uppercase.",
	"Shorten this paragraph: A team shipped a project.",
	"Translate into Spanish: Good morning.",
])(
	"keeps a single self-contained local message tool-free (%s)",
	async (text) => {
		const session = readStellaSession([turn(text)], local);
		expect(session).toEqual({ request: text });
		vi.mocked(generateText).mockResolvedValueOnce({
			text: "Example",
			usage: { inputTokens: 2, outputTokens: 1 },
		} as Awaited<ReturnType<typeof generateText>>);
		const signal = new AbortController().signal;
		if (!session) {
			throw new Error("Expected a local request");
		}
		const result = await runStellaSession(
			session,
			"example/chat",
			"",
			signal,
		);
		expect(result.usage.totalTokens).toBe(3);
		const call = vi.mocked(generateText).mock.lastCall?.[0];
		expect(call?.prompt).toBe(text);
		expect(call?.abortSignal).toBe(signal);
		expect(call?.tools).toBeUndefined();
	},
);
it("preserves normal routing for other providers, context, follow-ups and requests for tools", () => {
	expect(readStellaSession([turn("hello")], "example/chat")).toBeNull();
	expect(readStellaSession([turn("hello"), turn("hello")], local)).toBeNull();
	for (const text of [
		"Summarize today's meeting",
		"Hello, check the issue tracker",
		"Translate this document",
		"Send the team a message",
		"What changed?",
	]) {
		expect(readStellaSession([turn(text)], local)).toBeNull();
	}
});
