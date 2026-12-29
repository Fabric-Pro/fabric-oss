/**
 * How each assistant engine is told about what it recalls from earlier
 * conversations and runs, resolved from the Prompt Library.
 *
 * The wording is not code: it is the `orchestrator_memory_context` and
 * `direct_chat_memory_context` SYSTEM prompts, editable per user, project or
 * organization, with the seeded bodies used when nothing is bound or a bound
 * body will not render. Only the recalled data comes from code. Lookup,
 * rendering and the fallback are `resolveBoundPromptText`'s.
 *
 * Resolved inside activities, so prompt lookup adds no command to
 * any workflow's history.
 */

import {
	DIRECT_CHAT_MEMORY_FALLBACK_BODY,
	DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY,
} from "@repo/utils/direct-chat-memory-prompt";
import {
	ORCHESTRATOR_MEMORY_FALLBACK_BODY,
	ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY,
} from "@repo/utils/orchestrator-memory-prompt";
import {
	type BoundPromptScope,
	loadBoundPrompt,
	resolveBoundPromptText,
} from "./bound-prompt";
import { renderBoundPromptBody } from "./render-bound-prompt-body";

// Focused turns still need all preferences, historical cautions and
// recalled facts. Trim only the stock tutorial, before interpolating data.
const focusedBody = ORCHESTRATOR_MEMORY_FALLBACK_BODY.split(
	"\n---\n## Memory-Enhanced Capabilities",
)[0];

/** Resolve one binding per turn, including any retries to fit the context window. */
export async function loadOrchestratorMemoryPrompt(
	scope: BoundPromptScope,
	focused: boolean,
) {
	const prompt = await loadBoundPrompt({
		agentKey: ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY,
		scope,
	});
	const stock =
		!prompt || prompt.version.content === ORCHESTRATOR_MEMORY_FALLBACK_BODY;
	const body =
		focused && stock
			? focusedBody
			: (prompt?.version.content ?? ORCHESTRATOR_MEMORY_FALLBACK_BODY);
	return async (variables: Record<string, unknown>) => {
		if (focused && stock && !variables.has_memory) {
			return "";
		}
		const rendered = await renderBoundPromptBody({
			body,
			format: prompt?.format ?? "HANDLEBARS",
			fallbackBody: ORCHESTRATOR_MEMORY_FALLBACK_BODY,
			variables,
			escape: false,
			logTag: ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY,
		});
		return rendered.text.trim();
	};
}

/** Trusted guidance only: the recalled executions are fenced elsewhere. */
export async function resolveDirectChatMemoryPrompt(
	scope: BoundPromptScope,
): Promise<string> {
	const resolved = await resolveBoundPromptText({
		agentKey: DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY,
		fallbackBody: DIRECT_CHAT_MEMORY_FALLBACK_BODY,
		variables: {},
		scope,
		escape: false,
	});
	return resolved.text.trim();
}
