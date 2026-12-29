export type ChatEngine = "direct" | "orchestrator" | "research";

// New Stella chats share one tool loop. Only a deliberate research request
// starts a long-running report. Keep the recorded transport for older threads
// because each transport restores its own history, approvals and checkpoints.
export function resolveChatEngine(input: {
	deepResearch: boolean;
	conversationEngine: ChatEngine | null;
	isAgentInstance: boolean;
}): ChatEngine {
	if (input.isAgentInstance) {
		return "direct";
	}
	return (
		input.conversationEngine ??
		(input.deepResearch ? "research" : "orchestrator")
	);
}

/**
 * The engine a stored conversation was created on, read from its metadata.
 * A conversation without a recognised `mode` predates the field and was a
 * Direct thread, so it records as `direct`.
 */
export function conversationEngineFromMetadata(metadata: unknown): ChatEngine {
	const mode =
		metadata && typeof metadata === "object"
			? (metadata as { mode?: unknown }).mode
			: undefined;
	if (mode === "orchestrator" || mode === "research") {
		return mode;
	}
	return "direct";
}

// Keep every Stella effort on the iterative loop. Old "planner" settings
// requested the most deliberate response, but replay belongs to workflows.
export function stellaExecutionMode(
	reasoning: "lite" | "balanced" | "deep" | "planner",
) {
	switch (reasoning) {
		case "lite":
			return "fast";
		case "deep":
		case "planner":
			return "accurate";
		default:
			return "iterative";
	}
}
