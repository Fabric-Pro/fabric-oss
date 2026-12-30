import {
	isPlainChatTurn,
	resolveIntentUserMessage,
} from "./attachment-fast-path";
import type { OrchestratorWorkflowInput } from "./types";

export const STELLA_EXPLANATION_PATCH = "orch-stella-explanation-v1";

// Shared with the intake activity. Keep this module pure for workflow replay.
export function isDefinitionQuestion(message: string): boolean {
	if (message.length > 160) {
		return false;
	}
	const text = message.trim().replace(/[?.]$/, "").toLowerCase();
	const topic =
		/^(?:what is|what are|what['’]s|define|explain) (.+)$/
			.exec(text)?.[1]
			?.replace(
				/ and (?:what is|what['’]s) (?:its purpose|the purpose of it)$/,
				"",
			) ??
		/^how (?:does|do) (.+) work$/.exec(text)?.[1] ??
		/^what (?:does|do) (.+) mean$/.exec(text)?.[1];
	if (!topic || !/^[a-z][a-z0-9+#-]*(?: [a-z0-9+#-]+){0,7}$/.test(topic)) {
		return false;
	}
	// Leave references, compound tasks and requests for workspace data to intake.
	return !/\b(?:this|that|these|those|it|its|they|them|their|his|her|he|she|my|our|we|you|your|me|above|here|there|previous|current|latest|attached|project|workspace|company|document|file|ticket|status|and|or|then|also|send|create|update|delete|remove|deploy|publish|run|change|edit|assign|merge|push)\b/.test(
		topic,
	);
}

export function refersToPastConversation(message: string) {
	return /\b(?:remember|last|earlier|recent|recently|before|yesterday|discussed|discuss|chats?|sessions?|conversations?|decisions?|agreed|previously|history|recall)\b/i.test(
		message,
	);
}

// Keep product and visual guidance, references to prior work and requests
// for organizational facts on the regular path.
const productOrVisual =
	/\b(?:fabric|stella|genie|loom|settings|connections?|workflows?|agents?|models?|prompts?|diagrams?|mermaid|charts?)\b/i;
const workReference =
	/\d|#|\b(?:today|tomorrow|meetings?|notes?|plans?|teams?|roadmap|deadlines?|launch|release|documents?|files?|tickets?|issues?|projects?|customers?|repository|repos?|jira|github|slack)\b/i;
const actionOrReference =
	/\b(?:search|fetch|find|check|list|email|schedule|upload|download|next|first|second|same|other|again|i|us|who|where|when|why)\b/i;
export function isSelfContainedExplanation(message: string): boolean {
	return (
		isDefinitionQuestion(message) &&
		!refersToPastConversation(message) &&
		!productOrVisual.test(message) &&
		!workReference.test(message) &&
		!actionOrReference.test(message)
	);
}

export const visualTopic =
	/\b(?:flowcharts?|graphs?|plots?|visuals?|frames?|slides?|dashboards?|excalidraw|whiteboards?)\b/i;

// Apply the same exclusions to a generic “how” or “why” question as to
// a definition. Normalize only the subject for classification, never the
// text sent to the model. Definite references still need the full context.
export function isStandaloneExplanation(question: string): boolean {
	if (question.length > 160 || visualTopic.test(question)) {
		return false;
	}
	if (isSelfContainedExplanation(question)) {
		return true;
	}
	const subject = /^(?:why use|what does|how does) (an? [^?\r\n]+)\?$/i.exec(
		question.trim(),
	)?.[1];
	return !!subject && isSelfContainedExplanation(`Explain ${subject}`);
}

// Recognize only a formatting suffix on an otherwise standalone definition.
// Keep the original message for model input and workflow routing.
export function isSingleSentenceDefinition(message: string): boolean {
	if (message.length > 200) {
		return false;
	}
	const question =
		/^([^?\r\n]{1,160}\?) +(?:answer|reply) in (?:one|1) sentence[.!]?$/i.exec(
			message.trim(),
		)?.[1];
	return !!question && isStandaloneExplanation(question);
}

// Separate from isPlainDefinitionTurn: this affects product copy only,
// never admission to tools, memory, or the clarification step.
export const STELLA_PRODUCT_HINT_PATCH = "orch-stella-product-hint-v1";
export function isGeneralOpening(message: string): boolean {
	return (
		isStandaloneExplanation(message) || isSingleSentenceDefinition(message)
	);
}

export function isPlainDefinitionTurn(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	return (
		!input.policyContext &&
		isPlainChatTurn(input, companyHint) &&
		isSelfContainedExplanation(resolveIntentUserMessage(input))
	);
}

// Only trim the stock product overview when “this” has a single, clear
// antecedent. This never skips intake, memory, or workspace retrieval.
export function continuesGeneralExplanation(
	message: string,
	history: readonly { role: string; content: string }[] | undefined,
): boolean {
	if (
		history?.length !== 2 ||
		history[0].role !== "user" ||
		history[1].role !== "assistant" ||
		!history[1].content.trim() ||
		!isSelfContainedExplanation(history[0].content) ||
		productOrVisual.test(history[1].content)
	) {
		return false;
	}
	const question = message.trim();
	return (
		/^how (?:does|can) (?:this|that|it) (?:work|help|apply)(?: [a-z-]+){0,10}\?$/i.test(
			question,
		) &&
		!productOrVisual.test(question) &&
		!workReference.test(question) &&
		!actionOrReference.test(question) &&
		!refersToPastConversation(question) &&
		!/\b(?:my|our|we|your|you|workspace|company|attached|and|then|also|here|there|product|app)\b/i.test(
			question,
		)
	);
}
