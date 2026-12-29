"use client";

import { AssistantRunContext } from "@saas/shared/components/copilot/AssistantRunContext";

/**
 * Custom `Messages` component for `<CopilotSidebar Messages={…}>`.
 *
 * Replaces CopilotKit's default Messages component so the AI Assistant
 * sidebar renders SSR-hydrated history **directly from React state**
 * instead of pushing it through `agent.messages`. Eliminates the
 * staging hydration flake (~1 in 5 reloads ended up with empty
 * sidebar) — CopilotKit's agent lifecycle is unreliable in production,
 * and any solution that depends on `agent.messages` being a stable
 * source of truth is fragile.
 *
 * # Data sources
 *
 *   1. **Historical** — `useHydratedMessages()` context, populated by
 *      `<HydratedMessagesProvider>` from the SSR-loaded conversation
 *      blob and refreshed as replies persist. Persistent across CopilotKit's internal
 *      agent swaps because it lives outside CopilotKit.
 *   2. **Live**   — `useCopilotChatSession().messages`, the standard
 *      live store CopilotKit owns, republished by the surface's single
 *      `useCopilotChatInternal()` instance. New turns the user sends,
 *      plus any streaming assistant turn, flow through this path
 *      normally.
 *
 * Shared ids synchronize history and live order. Within each gap, history-only
 * rows precede live-only rows.
 * Duplicate ids keep the historical copy.
 *
 * # Why not use the default `messages` prop on MessagesProps
 *
 * Looking at the default `Messages.tsx` in @copilotkit/react-ui:
 *   const { messages: visibleMessages } = useCopilotChatInternal();
 *   const messages = [...initialMessages, ...visibleMessages];
 *
 * The default ignores the `messages` prop entirely and reads from the
 * internal hook. So this component reads the same store (through the
 * shared session provider) + our historical context, then renders via
 * the same `RenderMessage` /
 * `AssistantMessage` / `UserMessage` pipeline the default uses — full
 * compatibility with our customized `<CopilotAssistantMessage>` and
 * `<CopilotUserMessage>` renderers.
 *
 * # What this DOESN'T do
 *
 *   - Does NOT push anything into `agent.messages`. The hydrator is
 *     gone.
 *   - Does NOT race against `connectAgent`'s wipe / pruning. We don't
 *     touch the agent's messages at all.
 *   - Does NOT depend on `useAgent`'s provisional → real swap behavior.
 *     Whatever the agent's internal state, our historical messages stay
 *     on screen.
 */

import { type MessagesProps, useChatContext } from "@copilotkit/react-ui";
import { useCopilotChatSession } from "@saas/shared/components/copilot/CopilotChatSessionProvider";
import { useCopilotReplyRatingState } from "@saas/shared/components/copilot/CopilotReplyRatingContext";
import { useEffect, useMemo, useRef } from "react";
import {
	SystemMessage,
	type SystemMessageOutcome,
} from "../../../../../components/ai-elements/SystemMessage";
import {
	type HydratedMessage,
	useHydratedMessages,
} from "./HydratedMessagesContext";

/**
 * Type-guard for the operation-result metadata shape persisted by
 * `buildOperationResultMessage` (#1412 PR1). System-role messages
 * without this shape fall back to CopilotKit's default render path —
 * we only intercept the rows we know how to render.
 */
function isOperationResultMessage(
	message: AguiMessage,
): message is AguiMessage & {
	metadata: {
		kind: "operation_result";
		outcome: SystemMessageOutcome;
		artifact?: { label: string; url: string };
	};
} {
	const meta = (message as { metadata?: unknown }).metadata as
		| { kind?: unknown; outcome?: unknown }
		| undefined
		| null;
	if (!meta || typeof meta !== "object") {
		return false;
	}
	if (meta.kind !== "operation_result") {
		return false;
	}
	const outcome = meta.outcome;
	return (
		outcome === "success" ||
		outcome === "failure" ||
		outcome === "partial" ||
		outcome === "cancelled"
	);
}

