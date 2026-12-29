import { resolveIntentUserMessage } from "./attachment-fast-path";
import {
	continuesGeneralExplanation,
	isSelfContainedExplanation,
} from "./stella-explanation";
import type { OrchestratorWorkflowInput } from "./types";

export const DISCOVERY_NAME = "search_fabric_context";
export const DISCOVERY_DESCRIPTION =
	"Search accessible project sources, meeting transcripts, work item titles and workspace files for internal facts. Use short terms. Repeat a named project in projectName to restrict all results to it. For comparisons include a distinct verificationQuery. Cite source names and flag incomplete coverage. Never send private terms to web search.";
export const discoveryDefinition = {
	description: DISCOVERY_DESCRIPTION,
	inputSchema: {
		type: "object",
		properties: {
			query: { type: "string", minLength: 1, maxLength: 320 },
			verificationQuery: { type: "string", minLength: 1, maxLength: 320 },
			projectName: { type: "string", minLength: 1, maxLength: 120 },
		},
		required: ["query"],
		additionalProperties: false,
	},
};
export type DiscoveryScope = { projectIds: string[]; projectName?: string };

export function canOfferDiscovery(input: OrchestratorWorkflowInput) {
	if (
		!input.allowContextDiscovery ||
		!input.companyContextAdvisor ||
		!input.conversationId ||
		!input.organizationId ||
		!input.enabledFabricToolIds?.includes(DISCOVERY_NAME) ||
		input.projectId ||
		input.workspaceIds?.length ||
		input.attachmentManifest?.length ||
		input.attachedImageUrls?.length ||
		input.attachedDocumentIds?.length ||
		input.usageFrameId ||
		input.launchWorkspaceId ||
		input.inheritedWorkspace
	) {
		return false;
	}
	// Keep the model's short prompt for standalone general explanations.
	const question = resolveIntentUserMessage(input);
	return input.history?.length
		? !continuesGeneralExplanation(question, input.history)
		: !isSelfContainedExplanation(question);
}

// Only skip intake when the user supplied both a source and a search topic.
// This does not schedule a search. The normal model and tool gates still apply.
export function explicitFabricLookup(message: string) {
	const text = message.trim();
	if (
		text.length > 320 ||
		/[\r\n`;<>{}]|https?:|\b(?:think|reasoning|deeply|in depth|step[- ]by[- ]step|this|that|these|those|itself|them|above|same|instead|except|ignore|exclude|never|not|without|avoid|only|web|online|internet|github|slack|teams|public|then|also|send|create|update|edit|remove|delete|post|publish|change|write|assign|move|run|push|merge|deploy|schedule|email|upload|download|share|cancel|open|close)\b|n['’]t\b/i.test(
			text,
		)
	) {
		return false;
	}
	const match =
		/^(?:please )?(?:in (?:the )?[\w -]{1,80} project(?: roadmap)?,? (?:search|look up|find) |(?:search|find|look up) (?:the |our |my )?(?:project (?:notes|sources|documents|roadmap)|workspace files|roadmap|work items) )(?:for )?(.+)$/i.exec(
			text,
		);
	const topic = match?.[1].split(/[.?!]/, 1)[0].trim();
	return (
		!!topic &&
		/[\p{L}\d]/u.test(topic) &&
		!/^(?:for|it|something|anything|more|me|details)$/i.test(topic)
	);
}

export const TICKET_STATUS_PATCH = "stella-roadmap-status-v1";

// Only self-contained requests with an explicit project and one ticket.
// Keep all extra instructions, comparisons and history requests on the agent.
export function ticketStatusRequest(message: string) {
	const text = message.trim();
	if (text.length > 240 || /[\r\n]/.test(text)) {
		return;
	}
	const request = text.replace(
		/[.?]?\s+cite (?:the )?(?:ticket|work item|source)\.?$/i,
		"",
	);
	const named =
		/^(?:please )?in (?:the )?([\p{L}\p{N}][\p{L}\p{N} _-]{0,79}) project(?: roadmap)?,? (.+)$/iu.exec(
			request,
		);
	const question = named?.[2] ?? request;
	const lookup =
		named &&
		/^(?:search for|look up|find) ((?:US|TASK|B|F)-\d{1,12})[.?] what(?: is|['’]s) its (?:current )?status\??$/i.exec(
			question,
		);
	const status =
		/^(?:what(?: is|['’]s) (?:the )?)?(?:current )?status (?:of |for )?((?:US|TASK|B|F)-\d{1,12})(?: in (?:the )?([\p{L}\p{N}][\p{L}\p{N} _-]{0,79}) project(?: roadmap)?)?[?.]?$/iu.exec(
			question,
		);
	const projectName = named?.[1] ?? status?.[2];
	const query = lookup?.[1] ?? status?.[1];
	if (
		!projectName ||
		!query ||
		(named && status?.[2]) ||
		/\b(?:and|or|my|our|this|that|same|other)\b/i.test(projectName)
	) {
		return;
	}
	return { projectName, query };
}
