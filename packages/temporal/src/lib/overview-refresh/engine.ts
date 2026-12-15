/**
 * The Project Overview refresh engine (Fizzy #2188): given a project, its
 * organization, the person who started the refresh and a mode, produce the
 * section outcomes, the recommendations and an explicit verdict for every
 * existing item it evaluated.
 *
 * Runs inside an activity. It reads, calls the model and returns; it writes
 * nothing. The returned value crosses into workflow history, so it is
 * JSON-safe and bounded by `OVERVIEW_REFRESH_CAPS`.
 *
 * - Section outcomes come from verified availability and the mode
 *   (`planOverviewSection`), never from the model. A Brief too thin to ground
 *   To Be recommendations makes no model call for its sections.
 * - One small structured call per list section, and one plain-text call for
 *   the Brief, each with an explicit output limit and a finish-reason check.
 *   Cost is attributed to the `project-overview-refresh` feature key.
 * - What the model returns is validated in code (`validateOverviewSectionOutput`):
 *   an invalid recommendation is dropped and the rest of the section survives.
 * - A provider that refuses the request, an availability or retrieval outage,
 *   or a section whose whole output stays unusable after its attempts THROWS
 *   an `OverviewRefreshEngineError`; it never becomes Insufficient Context.
 */

import {
	generateText,
	getAIModelWithMetadata,
	logModelUsageAsync,
	Output,
} from "@repo/ai";
import {
	type BudgetMetadata,
	computeMaxOutputTokenBudget,
} from "@repo/ai/lib/output-token-budget";
import { classifyProviderFailure } from "@repo/ai/lib/provider-failure-message";
import { requireStructuredOutput } from "@repo/ai/lib/structured-output";
import { describeModelCallError } from "@repo/ai/lib/usage-logging-middleware";
import { getBoundPromptForAgent } from "@repo/database";
import {
	canonicalOverviewDescription,
	OVERVIEW_REFRESH_CAPS,
	type OverviewRawAddition,
	type OverviewRawVerdict,
	type OverviewRefreshItem,
	type OverviewRefreshRecommendation,
	type OverviewRefreshResult,
	type OverviewSectionPlan,
	planOverviewSection,
	validateOverviewBriefProposal,
	validateOverviewSectionOutput,
} from "@repo/database/src/project-overview-rules";
import {
	type OverviewEvidence,
	overviewEvidenceSchema,
	overviewFlagDetailSchema,
	overviewProposedValueSchema,
	overviewSectionOutcomesSchema,
	overviewSourceCategoriesSchema,
} from "@repo/database/src/project-overview-schema";
import { logger } from "@repo/logs";
import { renderTemplate, type TemplateFormat } from "@repo/utils";
import {
	OVERVIEW_CLASSIFICATIONS,
	OVERVIEW_GOAL_HORIZONS,
	OVERVIEW_ITEM_SECTIONS,
	OVERVIEW_SECTIONS,
	type OverviewItemSection,
	type OverviewRefreshMode,
	type OverviewSection,
	oneOf,
} from "@repo/utils/project-overview";
import {
	PROJECT_OVERVIEW_REFRESH_FALLBACK_BODY,
	PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
} from "@repo/utils/project-overview-refresh-prompt";
import { APICallError, NoObjectGeneratedError, RetryError } from "ai";
import { AI_NON_RETRYABLE_ERROR_TYPES } from "../../workflows/ai-non-retryable-errors";
import {
	gatherOverviewRefreshContext,
	OVERVIEW_REFRESH_FEATURE_KEY,
	type OverviewRefreshContext,
} from "./context";
import {
	type OverviewProviderFailureDetail,
	OverviewRefreshEngineError,
} from "./errors";
import {
	briefSystemPrompt,
	briefUserPrompt,
	parseBriefAnswer,
	renderSources,
	sectionSystemPrompt,
	sectionUserPrompt,
} from "./prompt";
import {
	type OverviewSectionModelOutput,
	overviewSectionOutputSchema,
} from "./schemas";

