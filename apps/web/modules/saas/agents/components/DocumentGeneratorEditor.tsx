"use client";

/**
 * DocumentGeneratorEditor - Shared document editor component for document generator agents
 *
 * This component implements the 4-effect streaming pattern for document generation
 * with diff highlighting on /app/[org]/agents/[agentId]/chat.
 *
 * Features:
 * - TipTap rich-text editor with slash commands
 * - AG-UI protocol for real-time streaming updates
 * - Diff highlighting for AI-generated changes (green for additions, red for deletions)
 * - Predictive state updates pattern from CopilotKit
 * - Document type selection
 * - Raw markdown view toggle
 *
 * IMPORTANT: This component follows the 4-effect pattern for document streaming.
 * See docs/DOCUMENT_EDITOR_STREAMING_PATTERN.md for the canonical implementation.
 */

import {
	type DraftVerdictRecorder,
	useConfirmChangesVerdict,
	useConfirmChangesVerdictCard,
} from "@saas/agents/copilot/useConfirmChangesVerdict";
import "@copilotkit/react-ui/styles.css";
import "@saas/projects/components/DocumentEditor.css";

import { useCopilotAction, useCopilotReadable } from "@copilotkit/react-core";
import type { AssistantMessageProps } from "@copilotkit/react-ui";
import { CopilotSidebar } from "@copilotkit/react-ui";
import { MessageRole, TextMessage } from "@copilotkit/runtime-client-gql";
import type { DocumentType } from "@repo/agent-types";
import { CompactDocumentTypeSelector } from "@saas/agents/components/CompactDocumentTypeSelector";
import { createDocumentGeneratorChatHeader } from "@saas/agents/components/DocumentGeneratorChatHeader";
import { DocumentGeneratorHistoryDrawer } from "@saas/agents/components/DocumentGeneratorHistoryDrawer";
import {
	CrossProjectAttachmentPicker,
	CrossProjectSidebarContext,
	CrossProjectSidebarInput,
	CrossProjectSidebarMessages,
	useCrossProjectDraftSession,
} from "@saas/agents/components/FabricChat/CrossProjectDraft";
import type { ConversationMessage } from "@saas/agents/hooks/useConversationHistory";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { EditorBubbleMenu } from "@saas/projects/components/EditorBubbleMenu";
import { EditorToolbar } from "@saas/projects/components/EditorToolbar";
import { SlashCommandsExtension } from "@saas/projects/components/SlashCommands";
import {
	diffPartialText,
	focusOnAnchor,
	focusOnLastDiff,
	fromMarkdown,
	repairMarkdownDocument,
	resetScrollTracking,
} from "@saas/projects/lib/diff-utils";
import { advancedExtensions } from "@saas/projects/lib/tiptap-extensions-advanced";
import { AI_SIDEBAR_CONTENT_SHIFT_CLASS } from "@saas/shared/components/copilot/ai-sidebar-layout";
import { CopilotAssistantMessageForDocumentGenerator } from "@saas/shared/components/copilot/CopilotAssistantMessage";
import {
	useCopilotChatSessionActions,
	useCopilotChatSessionSelector,
} from "@saas/shared/components/copilot/CopilotChatSessionProvider";
import { createCopilotSidebarInput } from "@saas/shared/components/copilot/CopilotSidebarInput";
import { CopilotUserMessage } from "@saas/shared/components/copilot/CopilotUserMessage";
import { usePageAgent } from "@saas/shared/components/copilot/use-page-agent";
import { useClarifyingQuestions } from "@saas/shared/components/copilot/useClarifyingQuestions";
import { FabricLogo } from "@saas/shared/components/FabricLogo";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQueryClient } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import { Button } from "@ui/components/button";
import { Textarea } from "@ui/components/textarea";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { Code2Icon, EyeIcon } from "lucide-react";
import {
	type ComponentType,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { isEmptyExtractionAgainstBaseline } from "../../projects/lib/confirm-noop-guards";
import { getEditorMarkdownForSave } from "../../projects/lib/editor-markdown-save";
import { hasUnansweredConfirmCall } from "../../projects/lib/has-unanswered-confirm-call";

const EMPTY_MESSAGES: [] = [];
const PAGE_AGENT_KEYS = [
	"document",
	"documentType",
	"ragContexts",
	"focusAnchor",
] as const;
const extensions = [...advancedExtensions, SlashCommandsExtension];

/**
 * Maps a CopilotKit runtime message to the persisted AgentConversation
 * `MessageSchema` shape (id / role / content / ISO timestamp). Returns null for
 * non-text or empty messages so they're skipped during persistence — only
 * user/assistant prose is stored.
 *
 * Handles BOTH message formats CopilotKit surfaces, because the live runtime in
 * the free hook tree does NOT use the GQL class instances:
 *   1. **GQL-format** (e.g. messages we hydrate via `setMessages` with
 *      `TextMessage` instances): class instances exposing `isTextMessage()`.
 *   2. **AGUI-format** (what `useCopilotChatInternal().messages` actually
 *      contains for live turns — verified on staging): plain
 *      `{ id, role, content }` objects with NO discriminator methods. These are
 *      detected by duck-typing: a string `content`, a known `role`, and the
 *      ABSENCE of tool-call fields (`arguments` / `actionExecutionId`). Missing
 *      this branch silently dropped every live turn so nothing ever persisted.
 * Mirrors `CopilotPersistenceHook.extractPayload` (the proven document-assistant
 * persistence path).
 */
function toPersistedMessage(
	msg: unknown,
	agentId: string,
): ConversationMessage | null {
	const m = msg as {
		id?: unknown;
		role?: unknown;
		content?: unknown;
		createdAt?: unknown;
		type?: unknown;
		isTextMessage?: () => boolean;
		isActionExecutionMessage?: () => boolean;
		arguments?: unknown;
		actionExecutionId?: unknown;
	};
	const isGqlText =
		typeof m.isTextMessage === "function"
			? m.isTextMessage()
			: m.type === "TextMessage";
	const isAguiText =
		typeof m.isTextMessage === "undefined" &&
		typeof m.isActionExecutionMessage === "undefined" &&
		typeof m.content === "string" &&
		m.arguments === undefined &&
		m.actionExecutionId === undefined;
	if (!isGqlText && !isAguiText) {
		return null;
	}
	const role = m.role;
	if (role !== "user" && role !== "assistant" && role !== "system") {
		return null;
	}
	const content = typeof m.content === "string" ? m.content : "";
	if (!content.trim()) {
		return null;
	}
	const id = typeof m.id === "string" && m.id ? m.id : crypto.randomUUID();
	const timestamp =
		typeof m.createdAt === "string"
			? m.createdAt
			: m.createdAt instanceof Date
				? m.createdAt.toISOString()
				: new Date().toISOString();
	return { id, role, content, timestamp, agentId };
}

interface AgentState {
	document: string;
	documentType?: DocumentType;
	error?: string;
	retryCount?: number;
	focusAnchor?: string;
	/**
	 * Uploaded-file content forwarded to the agent. Mirrors what the
	 * `useCopilotReadable` ("rag context") channel publishes — included here
	 * because `document_generator` reads `copilotKitState.ragContexts` and
	 * ignores the readables array entirely
	 * (`agents/langchain/document-generator/unified-server.ts:394`).
	 */
	ragContexts?: string[];
	/**
	 * Per-turn reasoning trace populated by chat-node.ts via
	 * `buildReasoningUpdate` from `@repo/agent-core/reasoning-trace`.
	 * Seeded in initial state for a fresh run.
	 */
	reasoningByTurn?: Record<
		number,
		{
			text: string;
			durationMs: number;
			startedAt: number;
			completedAt: number;
		}
	>;
}

export interface DocumentGeneratorEditorProps {
	/** Agent name to bind to the page subscription */
	agentId?: string;
	/** Title to display in the sidebar */
	title?: string;
	/** Initial message in the sidebar */
	initialMessage?: string;
	/** Chat suggestions */
	suggestions?: Array<{ title: string; message: string }>;
	/**
	 * Optional pre-bound assistant message component. Defaults to the
	 * `document_generator`-bound variant. Custom-agent callers
	 * (e.g. `AgentChatDocument`) must pass a `useMemo`'d factory bound
	 * to their dynamic `agentId` so reasoning state is read from the
	 * correct agent channel.
	 */
	AssistantMessage?: ComponentType<AssistantMessageProps>;
}

export function DocumentGeneratorEditor({
	agentId = "document_generator",
	title = "AI Assistant",
	initialMessage = "Hi! I can help you edit documents in place. Try asking me to:\n\n• Expand a specific section\n• Add more technical details, examples, or edge cases\n• Fill in missing sections without rewriting the whole document",
	suggestions = DEFAULT_SUGGESTIONS,
	AssistantMessage = CopilotAssistantMessageForDocumentGenerator,
}: DocumentGeneratorEditorProps) {
	const queryClient = useQueryClient();
	const [documentType, setDocumentType] = useState<DocumentType>("general");
	const [currentDocument, setCurrentDocument] = useState("");
	const [viewMode, setViewMode] = useState<"rich" | "raw">("rich");
	const [rawContent, setRawContent] = useState("");
	const isLoading = useCopilotChatSessionSelector(
		(session) => session.isLoading,
	);
	const { setMessages: setCopilotMessages } = useCopilotChatSessionActions();
	// Persistence needs complete text, but only after the turn finishes.
	const internalMessages = useCopilotChatSessionSelector((session) =>
		session.isLoading ? EMPTY_MESSAGES : session.messages,
	);

	// The stream ends before the user decides. A pending diff is not a saved draft.
	const awaitingDecision = hasUnansweredConfirmCall(internalMessages);

	// Organization context for document uploads
	const { organizationId } = useOrganizationContext();

	// Clarifying-question card: register the `ask_clarifying_question` frontend
	// action so the document_generator agent can surface the interactive question
	// card on this standalone editor too. No project frequency here — defaults to
	// BALANCED.
	useClarifyingQuestions({ organizationId: organizationId ?? null });

	// Track uploaded document content for follow-up questions
	const [uploadedDocContexts, setUploadedDocContexts] = useState<string[]>(
		[],
	);

	// `flushSync` forces the state commit synchronously so the
	// `useCopilotReadable` value is updated before the in-flight Send picks
	// up CopilotKit's context snapshot — without it the first turn after
	// upload races React's batch and ships an empty context.
	//
	// The entry arrives finished from `useCopilotDocumentUpload`, which also
	// picks the image envelope (a markdown image link carrying the
	// `data:image/...;base64,…` URL, so vision-capable LLMs render the picture
	// from prompt context) and neutralizes the filename. We only push it.
	const handleContentExtracted = useCallback((contextEntry: string) => {
		flushSync(() => {
			setUploadedDocContexts((prev) => [...prev, contextEntry]);
		});
	}, []);

	// Expose uploaded document content to the agent via TWO channels because
	// the `document_generator` and `project_document_generator` agents read
	// from different places:
	//
	//   1. `useCopilotReadable` with description containing "rag context" —
	//      `project_document_generator` reads via `findReadableValue("rag context")`
	//      against `input.context`.
	//   2. `usePageAgent` state's `ragContexts` field — `document_generator`
	//      reads `copilotKitState?.ragContexts` and ignores `input.context`
	//      entirely (see `agents/langchain/document-generator/unified-server.ts:394`).
	//
	// Sending via both ensures the file content reaches whichever agent the
	// page is wired to.
	useCopilotReadable({
		description:
			"RAG context — content extracted from documents uploaded by the user in this chat session",
		value: {
			ragContexts: uploadedDocContexts,
			ragContextsCount: uploadedDocContexts.length,
		},
	});

	// Stable hook handed to the input factory below. It flushes the live editor
	// content into the agent's `document` state field right before a chat
	// send — the real closure is assigned to `syncDocumentBeforeSendRef.current`
	// once `editor`/`setAgentStateRef` are declared (further down). Agent state
	// is bidirectional, so an agent reply that omits `document` can sync an empty
	// value back onto the frontend state; re-asserting it before each send keeps
	// the agent able to see the open document's sections. Defined here so the
	// factory memo can reference a stable identity without re-registering.
	const syncDocumentBeforeSendRef = useRef<() => void>(() => {});
	const handleBeforeSend = useCallback(() => {
		syncDocumentBeforeSendRef.current();
	}, []);

	// Custom CopilotSidebar Input with document upload support
	const CustomSidebarInput = useMemo(
		() =>
			createCopilotSidebarInput({
				organizationId: organizationId ?? null,
				onContentExtracted: handleContentExtracted,
				surface: "document-generator",
				compressionMaxDimension: 1024,
				compressionQuality: 0.8,
				onBeforeSend: handleBeforeSend,
			}),
		[organizationId, handleContentExtracted, handleBeforeSend],
	);

	// === STREAMING BASELINE REFS (fixes race condition with async state) ===
	// The baseline must be captured synchronously when loading starts.
	// Using state alone causes race conditions because setCurrentDocument is async
	// but Effect 3 needs the baseline immediately when agentState changes.
	// Declared here (above the session-persistence handlers) so those handlers
	// can reset the baseline on "New conversation" / load-history.
	const baselineRef = useRef<string>("");
	// A failed review can leave a transient diff in the editor. Do not promote
	// it to the baseline when the tool reply ends loading. A manual edit creates
	// a new immutable ProseMirror document and resumes normal synchronization.
	const failedReviewDoc = useRef<unknown>(null);
	// A tool response starts another run which can echo the original proposal.
	// Never render that echo as a new edit.
	const reviewedProposal = useRef<string | null>(null);
	const wasLoadingRef = useRef(false);

	// === SESSION PERSISTENCE (AgentConversation) ===
	// Server-persist each completed turn into the generic AgentConversation
	// model, scoped to this surface by `agentId` + `organizationId` (XOR). This
	// mirrors FabricDirectChat's persist-on-stream-complete pattern, adapted to
	// the CopilotKit message store the sidebar reads from.
	const [conversationId, setConversationId] = useState<string | null>(null);
	const [attachmentSession, setAttachmentSession] = useState(0);
	const crossProject = useCrossProjectDraftSession(
		organizationId ?? null,
		JSON.stringify([agentId, conversationId, attachmentSession]),
	);
	const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
	// Idempotency guard — stores a signature of the last persisted turn so an
	// effect re-run (CopilotKit re-renders frequently) never double-persists the
	// same pair. Mirrors FabricDirectChat's `lastPersistedRef`.
	const lastPersistedRef = useRef<string | null>(null);
	// `conversationId` is read inside the persistence effect but must not be a
	// dependency (we don't want a freshly-created id to re-trigger the effect and
	// re-persist the same turn). Read it through a ref instead.
	const conversationIdRef = useRef<string | null>(null);
	conversationIdRef.current = conversationId;
	// Hydration guard — when we load a past conversation we call
	// `setCopilotMessages(...)`, which makes those messages appear in
	// `internalMessages`. We must NOT re-persist hydrated history, so we record
	// the ids we just hydrated and skip them on the next persistence pass.
	const hydratedIdsRef = useRef<Set<string>>(new Set());

	// Persist on completed turn: a `useEffect` watching the live messages while
	// `!isLoading`. Detects the latest user→assistant text pair and writes it.
	useEffect(() => {
		if (isLoading) {
			return;
		}
		const persisted = (internalMessages ?? [])
			.map((m) => toPersistedMessage(m, agentId))
			.filter((m): m is ConversationMessage => m !== null);
		if (persisted.length < 2) {
			return;
		}
		// The most recent assistant message and the user message that precedes
		// it form the turn to persist.
		const lastAssistantIdx = (() => {
			for (let i = persisted.length - 1; i >= 0; i--) {
				if (persisted[i].role === "assistant") {
					return i;
				}
			}
			return -1;
		})();
		if (lastAssistantIdx <= 0) {
			return;
		}
		const assistantMsg = persisted[lastAssistantIdx];
		let userMsg: ConversationMessage | null = null;
		for (let i = lastAssistantIdx - 1; i >= 0; i--) {
			if (persisted[i].role === "user") {
				userMsg = persisted[i];
				break;
			}
		}
		if (!userMsg) {
			return;
		}
		// Skip turns whose messages came from a hydrated past conversation.
		if (
			hydratedIdsRef.current.has(assistantMsg.id) ||
			hydratedIdsRef.current.has(userMsg.id)
		) {
			return;
		}
		const signature = `${userMsg.id}::${assistantMsg.id}`;
		if (lastPersistedRef.current === signature) {
			return;
		}
		lastPersistedRef.current = signature;

		const orgId = organizationId ?? undefined;
		void (async () => {
			try {
				if (conversationIdRef.current === null) {
					const title = userMsg.content.slice(0, 80);
					const created =
						await orpcClient.agents.conversations.create({
							organizationId: orgId,
							agentId,
							title,
							messages: [userMsg, assistantMsg],
							metadata: { surface: "document-generator" },
						});
					void queryClient.invalidateQueries({
						queryKey: ["agents", "conversations"],
					});
					setConversationId(created.id);
					conversationIdRef.current = created.id;
				} else {
					// Append the new user + assistant messages individually.
					await orpcClient.agents.conversations.addMessage({
						conversationId: conversationIdRef.current,
						organizationId: orgId,
						message: userMsg,
					});
					await orpcClient.agents.conversations.addMessage({
						conversationId: conversationIdRef.current,
						organizationId: orgId,
						message: assistantMsg,
					});
				}
			} catch (err) {
				// Persistence is best-effort — a failure must never break the
				// chat. Release the idempotency latch so a later effect pass can
				// retry the same turn.
				lastPersistedRef.current = null;
				console.warn(
					"[DocumentGeneratorEditor] Failed to persist conversation turn:",
					err,
				);
			}
		})();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [internalMessages, isLoading, agentId, organizationId]);

	// "New conversation": clear the live transcript and reset persistence state
	// so the next turn lazy-creates a fresh AgentConversation row.
	const handleNewConversation = useCallback(() => {
		setAttachmentSession((session) => session + 1);
		setCopilotMessages([]);
		setConversationId(null);
		conversationIdRef.current = null;
		lastPersistedRef.current = null;
		hydratedIdsRef.current = new Set();
		// Reset the streaming baseline so the next turn diffs from a clean slate.
		baselineRef.current = "";
		failedReviewDoc.current = null;
		reviewedProposal.current = null;
		toast.success("Started a new conversation");
	}, [setCopilotMessages]);

	const handleOpenHistory = useCallback(() => {
		setHistoryDrawerOpen(true);
	}, []);

	// Load a past conversation into the live transcript on select.
	const handleSelectConversation = useCallback(
		async (id: string) => {
			try {
				const conversation = await orpcClient.agents.conversations.get({
					id,
					organizationId: organizationId ?? null,
				});
				const persistedMessages = Array.isArray(conversation.messages)
					? (conversation.messages as unknown as ConversationMessage[])
					: [];
				const hydrated = persistedMessages
					.filter(
						(m) =>
							(m.role === "user" || m.role === "assistant") &&
							typeof m.content === "string",
					)
					.map(
						(m) =>
							new TextMessage({
								id: m.id,
								role:
									m.role === "assistant"
										? MessageRole.Assistant
										: MessageRole.User,
								content: m.content,
								createdAt: m.timestamp,
							}),
					);
				// Record hydrated ids so the persistence effect skips re-writing
				// this loaded history.
				hydratedIdsRef.current = new Set(hydrated.map((m) => m.id));
				lastPersistedRef.current = null;
				setAttachmentSession((session) => session + 1);
				setCopilotMessages(hydrated);
				setConversationId(id);
				conversationIdRef.current = id;
				baselineRef.current = "";
				failedReviewDoc.current = null;
				reviewedProposal.current = null;
			} catch (err) {
				const message =
					err instanceof Error
						? err.message
						: "Could not open that conversation.";
				toast.error(message);
			}
		},
		[organizationId, setCopilotMessages],
	);

	// Custom CopilotSidebar Header — title + "New conversation" + chat-history
	// affordances, matching the project editors' header visual design.
	const CustomSidebarHeader = useMemo(
		() =>
			createDocumentGeneratorChatHeader({
				title,
				onNewConversation: handleNewConversation,
				onOpenHistory: handleOpenHistory,
			}),
		[title, handleNewConversation, handleOpenHistory],
	);

	// NOTE: `baselineRef` / `wasLoadingRef` are declared above (before the
	// session-persistence block) so the "New conversation" / load-history
	// handlers can reset the streaming baseline without a forward reference.

	const editor = useEditor({
		extensions,
		immediatelyRender: false,
		editorProps: {
			attributes: { class: "tiptap" },
		},
	});

	const {
		state: agentState,
		setState: setAgentState,
		nodeName,
		isHistoryReplay,
	} = usePageAgent<AgentState>(
		agentId,
		{
			document: currentDocument,
			documentType,
			ragContexts: uploadedDocContexts,
			error: undefined,
			retryCount: 0,

			reasoningByTurn: {},
		},
		PAGE_AGENT_KEYS,
	);

	// Effects write partial updates through the latest setter, preserving live
	// fields that are absent from the selected page snapshot.
	const setAgentStateRef = useRef(setAgentState);
	setAgentStateRef.current = setAgentState;

	function readDraft() {
		if (
			!editor ||
			editor.isDestroyed ||
			!editor.state?.doc ||
			editor.state.doc === failedReviewDoc.current ||
			awaitingDecision
		) {
			return null;
		}
		failedReviewDoc.current = null;
		return getEditorMarkdownForSave(editor);
	}

	// Keep the before-send sync closure (handed to the input factory above as
	// `handleBeforeSend`) pointing at the latest `editor` + `setAgentStateRef`.
	// Flushes the current editor markdown into `state.document` synchronously
	// right before each send so the outgoing turn carries the open
	// document, including after an agent snapshot cleared it. Use partial updates
	// rather than spreading a stale `agentState`, per the note above.
	syncDocumentBeforeSendRef.current = () => {
		if (!editor) {
			return;
		}
		// Keep the last readable draft if serialization is temporarily unavailable.
		const markdown = readDraft() ?? baselineRef.current;
		reviewedProposal.current = null;
		flushSync(() => {
			setAgentStateRef.current({ document: markdown } as AgentState);
		});
	};

	// Sync document type with agent state (partial update — no spread).
	useEffect(() => {
		if (agentState?.documentType !== documentType) {
			setAgentStateRef.current({ documentType } as AgentState);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [documentType]);

	// Sync uploaded-file content into agent state so `document_generator`
	// (which ignores `useCopilotReadable` and reads `copilotKitState.ragContexts`)
	// receives the file content. Partial update via ref — never spread a
	// stale `agentState` here, otherwise an in-flight diff/accept that has
	// already mutated `document` would be silently rolled back the moment
	// a new attachment arrives.
	useEffect(() => {
		if (
			(agentState?.ragContexts?.length ?? 0) !==
			uploadedDocContexts.length
		) {
			setAgentStateRef.current({
				ragContexts: uploadedDocContexts,
			} as AgentState);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [uploadedDocContexts]);

	// === STREAMING PATTERN - REF-BASED TO FIX RACE CONDITIONS ===
	// The key insight: React state updates are async, but we need the baseline
	// IMMEDIATELY when streaming starts. Using refs ensures synchronous access.
	// See docs/DOCUMENT_EDITOR_STREAMING_PATTERN.md for detailed explanation

	// Effect 1: Capture baseline when loading STARTS (transition from false to true)
	// Uses ref to detect the transition and capture baseline synchronously
	useEffect(() => {
		// Only capture baseline on transition: wasLoading=false → isLoading=true
		if (isLoading && !wasLoadingRef.current && editor) {
			// Reset scroll tracking for new streaming session
			// This clears the "user scrolled away" flag so auto-scroll works
			resetScrollTracking();

			const baseline = readDraft() ?? baselineRef.current;
			baselineRef.current = baseline;
			setCurrentDocument(baseline);
		}
		wasLoadingRef.current = isLoading;
		if (editor && !editor.isDestroyed) {
			editor.setEditable(!isLoading && !awaitingDecision);
		}
	}, [isLoading, editor, awaitingDecision]);

	// Effect 2: Final diff when nodeName becomes "end"
	// Uses baselineRef instead of currentDocument state to avoid stale closure
	//
	// Plain `diffPartialText`, not DocumentEditor's slot-aware
	// `diffKeepingVisualSlotsWhole`, on purpose: this editor has no
	// persistence path and never enables visual-slot insertion (no
	// VisualSlotControlsGate), so it holds no Glossy visual slot to keep whole
	// (Fizzy #2589).
	useEffect(() => {
		if (
			!isHistoryReplay &&
			nodeName === "end" &&
			agentState?.document !== reviewedProposal.current &&
			!editor?.isDestroyed
		) {
			const baseline = baselineRef.current;
			const newDocument = agentState?.document || "";

			// Only show diff if we have BOTH baseline AND new content
			if (
				baseline.trim().length > 0 &&
				newDocument.trim().length > 0 &&
				baseline !== newDocument
			) {
				const diff = diffPartialText(baseline, newDocument, true);
				const markdown = fromMarkdown(diff);
				editor?.commands.setContent(markdown);
				console.log("[DocumentGeneratorEditor] Final diff applied:", {
					baselineLength: baseline.length,
					newLength: newDocument.length,
				});
			}

			// Focus on the changed section using focusAnchor from agent state
			const anchor = agentState?.focusAnchor;
			if (anchor && anchor.trim().length > 0) {
				setTimeout(() => {
					focusOnAnchor(editor, anchor);
				}, 100);
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isHistoryReplay, nodeName, agentState?.document]);

	// Effect 3: Streaming diff updates
	// CRITICAL: Uses baselineRef.current instead of currentDocument state
	// This fixes the race condition where state hasn't updated yet
	useEffect(() => {
		if (
			!isHistoryReplay &&
			isLoading &&
			agentState?.document !== reviewedProposal.current &&
			!editor?.isDestroyed
		) {
			const baseline = baselineRef.current;
			const newDocument = agentState?.document || "";

			// Skip if baseline is empty (shouldn't happen, but safety check)
			if (baseline.trim().length === 0) {
				// No baseline - just show the new content without diff
				if (newDocument.trim().length > 0) {
					const markdown = fromMarkdown(newDocument);
					editor?.commands.setContent(markdown);
				}
				return;
			}

			// Skip if new document is empty or same as baseline
			if (newDocument.trim().length === 0 || newDocument === baseline) {
				return;
			}

			const diff = diffPartialText(baseline, newDocument);
			const markdown = fromMarkdown(diff);
			editor?.commands.setContent(markdown);

			// Follow the last diff element during streaming
			focusOnLastDiff(editor);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [isHistoryReplay, agentState?.document, isLoading]);

	// Effect 4: Sync editor to state when not loading
	// Also updates baselineRef so it's ready for the next streaming session
	const editorDocRef = editor?.state?.doc;
	useEffect(() => {
		if (!isLoading && editor) {
			const editorMarkdown = readDraft();
			if (editorMarkdown === null) {
				return;
			}
			setCurrentDocument(editorMarkdown);
			baselineRef.current = editorMarkdown; // Keep ref in sync
			if (agentState?.document !== editorMarkdown) {
				setAgentState({ document: editorMarkdown });
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [editorDocRef, isLoading, awaitingDecision]);

	// Sync raw content when currentDocument changes
	useEffect(() => {
		if (viewMode === "rich") {
			setRawContent(currentDocument);
		}
	}, [currentDocument, viewMode]);

	// Handle view mode toggle
	const handleViewModeToggle = () => {
		if (viewMode === "raw") {
			const normalized = repairMarkdownDocument(rawContent);
			setRawContent(normalized);
			setCurrentDocument(normalized);
			if (editor) {
				editor.commands.setContent(fromMarkdown(normalized));
			}
			setViewMode("rich");
		} else {
			setViewMode("raw");
		}
	};

	// Handle raw content changes
	const handleRawContentChange = (value: string) => {
		setRawContent(value);
		setCurrentDocument(value);
	};

	// Keyboard shortcut for toggling view mode
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "V") {
				e.preventDefault();
				handleViewModeToggle();
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [viewMode, rawContent]);

	// Confirmation action - follows ag-ui-demo pattern
	// CRITICAL FIX: Use editor content with diff tags stripped, NOT agentState.document
	// The AI may return only partial content, but the editor has the full merged view
	// with diff highlighting. getEditorMarkdownForSave() strips diff tags and gives us
	// the final content (original - deletions + additions).
	const verdictFactory = useConfirmChangesVerdict({
		surface: "document-generator",
	});
	const verdictFactoryRef = useRef(verdictFactory);
	verdictFactoryRef.current = verdictFactory;
	useCopilotAction(
		{
			name: "confirm_changes",
			renderAndWaitForResponse: ({ args, respond, status }) => {
				const recordVerdict = verdictFactoryRef.current();
				function applyReview(accept: boolean) {
					reviewedProposal.current = agentState?.document ?? null;
					if (!editor || editor.isDestroyed || !editor.state?.doc) {
						return false;
					}
					const baseline = baselineRef.current;
					const content = accept
						? getEditorMarkdownForSave(editor)
						: baseline;
					const draft = editor.state.doc;
					try {
						if (
							content === null ||
							(accept &&
								isEmptyExtractionAgainstBaseline(
									content,
									baseline,
								)) ||
							!editor.commands.setContent(fromMarkdown(content))
						) {
							failedReviewDoc.current =
								editor.state?.doc ?? draft;
							return false;
						}
					} catch {
						failedReviewDoc.current = editor.state?.doc ?? draft;
						return false;
					}
					failedReviewDoc.current = null;
					setCurrentDocument(content);
					baselineRef.current = content;
					setAgentStateRef.current({ document: content });
					void recordVerdict(accept);
					return true;
				}
				return (
					<ConfirmChanges
						recordVerdict={recordVerdict}
						args={args}
						respond={respond}
						status={status}
						onReject={() => applyReview(false)}
						onConfirm={() => applyReview(true)}
					/>
				);
			},
		},
		[agentState?.document, editor],
	);

	// Patch-mode UX cue: the agent holds state.document at the baseline until
	// the final STATE_SNAPSHOT arrives, so equality with the baseline during a
	// load means the model is still producing patches.
	const isPatchMode =
		isLoading && (agentState?.document ?? "") === baselineRef.current;

	const chatLabels = useMemo(
		() => ({
			title,
			initial: initialMessage,
		}),
		[title, initialMessage],
	);
	const [isAssistantOpen, setIsAssistantOpen] = useState(true);
	const sidebar = (
		<CopilotSidebar
			AssistantMessage={AssistantMessage}
			UserMessage={CopilotUserMessage}
			Header={CustomSidebarHeader}
			defaultOpen={true}
			onSetOpen={setIsAssistantOpen}
			clickOutsideToClose={false}
			Input={
				crossProject.active
					? CrossProjectSidebarInput
					: CustomSidebarInput
			}
			Messages={
				crossProject.active ? CrossProjectSidebarMessages : undefined
			}
			labels={chatLabels}
			suggestions={crossProject.active ? [] : suggestions}
		>
			{/* Keep sticky editor controls below the assistant when it overlays
			    the editor on narrow screens. */}
			<div
				className={cn(
					"absolute inset-0 isolate flex min-h-0 min-w-0 flex-col",
					isAssistantOpen && AI_SIDEBAR_CONTENT_SHIFT_CLASS,
				)}
			>
				{/* Header */}
				<div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 overflow-x-auto border-b bg-background px-6 py-3">
					{isLoading ? (
						<div className="flex-1 flex justify-center">
							<div className="relative flex items-center gap-3 px-5 py-2 rounded-full bg-gradient-to-r from-violet-500/20 via-purple-500/20 to-fuchsia-500/20 border border-purple-500/40 shadow-lg shadow-purple-500/20">
								<div className="absolute inset-0 rounded-full bg-gradient-to-r from-violet-500/30 via-purple-500/30 to-fuchsia-500/30 animate-pulse" />
								<div
									className="absolute inset-0 rounded-full bg-purple-500/20 animate-ping opacity-50"
									style={{ animationDuration: "1.5s" }}
								/>
								<div className="relative">
									<FabricLogo
										className="h-5 w-5 opacity-90"
										size={20}
										variant="dark"
									/>
								</div>
								<span className="relative text-base font-semibold bg-gradient-to-r from-violet-500 via-purple-500 to-fuchsia-500 bg-clip-text text-transparent">
									{isPatchMode
										? "Applying changes..."
										: "AI is generating..."}
								</span>
							</div>
						</div>
					) : (
						<>
							<div className="flex min-w-0 flex-1 basis-40 items-center gap-3">
								<h2 className="text-lg font-semibold truncate">
									Document Generator
								</h2>
								<CompactDocumentTypeSelector
									value={documentType}
									onChange={setDocumentType}
									disabled={isLoading || awaitingDecision}
								/>
							</div>
							<div className="flex min-w-0 flex-wrap items-center gap-2">
								<CrossProjectAttachmentPicker
									session={crossProject}
								/>
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<Button
												type="button"
												aria-label={
													viewMode === "rich"
														? "Switch to raw markdown view"
														: "Switch to rich editor"
												}
												variant={
													viewMode === "raw"
														? "default"
														: "outline"
												}
												size="sm"
												onClick={handleViewModeToggle}
												disabled={
													isLoading ||
													awaitingDecision
												}
											>
												{viewMode === "rich" ? (
													<>
														<Code2Icon className="h-4 w-4" />
														<span className="ml-2 hidden sm:inline">
															Raw
														</span>
													</>
												) : (
													<>
														<EyeIcon className="h-4 w-4" />
														<span className="ml-2 hidden sm:inline">
															Rich
														</span>
													</>
												)}
											</Button>
										</TooltipTrigger>
										<TooltipContent>
											<p>
												{viewMode === "rich"
													? "Switch to raw markdown view"
													: "Switch to rich editor"}
											</p>
											<p className="text-xs text-muted-foreground">
												{navigator.platform.includes(
													"Mac",
												)
													? "⌘"
													: "Ctrl"}
												+Shift+V
											</p>
										</TooltipContent>
									</Tooltip>
								</TooltipProvider>
							</div>
						</>
					)}
				</div>

				{/* Toolbar - Only show in rich mode */}
				{viewMode === "rich" && <EditorToolbar editor={editor} />}

				{/* Editor */}
				{viewMode === "rich" ? (
					<div
						className={`flex-1 overflow-auto bg-background ${isLoading ? "streaming-diff-active" : ""}`}
					>
						{editor && <EditorBubbleMenu editor={editor} />}
						<EditorContent
							editor={editor}
							className="project-document-prose prose max-w-none dark:prose-invert"
						/>
					</div>
				) : (
					<div className="flex-1 overflow-auto bg-background p-10">
						<Textarea
							value={rawContent}
							onChange={(e) =>
								handleRawContentChange(e.target.value)
							}
							placeholder="Enter your document content in markdown format..."
							className="font-mono text-sm resize-none min-h-[calc(100vh-300px)] w-full"
							disabled={isLoading || awaitingDecision}
						/>
						<div className="mt-4 space-y-2">
							<p className="text-xs text-muted-foreground">
								Raw markdown view. Edit the document directly in
								markdown format.
							</p>
						</div>
					</div>
				)}
			</div>

			{/* Session-history drawer (AgentConversation-backed). Uses a Radix
			    Sheet that portals to the body, so it can live inside the
			    sidebar tree where the CopilotKit hooks resolve. */}
			<DocumentGeneratorHistoryDrawer
				open={historyDrawerOpen}
				onOpenChange={setHistoryDrawerOpen}
				agentId={agentId}
				organizationId={organizationId ?? null}
				activeConversationId={conversationId}
				onSelectConversation={handleSelectConversation}
			/>
		</CopilotSidebar>
	);
	return (
		<CrossProjectSidebarContext.Provider value={crossProject}>
			{sidebar}
		</CrossProjectSidebarContext.Provider>
	);
}

// ConfirmChanges component - follows ag-ui-demo pattern
interface ConfirmChangesProps {
	recordVerdict: DraftVerdictRecorder;
	args: any;
	respond: any;
	status: any;
	onReject: () => boolean;
	onConfirm: () => boolean;
}

function ConfirmChanges({
	args,
	recordVerdict,
	respond,
	status,
	onReject,
	onConfirm,
}: ConfirmChangesProps) {
	useConfirmChangesVerdictCard(recordVerdict, args?.draftId);
	const [decision, setDecision] = useState<
		"accepted" | "rejected" | "failed" | null
	>(null);
	if (decision === "failed") {
		return (
			<p role="alert" className="text-sm text-destructive">
				Couldn’t update the draft. Copy your draft before reloading the
				editor.
			</p>
		);
	}
	if (decision !== null) {
		return (
			<output
				data-testid="status-display"
				className="text-sm text-muted-foreground"
			>
				{decision === "accepted"
					? "Changes accepted"
					: "Changes rejected"}
			</output>
		);
	}
	if (status !== "executing" || !respond) {
		return null;
	}

	function decide(accept: boolean) {
		const applied = accept ? onConfirm() : onReject();
		if (!applied) {
			setDecision("failed");
			toast.error(
				"Couldn’t update the draft. Copy your draft before reloading.",
			);
		} else {
			setDecision(accept ? "accepted" : "rejected");
		}
		respond({ accepted: applied && accept });
	}

	return (
		<div
			data-testid="confirm-changes-modal"
			className="my-4 flex flex-wrap items-center gap-2 border-t pt-3"
		>
			<p className="mr-auto text-sm font-medium">
				Apply the highlighted changes?
			</p>
			<Button
				type="button"
				variant="outline"
				size="sm"
				data-testid="reject-button"
				onClick={() => decide(false)}
			>
				Reject
			</Button>
			<Button
				type="button"
				size="sm"
				data-testid="confirm-button"
				onClick={() => decide(true)}
			>
				Accept
			</Button>
		</div>
	);
}

const DEFAULT_SUGGESTIONS = [
	{
		title: "Expand a section",
		message:
			"Expand the current section with more detailed requirements, examples, and implementation notes.",
	},
	{
		title: "Add edge cases",
		message:
			"Add edge cases, failure modes, and exception handling details to the relevant parts of this document.",
	},
	{
		title: "Fill missing details",
		message:
			"Find thin or incomplete sections and add concrete technical details without regenerating the full document.",
	},
];
