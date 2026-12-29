interface ActionCardMessage {
	role: string;
	content?: string;
	isStreaming?: boolean;
	isError?: boolean;
	cancelledAt?: string;
	truncated?: unknown;
	toolsFailed?: unknown;
	pendingConfirmation?: unknown;
	limit?: unknown;
}

/** Only offer follow-up actions on a completed project answer. */
export function shouldShowAssistantActionCards(
	message: ActionCardMessage,
	attachedProjectId: string | undefined | null,
): boolean {
	return (
		message.role === "assistant" &&
		!message.isStreaming &&
		!message.isError &&
		!message.cancelledAt &&
		!message.truncated &&
		!message.toolsFailed &&
		!message.pendingConfirmation &&
		!message.limit &&
		Boolean(message.content?.trim()) &&
		Boolean(attachedProjectId)
	);
}
