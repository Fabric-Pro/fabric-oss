import {
	answerPrompt,
	needSource,
	recallPrompt,
	topicQuestion,
	tutorStart,
} from "@repo/utils/socratic-tutor";
import {
	guideAwaitingReply,
	guideStart,
	isProjectBriefStarter,
} from "@repo/utils/stella-guide";
/**
 * Intent-clarity activity for the Fabric Agent orchestrator.
 *
 * A lightweight LLM call that decides whether the user's request is ambiguous
 * enough to warrant ONE clarifying question before the orchestrator commits to
 * an (expensive) multi-agent plan. Mirrors the clarifying-question card used by
 * the document agents: returns a concise question + up to 3 short suggested
 * answers. Fail-safe — any error returns "no clarification" so the orchestration
 * is never blocked by the clarity check.
 *
 * Modeled on the lightweight LLM-call pattern in activities/weave/loom-routing.ts.
 */

import { AI_CALL_PURPOSES } from "@repo/ai/lib/call-purpose";
import { logger } from "@repo/logs";
import { usageOriginFields } from "../../workflows/orchestrator/usage-attribution";
import { isFocusedChat } from "../lib/definition-question";
import { resolveFabricSelfKnowledgeIntakeRule } from "../lib/fabric-self-knowledge";
import {
	activityAbortSignal,
	guardTurnModel,
	rethrowIfTurnStopped,
	startHeartbeatTicker,
	type TurnScope,
} from "./turn-dispatch";

/**
 * Heartbeat cadence while the clarity call runs. The proxy's heartbeat
 * timeout is 30 s (workflows/orchestrator/index.ts); the ticker is what lets
 * a Stop reach this activity while it waits on the provider.
 */
const CLARITY_HEARTBEAT_INTERVAL_MS = 5_000;

/**
 * Room for the project block: its summary, its work item categories and the
 * page the user has open (`<current_page>`), which can list 30 items.
 */
const PROJECT_CONTEXT_CHARS = 8000;

export interface AnalyzeIntentClarityInput {
	plainChat?: boolean;
	message: string;
	projectContext?: string;
	/**
	 * The organization the chat works for, when the Advisor may search its
	 * company context: the preload's company-context hint, header and all.
	 * Without it "our company" reads as unresolved.
	 */
	organizationContext?: string;
	conversationSummary?: string;
	/** Required for model resolution (mirrors loom-routing). */
	userId: string;
	organizationId?: string;
	/**
	 * The chat conversation this call serves, when there is one. Recorded on
	 * the usage-log row for cost attribution only.
	 */
	conversationId?: string;
	frameId?: string;
	projectId?: string;
	/**
	 * The chat turn this check belongs to. When set, the turn record is
	 * consulted before the model request, and a refusal (the user stopped
	 * the turn) is thrown rather than converted into "no clarification".
	 */
	turnScope?: TurnScope;
}

export interface AnalyzeIntentClarityResult {
	needsClarification: boolean;
	question?: string;
	options?: string[];
	reasoning?: string;
}

/**
 * The organization rule, sent only with an organization context. Without one
 * the prompt is exactly what it was before the rule existed, so a turn that
 * cannot search company context (a guest's, a run without ready sources) is
 * still asked which company "ours" means when that is unresolved.
 */
const ORGANIZATION_CONTEXT_RULE = `"Organization context" names the organization the user works for, and it is binding too:
- "Our company", "our organization" and similar explicit references to the user's own company mean that organization; never ask which company such a reference means. "We" and "us" are read in the conversation's context like any other reference, and may mean someone else, such as a client's team. A request about another company (a client, prospect, partner or competitor) that the conversation does not name is judged as usual.
- The organization's own material (capabilities, services, case studies, positioning) is searched by the system directly. Never ask what material exists or where it is. Which piece of it to use is judged as usual: when several would lead to materially different work, asking is fine.`;

