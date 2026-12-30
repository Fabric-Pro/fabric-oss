import type { DirectChatWorkflowInput } from "../../types";
import {
	isPlainChatTurn,
	resolveIntentUserMessage,
} from "./attachment-fast-path";
import { canOfferDiscovery, DISCOVERY_NAME } from "./stella-discovery";
import type { OrchestratorWorkflowInput } from "./types";

export const CONTEXT_READ_PATCH = "stella-context-read-v1";

// Only self-contained questions may trigger a read without a model decision.
// Never interpret e.g. "plan a feature without using my files" as consent.
function classify(message: string) {
	if (message.length > 320 || /[\r\n]/.test(message)) {
		return;
	}
	const text = message.trim();
	const plan =
		/^(?:(?:can|could|would) you )?(?:please )?(?:help (?:me|us) )?plan (?:a |the |our )?(?:new |next )?feature(?: for ([\p{L}\p{N}][\p{L}\p{N} _-]{1,72}))?[?.!]?$/iu.exec(
			text,
		);
	if (plan) {
		const subject = plan[1]?.trim();
		// The subject is data for a selected reader only. Mixed requests,
		// scope modifiers and references stay on the ordinary agent path.
		if (
			subject &&
			/\b(?:no|never|not|avoid|without|only|except|ignore|exclude|instead|and|or|then|also|but|in|using|from|with|via|this|that|it|these|those|project|workspace|library|github|slack|teams|public|web|online|internet|send|delete|create|edit|assign|publish|deploy|share|run|post|write|update)\b/i.test(
				subject,
			)
		) {
			return;
		}
		return {
			kind: "plan",
			named: Boolean(subject),
			query: subject
				? `${subject} requirements decisions constraints`
				: "feature requirements user needs priorities decisions constraints",
		} as const;
	}
	if (
		/^(?:(?:what|which) projects am i (?:currently )?working on|(?:summari[sz]e|recap) my (?:current |active |recent )?projects)[?.]?(?: (?:please )?summari[sz]e (?:their |the )?(?:latest )?decisions, outstanding work,? and blockers[.]?)?(?: cite (?:your |the )?sources[.]?)?$/i.test(
			text,
		)
	) {
		return {
			kind: "recap",
			query: "current project status latest decisions outstanding work blockers",
		} as const;
	}
}

type PriorTurn = { role: string; content: unknown };

export function contextRequest(
	message: string,
	history?: readonly PriorTurn[],
) {
	const request = classify(message);
	if (request || !history?.length) {
		return request;
	}
	// Carry one clarification across turns. A previous assistant message
	// cannot initiate a lookup on its own or supply the search subject.
	const prompt = history.at(-2);
	const reply = history.at(-1);
	if (
		prompt?.role !== "user" ||
		typeof prompt.content !== "string" ||
		reply?.role !== "assistant" ||
		typeof reply.content !== "string" ||
		reply.content.length > 300 ||
		!/\b(?:which|what)\b[^?\n]{0,120}\bfeature\b[^?\n]*\?\s*$/i.test(
			reply.content,
		) ||
		!/^([\p{L}\p{N}][\p{L}\p{N} _-]{1,72})\.?$/u.test(message.trim()) ||
		/^(?:yes|no|why|how|thanks|stop|cancel|what|please|show|tell|list|summari[sz]e|search|forget|explain|find|switch)\b/i.test(
			message.trim(),
		)
	) {
		return;
	}
	const starter = classify(prompt.content);
	if (starter?.kind !== "plan" || starter.named) {
		return;
	}
	const clarified = classify(`Plan a feature for ${message.trim()}`);
	if (clarified?.kind === "plan") {
		return { ...clarified, continuation: true as const };
	}
}

export function isPlanningContinuation(
	request: ReturnType<typeof contextRequest>,
) {
	return !!request && "continuation" in request;
}

export function unscopedPlanning(input: OrchestratorWorkflowInput) {
	return (
		input.companyContextAdvisor &&
		!input.history?.length &&
		!input.policyContext &&
		!input.projectBriefEvidence &&
		isPlainChatTurn(input) &&
		classify(resolveIntentUserMessage(input))?.kind === "plan"
	);
}

export function contextReader(
	request: NonNullable<ReturnType<typeof contextRequest>>,
	project: boolean,
	workspace: boolean,
	discovery: boolean,
) {
	if (project && workspace) {
		return;
	}
	if (project) {
		return "project_rag_query";
	}
	if (workspace) {
		return "workspace_rag_query";
	}
	// A generic feature starter does not identify a project. Don't search
	// the whole organization or silently select a recently visited project.
	if (request.kind === "recap" && discovery) {
		return DISCOVERY_NAME;
	}
}

// Direct chat already prefetches attached files. Preserve that filter and
// use only the resulting evidence when a file or library was selected.
export function directContextMode(input: DirectChatWorkflowInput) {
	if (
		!input.companyContextAdvisor ||
		!input.organizationId ||
		input.featureKey ||
		input.approvedToolCall ||
		input.instanceId ||
		input.systemPrompt ||
		input.usageFrameId ||
		input.workspaceId ||
		(input.actingUserId && input.actingUserId !== input.userId)
	) {
		return "off";
	}
	if (
		input.forceDisableTools ||
		(input.history?.length &&
			!isPlanningContinuation(
				contextRequest(input.message, input.history),
			)) ||
		input.ragContext?.trim() ||
		input.attachedDocumentIds?.length ||
		input.inlineAttachmentContexts?.length ||
		(input.projectId &&
			(input.workspaceIds?.length || input.workspaceDocumentIds?.length))
	) {
		return "guide";
	}
	return "read";
}

export function openingContextRead(input: OrchestratorWorkflowInput) {
	if (
		!input.companyContextAdvisor ||
		!input.organizationId ||
		!input.conversationId ||
		input.policyContext ||
		input.projectBriefEvidence ||
		!isPlainChatTurn({
			...input,
			projectId: undefined,
			workspaceIds: undefined,
		})
	) {
		return;
	}
	const request = contextRequest(
		resolveIntentUserMessage(input),
		input.history,
	);
	if (
		!request ||
		(input.history?.length && !isPlanningContinuation(request))
	) {
		return;
	}
	const reader = contextReader(
		request,
		!!input.projectId,
		!!input.workspaceIds?.length,
		canOfferDiscovery(input),
	);
	if (!reader) {
		return;
	}
	// Project RAG is already available on attached projects. Require an
	// enabled search capability for an automatic read. Library Query is separate.
	const enabled = input.enabledFabricToolIds;
	if (
		!enabled?.includes(reader) &&
		!(reader === "project_rag_query" && enabled?.includes(DISCOVERY_NAME))
	) {
		return;
	}
	return {
		reader,
		args:
			reader === DISCOVERY_NAME
				? { query: request.query }
				: { query: request.query, topK: 4 },
	};
}