/**
 * Minimal AGUI-compatible message shape. CopilotKit's `RenderMessage`
 * dispatches off the `role` field and is fine with extra fields like
 * `toolCalls` / `attachments` — the renderer in
 * `messages/AssistantMessage` reads them duck-typed.
 *
 * We keep the SSR blob's extra fields intact so attachments / tool
 * calls / status indicators all render correctly through our existing
 * customized assistant message renderer.
 */
type AguiMessage = {
	id: string;
	role: "user" | "assistant" | "system";
	content: string;
};

function toAguiMessage(raw: HydratedMessage): AguiMessage | null {
	const m = raw as {
		id?: unknown;
		role?: unknown;
		content?: unknown;
	};
	const id = typeof m.id === "string" ? m.id : null;
	const role =
		m.role === "user" || m.role === "assistant" || m.role === "system"
			? m.role
			: null;
	const content = typeof m.content === "string" ? m.content : "";
	if (!id || !role) {
		return null;
	}
	// Spread the full raw blob so downstream renderers can read extra
	// fields (toolCalls, attachments, status, timestamp). The required
	// AGUI fields are explicitly set last to guarantee shape.
	return { ...(raw as object), id, role, content } as AguiMessage;
}

function makeInitialMessages(
	initial: string | string[] | undefined,
): AguiMessage[] {
	if (!initial) {
		return [];
	}
	const arr = Array.isArray(initial) ? initial : [initial];
	return arr.map((message) => ({
		id: message,
		role: "assistant" as const,
		content: message,
	}));
}

/**
 * Same `useScrollToBottom` semantics as the default Messages component
 * (scroll-to-bottom on new user messages, MutationObserver to keep up
 * with streaming token-by-token assistant turns). Lifted verbatim from
 * `@copilotkit/react-ui/.../Messages.tsx` so behavior matches.
 */