const intentClarityPrompt = (
	organizationRule: string,
) => `You are the intake reviewer for a multi-agent software-delivery assistant. Before the system commits to an expensive multi-step plan, decide whether the user's request is ambiguous in a way that would MATERIALLY change the work.

Ask a clarifying question ONLY when there is genuine, material ambiguity — an unclear target or scope, an unstated key decision, or multiple plausible interpretations that lead to very different work. If the request is clear enough to act on, DO NOT ask — let the system proceed.

"Conversation so far" is the conversation this request belongs to, and it is binding:
- NEVER ask something the conversation already answers, however it was phrased. Treat an answer given earlier as settled — it does not expire, and asking again is the single worst failure here.
- NEVER re-ask a question that already appears in the conversation, even when the reply was partial or indirect. If a "Clarification — <question>: <answer>" line is present, that question is closed.
- Read the request in the conversation's context. A request that looks ambiguous alone is often fully determined by what was just discussed — a bare "10 of them" or "do it for the other one" is clear when the subject is established above.
- A short agreement in any language ("yes", "go ahead", "do it", "ok", "давай", "так") right after the assistant offered or proposed something accepts that offer. It is clear: never ask what it means.
- Only what is genuinely still unresolved after reading the conversation is a candidate.

"Project context", when present, is the project this conversation is attached to, and it is binding too:
- "This project", "the project", "our project" and similar references mean that project. Never ask which project is meant, and never treat the project as an unstated target.
- Identifiers shaped like a prefix plus a number — "F-12", "F-012", "US-7" (features) or "B-3" (bugs) — name items on that project's roadmap, which the system reads directly. Never ask what such an identifier is, what kind of item it names or where it lives; a request naming them (e.g. "compare F-003 and F-005") is clear on that point, though any other ambiguity in it is judged as usual.
- The project's documents (PRDs, specs, architecture docs and the rest) and its Context-tab sources (uploaded files, links, notes, transcripts) are listed and read by the system directly. Never ask which documents, PRDs, files or sources exist, how many there are, or which one is meant when the request names a kind ("the PRD", "our specs", "the uploaded files") — the system finds them, and reads every match when there is more than one.

${organizationRule}That said, do NOT stay silent on a real gap: if the conversation genuinely does not settle it, ask as normal. Suppressing a needed question is also a failure — the test is whether the conversation answers it, not whether a conversation exists.

When you ask, provide ONE concise question and up to 3 short, distinct suggested answers (the user can also type their own). Use calm, neutral language; never imply an answer is required or "best". Be conservative: when in doubt, do NOT ask.

Respond with JSON only:
{ "needsClarification": boolean, "question": "<one concise question; omit when false>", "options": ["<short>", "<short>", "<short>"], "reasoning": "<one short sentence>" }`;

/**
 * The reviewer's rules beyond the base prompt: the organization rule when the
 * turn has an organization context, and the Fabric rule when
 * FABRIC_SELF_KNOWLEDGE is on. With neither, the prompt is exactly what it was
 * before either existed.
 */
function intentClarityInstructions(
	hasOrganizationContext: boolean,
	fabricRule: string | null,
): string {
	const rules = [
		hasOrganizationContext ? ORGANIZATION_CONTEXT_RULE : null,
		fabricRule,
	].filter(Boolean);
	return intentClarityPrompt(rules.map((rule) => `${rule}\n\n`).join(""));
}

/**
 * Decide whether to ask the user a single clarifying question before planning.
 * Fail-safe — returns { needsClarification: false } on any failure, EXCEPT a
 * stop: a cancelled activity or a refused turn dispatch is rethrown, because
 * "proceed without clarification" would carry a stopped turn on.
 */
