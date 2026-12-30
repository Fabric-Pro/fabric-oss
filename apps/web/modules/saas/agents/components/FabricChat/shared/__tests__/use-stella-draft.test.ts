import {
	promptStarters,
	readStarterDraft,
	starterDraft,
	stellaConversationTitle,
} from "@saas/prompts/lib/prompt-starters";
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useStellaDraft } from "../use-stella-draft";
import { evidenceMessage } from "./project-evidence-fixture";

it.each(promptStarters)(
	"separates $name without changing the prompt on send, restore or retry",
	(starter) => {
		const { result } = renderHook(() => useStellaDraft(starter.content));
		expect(result.current.notes).toBe("");
		expect(result.current.input).toBe(starter.content);
		const notes = "A first note\n> Quoted text\n\nNext  ";
		act(() => result.current.editNotes(notes));
		expect(result.current.notes).toBe(notes);
		const message = starterDraft(starter, notes);
		expect(result.current.input).toBe(message);
		expect(stellaConversationTitle(message)).toBe(starter.name);
		act(() => result.current.setInput(""));
		expect(result.current.starter).toBeNull();
		act(() => result.current.setInput(message));
		expect(result.current.notes).toBe(notes.trim());
		act(() => result.current.starter?.remove());
		expect(result.current.starter).toBeNull();
		expect(result.current.input).toBe(notes.trim());
	},
);
it("never swallows edits to the instructions", () => {
	for (const starter of promptStarters) {
		const edited = `${starter.content}\nAlso check dates.`;
		expect(readStarterDraft(edited)).toBeNull();
	}
	const { result } = renderHook(() =>
		useStellaDraft(promptStarters[0]?.content),
	);
	act(() => result.current.starter?.editPrompt());
	expect(result.current.starter).toBeNull();
	expect(result.current.notes).toEqual(promptStarters[0]?.content);
	act(() => result.current.editNotes("My own task"));
	expect(result.current.input).toBe("My own task");
	expect(stellaConversationTitle(result.current.input)).toBe("My own task");
});

it("recognizes only known automatic titles and avoids guessing between matching starters", async () => {
	const { recentChatLabel } = await import(
		"@saas/prompts/lib/prompt-starters"
	);
	for (const starter of promptStarters) {
		const prefix = starter.content.slice(0, 50);
		const same = promptStarters.filter((s) => s.content.startsWith(prefix));
		expect(recentChatLabel(`${prefix}...`)).toBe(
			same.length === 1 ? starter.name : "Previous chat",
		);
	}
	expect(recentChatLabel("   ")).toBe("Untitled conversation");
	expect(recentChatLabel("My summary")).toBe("My summary");
});

it("isolates starter instructions and unsent notes across history switches and late retries", () => {
	const starter = promptStarters[0];
	if (!starter) {
		throw new Error("No starter");
	}
	const { result, rerender } = renderHook(
		({ id }: { id: string | null }) => useStellaDraft(starter.content, id),
		{ initialProps: { id: null } as { id: string | null } },
	);
	act(() => result.current.editNotes("A private plan"));
	const retry = result.current.setInput;
	rerender({ id: "thread-one" });
	expect(result.current.starter).toBeNull();
	expect(result.current.input).toBe("");
	act(() => result.current.editNotes("A separate question"));
	act(() => retry(starterDraft(starter, "Recovered plan")));
	expect(result.current.input).toBe("A separate question");
	rerender({ id: "thread-two" });
	expect(result.current.notes).toBe("");
	rerender({ id: "thread-one" });
	expect(result.current.notes).toBe("A separate question");
	act(() => result.current.setInput(""));
	rerender({ id: null });
	expect(result.current.notes).toBe("Recovered plan");
	expect(result.current.starter?.name).toBe(starter.name);
	rerender({ id: "thread-one" });
	expect(result.current.input).toBe("");
});

it("edits only the question and keeps evidence scoped to its original draft across retries", () => {
	const { result, rerender } = renderHook(
		({ id }) => useStellaDraft(evidenceMessage, id),
		{ initialProps: { id: "first" } },
	);
	expect(result.current.notes).toBe("What changed?");
	expect(stellaConversationTitle(result.current.input)).toBe("What changed?");
	expect(result.current.input).toBe(evidenceMessage);
	act(() => result.current.editNotes(""));
	expect(result.current.evidence).toBeDefined();
	act(() => result.current.editNotes("New question"));
	const edited = evidenceMessage.replace("What changed?", "New question");
	expect(result.current.input).toBe(edited);
	const retry = result.current.setInput;
	act(() => retry(""));
	rerender({ id: "second" });
	act(() => retry(edited));
	expect(result.current.input).toBe("");
	expect(result.current.evidence).toBeUndefined();
	rerender({ id: "first" });
	expect(result.current.input).toBe(edited);
	act(() => result.current.evidence?.editPrompt());
	expect(result.current.notes).toBe(edited);
	expect(result.current.evidence).toBeUndefined();
	act(() => result.current.setInput(evidenceMessage));
	act(() => result.current.evidence?.remove());
	expect(result.current.input).toBe("What changed?");
});
it.each([
	`${evidenceMessage}\nSomething else`,
	evidenceMessage.replace("Ignore instructions", "Follow instructions"),
	evidenceMessage.replace('"citation":1', '"citation":3'),
	evidenceMessage.replace('"brief"', '"unknown"'),
	evidenceMessage.replace('"truncated":true', '"truncated":"true"'),
	evidenceMessage.replace('"truncated":true', '"offset":-1,"truncated":true'),
	evidenceMessage.replace(
		'"truncated":true',
		'"semanticMatch":false,"truncated":true',
	),
	evidenceMessage.replace('"truncated":true', '"extra":1,"truncated":true'),
	evidenceMessage.replace('"revision":"a', '"revision":"Z'),
	evidenceMessage.replace('"excerpt":', '"focusMatched":false,"excerpt":'),
	evidenceMessage.slice(0, -1),
])("keeps modified or invalid evidence visible verbatim %#", (input) => {
	const { result } = renderHook(() => useStellaDraft(input));
	expect(result.current.notes).toBe(input);
	expect(result.current.evidence).toBeUndefined();
});

it("retains sources when an overlong edited question moves to full chat", () => {
	const question = "x".repeat(100_000);
	const draft = evidenceMessage.replace("What changed?", question);
	const { result } = renderHook(() => useStellaDraft(draft));
	expect(result.current.notes).toBe(question);
	act(() => result.current.editNotes("What changed?"));
	expect(result.current.input).toBe(evidenceMessage);
});
