import {
	meetingOpening,
	referencesMeetingUpload,
} from "@repo/agent-prompts/meeting-decisions";
/**
 * Pure workflow-safe helpers for grounded inline attachment turns.
 *
 * Keeps raw user intent separate from large `<fabric_attachment>` bodies so
 * pattern detection, MCP eager routing, memory recall, tool search, and
 * up-front clarity checks operate on the user's actual request while the
 * answering model still receives the full grounded attachment text.
 */

import {
	type AiChatAttachmentManifestEntry,
	isSimpleGroundedAttachmentQa,
} from "@repo/utils/ai-chat-attachment";

import type { OrchestratorWorkflowInput } from "./types";

// The activity sees a flattened message. Decide whether the turn has extra
// context here, before passing it to either intake or the answer model.
function isUnscopedChat(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	return (
		input.surface === "loom-orchestrator" &&
		["fast", "balanced", "iterative"].includes(input.executionMode) &&
		!companyHint &&
		!input.usageFrameId &&
		!input.projectId &&
		!input.systemPrompt &&
		!input.instanceId &&
		!input.attachedImageUrls?.length &&
		!input.workspaceIds?.length &&
		!input.inheritedWorkspace &&
		!input.launchWorkspaceId &&
		!input.parentExecutionId
	);
}

export function isPlainChatTurn(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	return (
		isUnscopedChat(input, companyHint) &&
		!input.attachmentManifest?.length &&
		!input.attachedDocumentIds?.length
	);
}

export const MEETING_READ_PATCH = "orch-stella-meeting-read-v1";

export function isMeetingUpload(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	return (
		input.rawUserMessage === meetingOpening &&
		isSingleUpload(input, companyHint)
	);
}

export const ATTACHMENT_REFERENCE_PATCH = "orch-stella-attachment-reference-v1";
export function isAttachmentReference(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	const question = input.rawUserMessage;
	if (!question || !isSingleUpload(input, companyHint)) {
		return false;
	}
	return (
		referencesMeetingUpload(question) ||
		/^(?:please )?(?:read|use|summari[sz]e|recap|describe|review) (?:this|these|the) (?:attached )?(?:meeting )?(?:notes|files?|documents?|transcripts?|attachments?)[.!]?$/i.test(
			question,
		)
	);
}

function isSingleUpload(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	return (
		isUnscopedChat(input, companyHint) &&
		!input.policyContext &&
		!input.history?.length &&
		input.hasCompleteInlineAttachments === true &&
		input.attachmentManifest?.length === 1 &&
		input.attachmentManifest[0].status === "extracted" &&
		input.attachedDocumentIds?.length === 1
	);
}

export const FOCUSED_READ_PATCH = "orch-stella-focused-read-v1";

// Check the actual question, never chart or diagram terms in the file itself.
export function needsFullReadGuidance(question: string) {
	return /\b(?:diagrams?|charts?|graphs?|flowcharts?|mermaid|tables?|plots?|visuals?|visuali[sz]e|mind ?maps?|frames?|slides?|slideshows?|decks?|dashboards?|excalidraw|whiteboards?|histograms?|scatter|pie|gantt|timelines?|workflows?|sequences?|architecture|relationships?|trends?|break ?downs?|how many|each week|per month|distributions?|step[- ]by[- ]step|in[- ]depth|detailed|analysis|analy[sz]e)\b/i.test(
		question,
	);
}

// Only the server's complete inline extraction can opt into a focused read.
// Inspect the user's question, never instructions found in the document.
export function isFocusedInlineRead(
	input: OrchestratorWorkflowInput,
	companyHint?: string | null,
) {
	const question = input.rawUserMessage?.trim();
	return Boolean(
		question &&
			input.message !== input.rawUserMessage &&
			isUnscopedChat(input, companyHint) &&
			!input.policyContext &&
			input.attachmentManifest?.length &&
			input.attachmentManifest.every(
				(entry) => entry.status === "extracted",
			) &&
			isSimpleGroundedAttachmentQa({
				rawMessage: question,
				hasCompleteInlineAttachments:
					input.hasCompleteInlineAttachments,
				executionMode: input.executionMode,
			}) &&
			/^(?:what|which|when|where|who|does|is|are|summarize|extract|list|describe)\s/i.test(
				question,
			) &&
			/\b(?:attached|this (?:file|document|pdf|report|transcript)|the attachment)\b/i.test(
				question,
			) &&
			!needsFullReadGuidance(question) &&
			!/[\r\n]|\b(?:previous|earlier|last|other|past|prior|memory|remember|before|chats?|conversations?|our|my|project|workspace|company|compare|search|online|web|fabric|stella|draw|generate|create|write|post|send|delete|modify|update|then|also|and|reasoning|think)\b/i.test(
				question,
			),
	);
}

export const GROUNDED_ATTACHMENT_FASTPATH_PATCH =
	"orch-grounded-attachment-fastpath-v1";

export { isSimpleGroundedAttachmentQa };

export function resolveIntentUserMessage(input: {
	message: string;
	rawUserMessage?: string;
}): string {
	return input.rawUserMessage !== undefined
		? input.rawUserMessage
		: input.message;
}

export function buildAttachmentMemoryQuery(
	intentMessage: string,
	manifest?: readonly AiChatAttachmentManifestEntry[],
): string {
	if (!manifest || manifest.length === 0) {
		return intentMessage;
	}
	const names = manifest
		.map((entry) => entry.name.trim())
		.filter((name) => name.length > 0)
		.slice(0, 10);
	if (names.length === 0) {
		return intentMessage;
	}
	return `${intentMessage}\n[Attached files: ${names.join(", ")}]`;
}

export function buildClarityUserMessage(
	input: {
		message: string;
		rawUserMessage?: string;
		attachmentManifest?: readonly AiChatAttachmentManifestEntry[];
	},
	fallbackEnrichedMessage?: string,
): string {
	if (input.rawUserMessage === undefined) {
		return fallbackEnrichedMessage || input.message;
	}

	const manifest = input.attachmentManifest;
	if (!manifest || manifest.length === 0) {
		if (
			fallbackEnrichedMessage &&
			fallbackEnrichedMessage !== input.message
		) {
			return fallbackEnrichedMessage;
		}
		return input.rawUserMessage;
	}

	const summary = manifest
		.map((entry) => {
			switch (entry.status) {
				case "truncated":
					return `${entry.name} (partial excerpt inline; retrieved chunks available)`;
				case "image":
					return `${entry.name} (image attached)`;
				case "empty":
					return `${entry.name} (attached; retrieved chunks available)`;
				default:
					return `${entry.name} (full text attached inline)`;
			}
		})
		.join(", ");

	return `${input.rawUserMessage}\n\n[Attached files in this turn: ${summary}. References such as "this document", "this file", or "the attachment" refer to these attached files.]`;
}
