import { localChatName } from "@repo/ai/lib/answer-model-info";
import {
	isDefinitionQuestion,
	isSingleSentenceDefinition,
	isStandaloneExplanation,
} from "../../workflows/orchestrator/stella-explanation";
import { isInlineVisualRequest } from "../shared/stella-grounding";

// A direct explanation can use prior turns to resolve references. Keep
// intake for commands, missing references and requests for workspace data.
export function isExplanatoryQuestion(
	message: string,
	followUp: boolean,
): boolean {
	if (
		!followUp &&
		(isDefinitionQuestion(message) ||
			isStandaloneExplanation(message) ||
			isSingleSentenceDefinition(message))
	) {
		return true;
	}
	const text = message.trim();
	if (text.length > 500 || /[\r\n`;<>{}]/.test(text) || !text.endsWith("?")) {
		return false;
	}
	if (
		/\b(?:my|our|previous|latest|attached|project|workspace|company|document|file|ticket|status|then|also|send|create|update|delete|remove|deploy|publish|run|change|edit|assign|merge|push|schedule|email|upload|download|search|fetch|find|please|you|your)\b/i.test(
			text,
		)
	) {
		return false;
	}
	if (
		!followUp &&
		/\b(?:this|that|these|those|it|its|they|them|above|here|there)\b/i.test(
			text.split(/\s+and\s+/i)[0],
		)
	) {
		return false;
	}
	const questions = text.slice(0, -1).split(/\?\s*/);
	return questions.every((q) =>
		/^(?:what (?:is|are|does|do)|how (?:can|do|does|would|should)|why (?:is|are|does|do)|when (?:should|does)|what['’]s) \S/i.test(
			q,
		),
	);
}

// Both kinds of plain turns can go straight to the answer with current
// evidence. They still use selected tools and the normal permission checks.
export function isFocusedChat(message: string, followUp: boolean) {
	return (
		isExplanatoryQuestion(message, followUp) ||
		isInlineVisualRequest(message.trim(), followUp)
	);
}

export function explanationOptions(
	provider: unknown,
	deployment: string | null | undefined,
	message: string,
	followUp: boolean,
) {
	if (
		provider === "CUSTOM" &&
		localChatName(deployment) &&
		!/\b(?:step[- ]by[- ]step|think (?:hard|deeply|carefully)|reasoning|in depth)\b/i.test(
			message,
		) &&
		(deployment === "qwen3.8:27b" || deployment === "gemma4:12b"
			? isExplanatoryQuestion(message, followUp)
			: isFocusedChat(message, followUp))
	) {
		return { openai: { reasoningEffort: "none" as const } };
	}
	return undefined;
}
