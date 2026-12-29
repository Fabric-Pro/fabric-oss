/**
 * Whether the chat's last turn holds a `confirm_changes` call that nothing
 * has answered yet: its confirm card is on its way (Fizzy #2946). Reads both
 * shapes the chat keeps a call in — an action execution message, or an
 * assistant message's `toolCalls` — and its answer as a later message that
 * names the call.
 */
export function hasUnansweredConfirmCall(
	messages: ReadonlyArray<unknown> | null | undefined,
): boolean {
	if (!messages) {
		return false;
	}
	const answered = new Set<string>();
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as {
			role?: unknown;
			id?: unknown;
			name?: unknown;
			toolCallId?: unknown;
			actionExecutionId?: unknown;
			toolCalls?: unknown;
			isActionExecutionMessage?: () => boolean;
		} | null;
		if (!message) {
			continue;
		}
		if (message.role === "user") {
			return false;
		}
		for (const id of [message.toolCallId, message.actionExecutionId]) {
			if (typeof id === "string") {
				answered.add(id);
			}
		}
		const calls: Array<{ id: unknown; name: unknown }> = [];
		if (
			typeof message.isActionExecutionMessage === "function" &&
			message.isActionExecutionMessage()
		) {
			calls.push({ id: message.id, name: message.name });
		} else if (Array.isArray(message.toolCalls)) {
			for (const raw of message.toolCalls as Array<{
				id?: unknown;
				name?: unknown;
				function?: { name?: unknown };
			} | null>) {
				calls.push({
					id: raw?.id,
					name: raw?.name ?? raw?.function?.name,
				});
			}
		}
		for (const call of calls) {
			if (
				call.name === "confirm_changes" &&
				typeof call.id === "string" &&
				!answered.has(call.id)
			) {
				return true;
			}
		}
	}
	return false;
}