export type {
	OverviewItemVerdict,
	OverviewRecommendationBase,
	OverviewRefreshRecommendation,
	OverviewRefreshResult,
	OverviewVerdictKind,
	OverviewVerdictSignature,
} from "@repo/database/src/project-overview-rules";
export {
	OVERVIEW_REFRESH_ENGINE_ERROR_CODES,
	OverviewRefreshEngineError,
	type OverviewRefreshEngineErrorCode,
} from "./errors";

const TASK_TYPE = "COMPLEX" as const;
/** Attempts per section call before its output counts as unusable. */
const SECTION_ATTEMPTS = 2;
/**
 * Output limits. A determining call returns a verdict with a rationale for
 * every item shown plus its additions, so its limit grows with the items: a
 * fixed limit would cut a long section off on every attempt. Clamped to the
 * resolved model's output cap and context window when they are known.
 */
const OUTPUT_TOKENS_BASE = 2_048;
const OUTPUT_TOKENS_PER_ENTRY = 250;
const SECTION_MAX_OUTPUT_TOKENS = 16_384;
const BRIEF_MAX_OUTPUT_TOKENS = 6_000;

function sectionOutputTokens(shownItems: number): number {
	return Math.min(
		SECTION_MAX_OUTPUT_TOKENS,
		OUTPUT_TOKENS_BASE +
			OUTPUT_TOKENS_PER_ENTRY *
				(shownItems + OVERVIEW_REFRESH_CAPS.additionsPerSection),
	);
}

/** Always explicit: the desired limit, lowered to what the model can take. */
function outputLimit(
	call: CallContext,
	desired: number,
	promptChars: number,
): number {
	return (
		computeMaxOutputTokenBudget(call.handle.metadata as BudgetMetadata, {
			promptChars,
			ceilingTokens: desired,
		}) ?? desired
	);
}

/** The project name as the editable body may quote it: one plain line. */
function plainProjectName(name: string): string {
	return name
		.replace(/[\s"<>`]+/g, " ")
		.trim()
		.slice(0, 200);
}

export interface OverviewRefreshEngineInput {
	projectId: string;
	/** The organization that owns the project. */
	organizationId: string;
	/** Who started the refresh: model, prompt binding and embeddings resolve for them. */
	userId: string;
	mode: OverviewRefreshMode;
}

export interface OverviewRefreshEngineOptions {
	/** Called between steps, so the activity can heartbeat. */
	onProgress?: () => void;
	abortSignal?: AbortSignal;
}

type ModelHandle = Awaited<ReturnType<typeof getAIModelWithMetadata>>;

interface CallContext {
	input: OverviewRefreshEngineInput;
	options: OverviewRefreshEngineOptions;
	handle: ModelHandle;
	instructions: string;
	promptVersionId: string | undefined;
}

function isAiConfigurationError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(AI_NON_RETRYABLE_ERROR_TYPES as readonly string[]).includes(error.name)
	);
}

/**
 * A provider error as the engine reports it. AI configuration errors keep
 * their own type; a request the provider refuses outright (an output schema
 * it will not accept, a bad request) is not retryable.
 */
function providerFailure(
	error: unknown,
	section: OverviewSection | null,
	handle?: ModelHandle,
): Error {
	const what = section ? `the ${section} request` : "model resolution";
	if (isAiConfigurationError(error)) {
		return error as Error;
	}
	const providerDetail = describeProviderFailure(error, handle);
	if (APICallError.isInstance(error) && !error.isRetryable) {
		return new OverviewRefreshEngineError(
			"PROVIDER_REFUSED",
			`The model provider refused ${what} (status ${error.statusCode ?? "unknown"})`,
			{ cause: error, section: section ?? undefined, providerDetail },
		);
	}
	const reason =
		RetryError.isInstance(error) || APICallError.isInstance(error)
			? "failed"
			: "errored";
	return new OverviewRefreshEngineError(
		"PROVIDER_ERROR",
		`The model provider ${reason} on ${what}`,
		{ cause: error, section: section ?? undefined, providerDetail },
	);
}

/** A provider error code is logged only when it reads as one. */
const PROVIDER_ERROR_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;

function providerToken(value: unknown): string | null {
	return typeof value === "string" && PROVIDER_ERROR_TOKEN.test(value)
		? value
		: null;
}