function useScrollToBottom(messages: AguiMessage[]) {
	const messagesEndRef = useRef<HTMLDivElement>(null);
	const messagesContainerRef = useRef<HTMLDivElement | null>(null);
	const isProgrammaticScrollRef = useRef(false);
	const isUserScrollUpRef = useRef(false);

	const scrollToBottom = () => {
		if (messagesContainerRef.current && messagesEndRef.current) {
			isProgrammaticScrollRef.current = true;
			messagesContainerRef.current.scrollTop =
				messagesContainerRef.current.scrollHeight;
		}
	};

	const handleScroll = () => {
		if (isProgrammaticScrollRef.current) {
			isProgrammaticScrollRef.current = false;
			return;
		}
		if (messagesContainerRef.current) {
			const { scrollTop, scrollHeight, clientHeight } =
				messagesContainerRef.current;
			isUserScrollUpRef.current = scrollTop + clientHeight < scrollHeight;
		}
	};

	useEffect(() => {
		const container = messagesContainerRef.current;
		if (container) {
			container.addEventListener("scroll", handleScroll);
		}
		return () => {
			if (container) {
				container.removeEventListener("scroll", handleScroll);
			}
		};
	}, []);

	useEffect(() => {
		const container = messagesContainerRef.current;
		if (!container) {
			return;
		}
		const mutationObserver = new MutationObserver(() => {
			if (!isUserScrollUpRef.current) {
				scrollToBottom();
			}
		});
		mutationObserver.observe(container, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		return () => mutationObserver.disconnect();
	}, []);

	// Scroll-to-bottom trigger: re-fire when the number of USER messages
	// grows (a new user send happened). We deliberately don't trigger on
	// assistant messages — those stream in token-by-token and the
	// MutationObserver above already keeps the view at the bottom while
	// they grow. Re-deriving the count in the deps array (rather than
	// from a useMemo) keeps the per-render cost ~O(messages.length) but
	// avoids extra hook overhead for a single integer.
	let userMessageCount = 0;
	for (const m of messages) {
		if (m.role === "user") {
			userMessageCount += 1;
		}
	}
	useEffect(() => {
		isUserScrollUpRef.current = false;
		scrollToBottom();
	}, [userMessageCount]);

	return { messagesEndRef, messagesContainerRef };
}

export const CustomMessages = ({
	inProgress,
	children,
	RenderMessage,
	AssistantMessage,
	UserMessage,
	ErrorMessage,
	ImageRenderer,
	onRegenerate,
	onCopy,
	onThumbsUp,
	onThumbsDown,
	messageFeedback,
	markdownTagRenderers,
	chatError,
}: MessagesProps) => {
	const { labels } = useChatContext();
	const { messages: liveMessages, interrupt } = useCopilotChatSession();
	const hydrated = useHydratedMessages();

	const initialGreetings = useMemo(
		() => makeInitialMessages(labels.initial),
		[labels.initial],
	);

	// Convert SSR-loaded historical messages to AGUI shape. The context
	// keys its value off `(ssrConversationId, activeConversationId)`, so
	// the result is stable across renders for as long as those ids stay
	// the same. When the user clicks "Start a new conversation" and
	// `activeConversationId` flips away from `ssrConversationId`, the
	// context returns an empty list — this useMemo recomputes to `[]` and
	// the historical section disappears from the rendered list.
	const historicalAgui = useMemo<AguiMessage[]>(() => {
		if (!hydrated) {
			return [];
		}
		const out: AguiMessage[] = [];
		for (const raw of hydrated.historicalMessages) {
			const agui = toAguiMessage(raw);
			if (agui) {
				out.push(agui);
			}
		}
		return out;
	}, [hydrated]);

	// Filter live messages: drop anything whose id is already in the
	// historical set. After the user sends a new turn + persistence
	// fires + the user reloads, the same id appears in BOTH lists; we
	// keep the historical copy (it carries persisted attachments /
	// toolCalls / outcome stamps) and drop the live duplicate.
	const liveFiltered = useMemo(() => {
		if (!hydrated || hydrated.historicalIdSet.size === 0) {
			return liveMessages;
		}
		return liveMessages.filter((m) => {
			const id = (m as { id?: unknown }).id;
			if (typeof id !== "string") {
				return true;
			}
			return !hydrated.historicalIdSet.has(id);
		});
	}, [hydrated, liveMessages]);

	// Interleave at shared ids, with history-only rows before live-only rows
	// in each gap. Text history omits live tool rows (Fizzy #3441).
	const messages = useMemo(() => {
		const historyIndex = new Map(
			historicalAgui.map((message, index) => [message.id, index]),
		);
		const syncPoints: { history: number; live: number }[] = [];
		let lastHistory = -1;
		for (let live = 0; live < liveMessages.length; live++) {
			const history = historyIndex.get(liveMessages[live].id);
			if (history === undefined) {
				continue;
			}
			if (history <= lastHistory) {
				return [
					...initialGreetings,
					...historicalAgui,
					...liveFiltered,
				];
			}
			syncPoints.push({ history, live });
			lastHistory = history;
		}
		const merged: (AguiMessage | (typeof liveMessages)[number])[] = [
			...initialGreetings,
		];
		let historyStart = 0;
		let liveStart = 0;
		for (const point of [
			...syncPoints,
			{ history: historicalAgui.length, live: liveMessages.length },
		]) {
			for (; historyStart < point.history; historyStart++) {
				merged.push(historicalAgui[historyStart]);
			}
			for (; liveStart < point.live; liveStart++) {
				const message = liveMessages[liveStart];
				if (!hydrated?.historicalIdSet.has(message.id)) {
					merged.push(message);
				}
			}
			if (point.history < historicalAgui.length) {
				merged.push(historicalAgui[point.history]);
				historyStart++;
				liveStart++;
			}
		}
		return merged;
	}, [
		initialGreetings,
		historicalAgui,
		liveMessages,
		liveFiltered,
		hydrated,
	]) as Parameters<typeof useScrollToBottom>[0];

	const rating = useCopilotReplyRatingState();
	const setRatingMessageIds = rating?.setMessageIds;
	const ratingMessageIds = useMemo(
		() =>
			[...historicalAgui, ...liveFiltered]
				.filter(
					(message) =>
						message.role === "assistant" &&
						typeof message.content === "string" &&
						message.content.trim(),
				)
				.map((message) => message.id),
		[historicalAgui, liveFiltered],
	);
	useEffect(() => {
		setRatingMessageIds?.(ratingMessageIds);
	}, [setRatingMessageIds, ratingMessageIds]);

	const { messagesContainerRef, messagesEndRef } =
		useScrollToBottom(messages);

	// Each row keeps its identity by its message's id, not its place in the
	// list (Fizzy #2946). A message entering the history ahead of a live
	// one — an accept's operation result, a persisted reply — moved every
	// row after it, and React mounted those rows again: a confirm card for a
	// tool call answered long ago said once more that a proposal was under
	// review. CopilotKit's `RenderMessage` keys the message it renders by
	// the `index` it is handed, and uses it for nothing else, so a row with
	// an id is handed the number its id was first given, which never moves.
	// A row without an id, or one whose id is already on screen, keeps its
	// place as its identity.
	const rowOrdinalsRef = useRef(new Map<string, number>());
	const rowIdentities = useMemo(() => {
		const ordinals = rowOrdinalsRef.current;
		const seen = new Set<string>();
		return messages.map((message, index) => {
			const id = (message as { id?: unknown }).id;
			if (typeof id !== "string" || seen.has(id)) {
				return { key: `index:${index}`, index };
			}
			seen.add(id);
			let ordinal = ordinals.get(id);
			if (ordinal === undefined) {
				ordinal = ordinals.size;
				ordinals.set(id, ordinal);
			}
			return { key: `id:${id}`, index: ordinal };
		});
	}, [messages]);

	return (
		<AssistantRunContext.Provider value={inProgress}>
			<div
				className="copilotKitMessages document-chat-messages"
				ref={messagesContainerRef}
			>
				<div className="copilotKitMessagesContainer">
					{messages.map((message, index) => {
						const isCurrentMessage = index === messages.length - 1;
						if (
							message.role === "system" &&
							isOperationResultMessage(message)
						) {
							const { outcome, artifact } = message.metadata;
							// Suppress only the redundant SUCCESS card with no
							// artifact link — the agent's own conversational
							// confirmation ("Changes accepted.") already
							// covers it. Keep the card for failure / partial /
							// cancelled (durable status the success-phrased agent
							// line won't convey) and for any row carrying an
							// artifact link (rendered only here, never in content).
							if (outcome === "success" && !artifact) {
								return null;
							}
							return (
								<SystemMessage
									key={rowIdentities[index]?.key}
									outcome={outcome}
									content={message.content}
									artifact={artifact}
								/>
							);
						}
						return (
							<RenderMessage
								key={rowIdentities[index]?.key}
								message={message as never}
								messages={messages as never}
								inProgress={inProgress}
								index={rowIdentities[index]?.index ?? index}
								isCurrentMessage={isCurrentMessage}
								AssistantMessage={AssistantMessage}
								UserMessage={UserMessage}
								ImageRenderer={ImageRenderer}
								onRegenerate={onRegenerate}
								onCopy={onCopy}
								onThumbsUp={onThumbsUp}
								onThumbsDown={onThumbsDown}
								messageFeedback={messageFeedback}
								markdownTagRenderers={markdownTagRenderers}
							/>
						);
					})}
					{messages[messages.length - 1]?.role === "user" &&
						inProgress && <LoadingIcon />}
					{interrupt}
					{chatError && ErrorMessage && (
						<ErrorMessage error={chatError} isCurrentMessage />
					)}
				</div>
				<footer
					className="copilotKitMessagesFooter"
					ref={messagesEndRef}
				>
					{children}
				</footer>
			</div>
		</AssistantRunContext.Provider>
	);
};

function LoadingIcon() {
	const { icons } = useChatContext();
	return <span>{icons.activityIcon}</span>;
}
