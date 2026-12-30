import {
	type Evidence,
	readProjectEvidence,
} from "@saas/prompts/lib/project-evidence";
import {
	type PromptStarter,
	readStarterDraft,
	starterDraft,
} from "@saas/prompts/lib/prompt-starters";
import { type SetStateAction, useCallback, useMemo, useState } from "react";

type Draft = {
	evidence?: Evidence;
	starter: PromptStarter | null;
	notes: string;
};

function restore(value: string): Draft {
	const project = readProjectEvidence(value);
	if (project) {
		return { starter: null, ...project };
	}
	return readStarterDraft(value) ?? { starter: null, notes: value };
}

function message({ starter, notes, evidence }: Draft) {
	if (evidence) {
		return `${notes}\n\n${evidence.suffix}`;
	}
	return starter ? starterDraft(starter, notes) : notes;
}

// Keep the existing send, retry and draft-persistence contract. Only the
// composer edits notes separately, without trimming them between keystrokes.
const emptyDraft: Draft = { starter: null, notes: "" };

// The engines can stay mounted across a history switch. Key updates by the
// thread that issued them, including a late preparation failure restoring text.
// Keep unsent drafts only in this mounted chat, never in browser storage.
export function useStellaDraft(
	initialInput = "",
	conversationId?: string | null,
) {
	const key = conversationId ?? null;
	const [drafts, setDrafts] = useState(
		() => new Map([[key, restore(initialInput)]]),
	);
	const draft = drafts.get(key) ?? emptyDraft;
	const setDraft = useCallback(
		(next: SetStateAction<Draft>) => {
			setDrafts((current) => {
				const previous = current.get(key) ?? emptyDraft;
				const value =
					typeof next === "function" ? next(previous) : next;
				if (value === previous) {
					return current;
				}
				const updated = new Map(current);
				if (value.starter || value.evidence || value.notes) {
					updated.set(key, value);
				} else {
					updated.delete(key);
				}
				return updated;
			});
		},
		[key],
	);
	const input = useMemo(() => message(draft), [draft]);
	const setInput = useCallback(
		(next: SetStateAction<string>) => {
			setDraft((current) => {
				const value =
					typeof next === "function" ? next(message(current)) : next;
				return value === message(current) ? current : restore(value);
			});
		},
		[setDraft],
	);
	const editNotes = useCallback(
		(notes: string) => setDraft((current) => ({ ...current, notes })),
		[setDraft],
	);
	return {
		input,
		setInput,
		notes: draft.notes,
		editNotes,
		evidence: draft.evidence && {
			data: draft.evidence,
			remove: () => setDraft({ starter: null, notes: draft.notes }),
			editPrompt: () => setDraft({ starter: null, notes: input }),
		},
		isMeetingStarter: draft.starter?.id === "meeting",
		starter: draft.starter && {
			name: draft.starter.name,
			question: draft.starter.question,
			prompt: input,
			remove: () => setDraft({ starter: null, notes: draft.notes }),
			editPrompt: () => setDraft({ starter: null, notes: input }),
		},
	};
}