/**
 * Which provider and model a failed call went to and how the provider
 * answered. The SDK wraps exhausted retries in a RetryError, so its last
 * error carries the status. Only structured fields: the provider's text can
 * echo the project's material, the request URL or a key fragment.
 */
function describeProviderFailure(
	error: unknown,
	handle: ModelHandle | undefined,
): OverviewProviderFailureDetail {
	const answer = RetryError.isInstance(error) ? error.lastError : error;
	const apiError = APICallError.isInstance(answer) ? answer : null;
	const { details } = describeModelCallError(answer);
	return {
		provider: handle?.metadata.provider ?? null,
		model: handle?.metadata.modelString ?? null,
		statusCode: apiError?.statusCode ?? null,
		providerRetryable: apiError ? apiError.isRetryable : null,
		failure: classifyProviderFailure(answer),
		errorCode: providerToken(details?.code),
		errorType: providerToken(details?.type),
	};
}

function recordUsage(
	call: CallContext,
	usage: Parameters<typeof logModelUsageAsync>[0]["usage"],
	startedAt: number,
): void {
	logModelUsageAsync({
		context: {
			userId: call.input.userId,
			organizationId: call.input.organizationId,
		},
		metadata: call.handle.metadata,
		taskType: TASK_TYPE,
		usage,
		latencyMs: Date.now() - startedAt,
		projectId: call.input.projectId,
	});
}

async function callSection(
	call: CallContext,
	section: OverviewItemSection,
	system: string,
	prompt: string,
	shownItems: number,
): Promise<OverviewSectionModelOutput> {
	const schema = overviewSectionOutputSchema(section);
	const maxOutputTokens = outputLimit(
		call,
		sectionOutputTokens(shownItems),
		system.length + prompt.length,
	);
	for (let attempt = 1; attempt <= SECTION_ATTEMPTS; attempt++) {
		call.options.onProgress?.();
		const startedAt = Date.now();
		try {
			const result = await requireStructuredOutput(
				generateText({
					model: call.handle.model,
					output: Output.object({ schema }),
					system,
					prompt,
					maxOutputTokens,
					abortSignal: call.options.abortSignal,
				}),
			);
			call.handle.trackUsage();
			recordUsage(call, result.usage, startedAt);
			if (result.finishReason !== "stop") {
				logger.warn("[OverviewRefresh] Section answer did not finish", {
					projectId: call.input.projectId,
					section,
					attempt,
					finishReason: result.finishReason,
				});
				continue;
			}
			return result.output as OverviewSectionModelOutput;
		} catch (error) {
			if (NoObjectGeneratedError.isInstance(error)) {
				logger.warn("[OverviewRefresh] Section answer was unreadable", {
					projectId: call.input.projectId,
					section,
					attempt,
					finishReason: error.finishReason,
				});
				continue;
			}
			throw providerFailure(error, section, call.handle);
		}
	}
	throw new OverviewRefreshEngineError(
		"SECTION_OUTPUT_UNUSABLE",
		`The ${section} answer was unusable after ${SECTION_ATTEMPTS} attempts`,
		{ section },
	);
}

async function callBrief(
	call: CallContext,
	system: string,
	prompt: string,
): Promise<ReturnType<typeof parseBriefAnswer>> {
	const maxOutputTokens = outputLimit(
		call,
		BRIEF_MAX_OUTPUT_TOKENS,
		system.length + prompt.length,
	);
	for (let attempt = 1; attempt <= SECTION_ATTEMPTS; attempt++) {
		call.options.onProgress?.();
		const startedAt = Date.now();
		let result: Awaited<ReturnType<typeof generateText>>;
		try {
			result = await generateText({
				model: call.handle.model,
				system,
				prompt,
				maxOutputTokens,
				abortSignal: call.options.abortSignal,
			});
		} catch (error) {
			throw providerFailure(error, "brief", call.handle);
		}
		call.handle.trackUsage();
		recordUsage(call, result.usage, startedAt);
		if (result.finishReason !== "stop") {
			logger.warn("[OverviewRefresh] Brief answer did not finish", {
				projectId: call.input.projectId,
				attempt,
				finishReason: result.finishReason,
			});
			continue;
		}
		const parsed = parseBriefAnswer(result.text);
		if (parsed.kind !== "unusable") {
			return parsed;
		}
	}
	throw new OverviewRefreshEngineError(
		"SECTION_OUTPUT_UNUSABLE",
		`The brief answer was unusable after ${SECTION_ATTEMPTS} attempts`,
		{ section: "brief" },
	);
}

