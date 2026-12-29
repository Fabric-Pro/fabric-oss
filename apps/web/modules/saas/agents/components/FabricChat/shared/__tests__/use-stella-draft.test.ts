import {
	promptStarters,
	readStarterDraft,
	starterDraft,
	stellaConversationTitle,
} from "@saas/prompts/lib/prompt-starters";
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useStellaDraft } from "../use-stella-draft";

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