export async function analyzeIntentClarityActivity(
	input: AnalyzeIntentClarityInput,
): Promise<AnalyzeIntentClarityResult> {
	const message = (input.message || "").trim();
	const summary = input.conversationSummary?.trimEnd();
	// The clarity model only sees the raw request, never the authorized
	// excerpts. The selected project and the starter already define the task.
	if (input.projectId && isProjectBriefStarter(message)) {
		return {
			needsClarification: false,
			reasoning: "The project brief has an explicit scope.",
		};
	}
	if (
		guideStart(message) !== null ||
		(summary && guideAwaitingReply(summary)) ||
		tutorStart(message) !== null ||
		summary?.endsWith(answerPrompt) ||
		summary?.endsWith(recallPrompt) ||
		summary?.endsWith(topicQuestion) ||
		summary?.endsWith(needSource)
	) {
		return {
			needsClarification: false,
			reasoning: "Stella is following a guided conversation.",
		};
	}
	if (!message) {
		return { needsClarification: false, reasoning: "Empty message." };
	}

	if (
		input.plainChat &&
		!input.projectId &&
		!input.projectContext &&
		!input.organizationContext &&
		!input.frameId &&
		isFocusedChat(message, Boolean(summary))
	) {
		return {
			needsClarification: false,
			reasoning: "Clear conversational request.",
		};
	}

	// Outside the model's try: the resolver never throws, and falls back to
	// the default rule on its own when the flag or the prompt cannot be read.
	const fabricRule = await resolveFabricSelfKnowledgeIntakeRule({
		userId: input.userId,
		organizationId: input.organizationId,
		projectId: input.projectId,
	});
	const stopHeartbeat = startHeartbeatTicker(CLARITY_HEARTBEAT_INTERVAL_MS);
	try {
		const { generateText } = await import("ai");
		const { getAIModel } = await import("@repo/ai");

		const model = await getAIModel(
			{ taskType: "SIMPLE" },
			{
				userId: input.userId,
				organizationId: input.organizationId,
				callPurpose: AI_CALL_PURPOSES.intentClarity,
				featureKey: "chat-agent",
				...usageOriginFields(input),
			},
		);

		// Every physical request — the SDK's own retries included — is
		// checked against the turn record (see guardTurnModel).
		const guarded = guardTurnModel(model, input.turnScope);
		const result = await generateText({
			model: guarded.model,
			// A cancelled activity aborts the request in flight.
			abortSignal: activityAbortSignal(),
			instructions: intentClarityInstructions(
				Boolean(input.organizationContext),
				fabricRule,
			),
			messages: [
				{
					role: "user",
					// Context first, request last: the reviewer has to judge the
					// request *in* the conversation, and leading with the bare
					// request invites it to anchor on that alone and re-ask
					// something already settled above (Fizzy #2406).
					content: `${
						input.conversationSummary
							? `## Conversation so far\n${input.conversationSummary.slice(0, 2000)}\n\n`
							: ""
					}${
						input.organizationContext
							? `## Organization context\n${input.organizationContext.slice(0, 1000)}\n\n`
							: ""
					}${
						input.projectContext
							? `## Project context\n${input.projectContext.slice(0, PROJECT_CONTEXT_CHARS)}\n\n`
							: ""
					}## User request\n${message}`,
				},
			],
			temperature: 0.1,
			maxOutputTokens: 400,
		});

		const jsonMatch = result.text.match(/\{[\s\S]*\}/);
		if (!jsonMatch) {
			return {
				needsClarification: false,
				reasoning: "No structured response.",
			};
		}

		const parsed = JSON.parse(jsonMatch[0]) as AnalyzeIntentClarityResult;
		if (!parsed.needsClarification) {
			return { needsClarification: false, reasoning: parsed.reasoning };
		}

		const question =
			typeof parsed.question === "string" ? parsed.question.trim() : "";
		if (!question) {
			return {
				needsClarification: false,
				reasoning: "Flagged ambiguous but produced no question.",
			};
		}

		const options = Array.isArray(parsed.options)
			? parsed.options
					.filter(
						(o): o is string =>
							typeof o === "string" && o.trim() !== "",
					)
					.map((o) => o.trim())
					.slice(0, 3)
			: [];

		return {
			needsClarification: true,
			question,
			options,
			reasoning: parsed.reasoning,
		};
	} catch (error) {
		rethrowIfTurnStopped(error);
		// Never block the orchestration on a clarity-check failure — proceed.
		logger.warn(
			"[analyzeIntentClarity] failed; proceeding without clarification",
			{ error: error instanceof Error ? error.message : String(error) },
		);
		return {
			needsClarification: false,
			reasoning: "Clarity check failed.",
		};
	} finally {
		stopHeartbeat();
	}
}