function evidenceFor(
	context: OverviewRefreshContext,
	ids: readonly string[],
): OverviewEvidence {
	const byId = new Map(context.sources.map((source) => [source.id, source]));
	return ids.flatMap((id) => {
		const source = byId.get(id.trim());
		return source ? [source.reference] : [];
	});
}

function toRawOutput(
	context: OverviewRefreshContext,
	output: OverviewSectionModelOutput,
	aliasToId: Map<string, string>,
): { verdicts: OverviewRawVerdict[]; additions: OverviewRawAddition[] } {
	return {
		verdicts: output.verdicts.map((verdict) => ({
			// An alias the prompt did not show stays as written, and validation
			// drops it as an unknown item.
			itemId: aliasToId.get(verdict.item.trim()) ?? verdict.item,
			action: verdict.verdict,
			conflictSubject:
				verdict.conflict === "NONE" ? null : verdict.conflict,
			labels: verdict.labels,
			classification: oneOf(
				OVERVIEW_CLASSIFICATIONS,
				verdict.classification,
			),
			horizon: oneOf(OVERVIEW_GOAL_HORIZONS, verdict.horizon),
			rationale: verdict.rationale,
			confidence: verdict.confidence,
			evidence: evidenceFor(context, verdict.sources),
		})),
		additions: output.additions.map((addition) => ({
			label: addition.label,
			classification: addition.classification,
			horizon: oneOf(OVERVIEW_GOAL_HORIZONS, addition.horizon),
			rationale: addition.rationale,
			confidence: addition.confidence,
			evidence: evidenceFor(context, addition.sources),
		})),
	};
}

async function resolveInstructions(
	input: OverviewRefreshEngineInput,
	projectName: string,
): Promise<{ instructions: string; promptVersionId: string | undefined }> {
	const bound = await getBoundPromptForAgent({
		agentName: PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
		documentType: "GENERAL",
		storyKind: null,
		userId: input.userId,
		organizationId: input.organizationId,
		projectId: input.projectId,
	});
	const rendered = await renderTemplate({
		format: (bound?.format as TemplateFormat | undefined) ?? "HANDLEBARS",
		template:
			bound?.version?.content ?? PROJECT_OVERVIEW_REFRESH_FALLBACK_BODY,
		variables: { project_name: plainProjectName(projectName) },
		escape: false,
	});
	if (rendered.error) {
		logger.warn("[OverviewRefresh] Prompt render failed; using raw body", {
			projectId: input.projectId,
		});
	}
	return {
		instructions: rendered.rendered,
		promptVersionId: bound?.version?.id,
	};
}

/** Runtime check of the frozen contract before it leaves the engine. */
function assertContract(result: OverviewRefreshResult): void {
	overviewSectionOutcomesSchema.parse(result.sectionOutcomes);
	overviewSourceCategoriesSchema.parse(result.sourceCategories);
	for (const recommendation of result.recommendations) {
		overviewEvidenceSchema.parse(recommendation.evidence);
		if (recommendation.proposedValue !== null) {
			overviewProposedValueSchema.parse(recommendation.proposedValue);
		}
		if (recommendation.flagDetail !== null) {
			overviewFlagDetailSchema.parse(recommendation.flagDetail);
		}
	}
}

/**
 * Run one refresh. Throws `OverviewRefreshEngineError` on any failure (or an
 * AI configuration error of its own type); returns nothing partial.
 */
