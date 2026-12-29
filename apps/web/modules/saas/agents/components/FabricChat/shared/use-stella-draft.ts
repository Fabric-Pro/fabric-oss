import {
	type PromptStarter,
	readStarterDraft,
	starterDraft,
} from "@saas/prompts/lib/prompt-starters";
import { type SetStateAction, useCallback, useMemo, useState } from "react";

type Draft = { starter: PromptStarter | null; notes: string };

function restore(value: string): Draft {
	return readStarterDraft(value) ?? { starter: null, notes: value };
}

function message({ starter, notes }: Draft) {
	return starter ? starterDraft(starter, notes) : notes;
}

// Keep the existing send, retry and draft-persistence contract. Only the
// composer edits notes separately, without trimming them between keystrokes.
export function useStellaDraft(initialInput = "") {
	const [draft, setDraft] = useState(() => restore(initialInput));
	const input = useMemo(() => message(draft), [draft]);
	const setInput = useCallback((next: SetStateAction<string>) => {
		setDraft((current) => {
			const value =
				typeof next === "function" ? next(message(current)) : next;
			return value === message(current) ? current : restore(value);
		});
	}, []);
	const editNotes = useCallback(
		(notes: string) => setDraft((current) => ({ ...current, notes })),
		[],
	);
	return {
		input,
		setInput,
		notes: draft.notes,
		editNotes,
		starter: draft.starter && {
			name: draft.starter.name,
			question: draft.starter.question,
			prompt: input,
			remove: () => setDraft({ starter: null, notes: draft.notes }),
			editPrompt: () => setDraft({ starter: null, notes: input }),
		},
	};
}