export async function runOverviewRefreshEngine(
	input: OverviewRefreshEngineInput,
	options: OverviewRefreshEngineOptions = {},
): Promise<OverviewRefreshResult> {
	const context = await gatherOverviewRefreshContext(input);
	options.onProgress?.();

	const briefChars = canonicalOverviewDescription(context.description).length;
	const plans = Object.fromEntries(
		OVERVIEW_SECTIONS.map((section) => [
			section,
			planOverviewSection({
				mode: input.mode,
				section,
				availability: context.availability,
				briefChars,
				hasContextBeyondBrief: context.sources.length > 0,
			}),
		]),
	) as Record<OverviewSection, OverviewSectionPlan>;

	const result: OverviewRefreshResult = {
		sectionOutcomes: Object.fromEntries(
			OVERVIEW_SECTIONS.map((section) => [
				section,
				plans[section].outcome,
			]),
		) as OverviewRefreshResult["sectionOutcomes"],
		sourceCategories: context.sourceCategories,
		recommendations: [],
		verdicts: [],
	};

	const needsCall = (section: OverviewSection) =>
		plans[section].determine || plans[section].recommendToBe;
	if (!OVERVIEW_SECTIONS.some(needsCall)) {
		assertContract(result);
		logger.info("[OverviewRefresh] No section needs a model call", {
			projectId: input.projectId,
			mode: input.mode,
		});
		return result;
	}

	const { instructions, promptVersionId } = await resolveInstructions(
		input,
		context.projectName,
	);
	let handle: ModelHandle;
	try {
		handle = await getAIModelWithMetadata(
			{ taskType: TASK_TYPE },
			{
				userId: input.userId,
				organizationId: input.organizationId,
				projectId: input.projectId,
				promptVersionId,
				featureKey: OVERVIEW_REFRESH_FEATURE_KEY,
			},
		);
	} catch (error) {
		throw providerFailure(error, null);
	}
	const call: CallContext = {
		input,
		options,
		handle,
		instructions,
		promptVersionId,
	};
	const sourcesText = renderSources(context.sources);
	const dropped: Record<string, number> = {};

	for (const section of OVERVIEW_ITEM_SECTIONS) {
		const plan = plans[section];
		if (!needsCall(section)) {
			continue;
		}
		const items: OverviewRefreshItem[] = context.items.filter(
			(item) => item.section === section,
		);
		const aliases = items
			.slice(0, OVERVIEW_REFRESH_CAPS.evaluatedItemsPerSection)
			.map((item, index) => ({ alias: `I${index + 1}`, item }));
		const aliasToId = new Map(
			aliases.map(({ alias, item }) => [alias, item.id]),
		);

		const output = await callSection(
			call,
			section,
			sectionSystemPrompt(instructions, section, plan),
			sectionUserPrompt({
				projectName: context.projectName,
				description: context.description,
				section,
				aliases,
				reviewLabels: context.reviewLabels[section],
				sourcesText,
			}),
			aliases.length,
		);
		const raw = toRawOutput(context, output, aliasToId);
		const validated = validateOverviewSectionOutput({
			section,
			plan,
			// Every item counts for duplicates; only the shown ones can be
			// evaluated, because only they have an alias.
			items,
			additions: raw.additions,
			verdicts: raw.verdicts,
		});
		result.recommendations.push(...validated.recommendations);
		result.verdicts.push(...validated.verdicts);
		for (const [reason, count] of Object.entries(validated.dropped)) {
			dropped[`${section}.${reason}`] = count ?? 0;
		}
	}

	if (needsCall("brief")) {
		const answer = await callBrief(
			call,
			briefSystemPrompt(instructions),
			briefUserPrompt({ description: context.description, sourcesText }),
		);
		if (answer.kind === "replacement") {
			const recommendation: OverviewRefreshRecommendation | null =
				validateOverviewBriefProposal({
					plan: plans.brief,
					description: context.description,
					text: answer.text,
					rationale: answer.rationale,
					confidence: answer.confidence,
					evidence: evidenceFor(context, answer.sources),
				});
			if (recommendation) {
				result.recommendations.push(recommendation);
			} else {
				dropped["brief.INVALID"] = 1;
			}
		}
	}

	assertContract(result);
	logger.info("[OverviewRefresh] Refresh produced", {
		projectId: input.projectId,
		mode: input.mode,
		recommendationCount: result.recommendations.length,
		verdictCount: result.verdicts.length,
		dropped,
	});
	return result;
}
