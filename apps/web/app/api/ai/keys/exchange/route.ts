import { AnthropicFederationUnavailableError } from "@repo/database/prisma/queries/anthropic-federation";
/**
 * AI Token Exchange Endpoint
 *
 * Exchanges an AI token (short-lived JWT) for actual API credentials.
 * This is the single point of access for AI API keys in the system.
 *
 * Flow:
 * 1. Extract and verify JWT token from X-AI-Token header
 * 2. Extract userId and organizationId from token claims
 * 3. Look up the user/org's default AI provider configuration
 * 4. Look up Jina API key for web search/scraping (if configured)
 * 5. Return the API key, provider, model, base URL, and Jina key
 *
 * Security:
 * - Token must be valid and not expired
 * - Only the exchange endpoint can access decrypted API keys
 * - All exchanges are logged for auditing
 */

import { chatGptPlanModelOverride } from "@repo/agent-types/chatgpt-plan-fetch";
import {
	type AIModelMetadata,
	DEFAULT_BASE_URLS,
	getAIModelWithMetadata,
	isReasoningModelName,
} from "@repo/ai";
import {
	chatGptPlanExhaustedRefusal,
	chatGptPlanReconnectRefusal,
	getChatGptPlanAgentConfig,
} from "@repo/ai/lib/chatgpt-plan/agent-config";
import { runWithAiInteractiveContext } from "@repo/ai/lib/chatgpt-plan/interactive-context";
import { parseExchangedPlanSource } from "@repo/ai/lib/chatgpt-plan/plan-source-key";
import { asAiJobKey } from "@repo/ai/lib/job-context";
import { resolveOllamaPick } from "@repo/ai/lib/ollama-servers";
import {
	AI_TOKEN_HEADER,
	getRemainingValidity,
	verifyAIToken,
} from "@repo/ai-token";
import {
	getModelByCanonicalName,
	getSearchProviderConfig,
} from "@repo/database";
import { decryptApiKey } from "@repo/utils";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

interface ExchangeResponse {
	/** Resolved catalog identity for model-family capabilities. */
	canonicalModelName?: string;
	modelPinned?: true;
	isReasoningModel?: boolean;
	maxOutputTokens?: number | null;
	contextWindow?: number | null;
	apiKey: string;
	credentialKind?: "bearer";
	accessToken?: string;
	credentialExpiresAt?: number;
	provider: string;
	model: string;
	baseUrl?: string;
	expiresIn: number;
	billingMode?: string;
	billingCustomerId?: string;
	/** Jina AI API key for web search/scraping (if user has configured) */
	jinaApiKey?: string;
	/** For Azure AI Foundry - the user-defined deployment name */
	deploymentName?: string;
	/**
	 * The ChatGPT plan behind `apiKey`, by its opaque key, when one serves the
	 * agent (Fizzy #2770). Sent back in `excludeSources` after that plan
	 * refuses a call as spent, to get another plan's token.
	 */
	planSource?: string;
}

/**
 * The plans the agent asks to skip, read from an optional JSON body: the
 * opaque keys this endpoint handed out, `user:<id>` or `org:<id>`, with or
 * without the sign-in fingerprint (Fizzy #3037), which an exclusion ignores.
 * Only an exclusion; one naming no plan of this token's member or
 * organization matches nothing in the resolver.
 */
async function readExcludedSources(request: Request): Promise<string[]> {
	try {
		const body = (await request.json()) as { excludeSources?: unknown };
		return Array.isArray(body?.excludeSources)
			? body.excludeSources
					.flatMap((key: unknown) => {
						const parsed =
							typeof key === "string"
								? parseExchangedPlanSource(key)
								: null;
						return parsed ? [parsed.key] : [];
					})
					.slice(0, 20)
			: [];
	} catch {
		return [];
	}
}

interface ErrorResponse {
	error: string;
	code?: string;
	/** A spent ChatGPT plan window's reset time, when known. */
	resetAt?: string | null;
}

/**
 * POST /api/ai/keys/exchange
 *
 * Exchange an AI token for API credentials.
 *
 * Headers:
 *   X-AI-Token: <jwt-token>
 *
 * Response:
 *   200: { apiKey, provider, model, baseUrl?, expiresIn }
 *   401: { error, code } - Token invalid/expired
 *   404: { error } - No AI provider configured
 *   500: { error } - Server error
 */
export async function POST(
	request: Request,
): Promise<NextResponse<ExchangeResponse | ErrorResponse>> {
	try {
		// Extract token from header
		const token = request.headers.get(AI_TOKEN_HEADER);

		if (!token) {
			return NextResponse.json(
				{
					error: `Missing ${AI_TOKEN_HEADER} header`,
					code: "MISSING_TOKEN",
				},
				{ status: 401 },
			);
		}

		// Verify the token
		const verifyResult = await verifyAIToken(token);

		if (!verifyResult.valid) {
			console.warn(
				"[AI Exchange] Token verification failed:",
				verifyResult.error,
			);
			return NextResponse.json(
				{
					error: verifyResult.error,
					code: verifyResult.code,
				},
				{ status: 401 },
			);
		}

		const { claims } = verifyResult;
		const userId = claims.sub;
		const organizationId = claims.org;
		const source = claims.src;

		// Log the exchange request for auditing
		console.log("[AI Exchange] Token exchange request", {
			userId,
			organizationId: organizationId || "none",
			source,
			remainingValidity: getRemainingValidity(claims),
		});

		const excludePlanSources = await readExcludedSources(request);
		// The job the token was minted for: a bulk run a person started
		// resolves as that job, on the organization's shared plans, never the
		// member's own (Fizzy #2770). An unknown key is dropped.
		const jobType = asAiJobKey(claims.jt);

		// Get AI model with metadata using centralized entry point
		// This handles provider resolution, model selection, and usage tracking
		let modelResult: Awaited<ReturnType<typeof getAIModelWithMetadata>>;
		try {
			const resolve = () =>
				getAIModelWithMetadata(
					{
						taskType:
							source === "copilotkit-document"
								? "TOOL_CALLING"
								: "COMPLEX",
						...(claims.mo ? { modelOverride: claims.mo } : {}),
					},
					// Only a token minted for the member's own interactive work
					// may resolve their ChatGPT plan (Fizzy #2939).
					{
						userId,
						organizationId,
						planEligible: claims.pe === true,
						...(jobType && { jobType }),
						// A bulk run a person let bill the organization's
						// provider once every shared plan is spent.
						...(claims.af === true && {
							apiFallbackApproved: true,
						}),
						...(excludePlanSources.length > 0 && {
							excludePlanSources,
						}),
					},
				);
			// Minted while an admin acted as the member: resolved as that same
			// impersonated request, which the plan gate refuses outright — even
			// for work the member let run on their plan in the background.
			modelResult = claims.imp
				? await runWithAiInteractiveContext(
						{ userId, impersonated: true },
						resolve,
					)
				: await resolve();
		} catch (error) {
			if (error instanceof AnthropicFederationUnavailableError) {
				return NextResponse.json(
					{
						error: error.message,
						code: "ANTHROPIC_FEDERATION_UNAVAILABLE",
					},
					{ status: 409 },
				);
			}
			const reconnect = chatGptPlanReconnectRefusal(error);
			if (reconnect) {
				return NextResponse.json(reconnect.body, {
					status: reconnect.status,
				});
			}
			const exhausted = chatGptPlanExhaustedRefusal(error);
			if (exhausted) {
				return NextResponse.json(exhausted.body, {
					status: exhausted.status,
				});
			}
			if (source === "copilotkit-document" && claims.mo) {
				return unavailableModel(claims.mo.startsWith("ollama:"));
			}
			console.warn("[AI Exchange] No AI provider configured", {
				userId,
				organizationId,
			});
			// A job's own reason (a bulk run with no shared plan to run on)
			// says what to do; otherwise the generic sentence.
			const jobReason =
				jobType &&
				error instanceof Error &&
				error.name === "AIProviderNotConfiguredError" &&
				error.message
					? error.message
					: null;
			return NextResponse.json(
				{
					error:
						jobReason ??
						"No AI provider configured. Please configure an AI provider in Settings.",
				},
				{ status: 404 },
			);
		}

		const { metadata, trackUsage } = modelResult;
		// The plan resolution reports a pick only when it served that pick
		// (Fizzy #3122); its model ID can differ from the picked catalog name.
		const planPick =
			metadata.provider === "OPENAI_CHATGPT_PLAN" &&
			metadata.planPick !== undefined &&
			metadata.planPick === chatGptPlanModelOverride(claims.mo)
				? metadata.planPick
				: null;
		// API overrides report their selection source; plan overrides report
		// the pick they served, because plan selectionSource stays chatgpt_plan.
		const modelPinned =
			!!claims.mo &&
			(metadata.selectionSource === "override" || planPick !== null);

		// A local pick is a separate, member-checked route. Never put
		// organization credentials or deployment hints on that connection.
		if (claims.mo?.startsWith("ollama:")) {
			if (
				metadata.provider === "CUSTOM" &&
				metadata.selectionSource === "ollama" &&
				metadata.modelString === claims.mo &&
				metadata.answerSnapshot
			) {
				const local = await resolveOllamaPick(
					claims.mo,
					userId,
					organizationId,
					metadata.answerSnapshot,
				).catch(() => null);
				if (local) {
					trackUsage();
					return NextResponse.json(
						{
							modelPinned: true,
							provider: local.provider,
							model: local.deploymentName,
							canonicalModelName: local.canonicalName,
							baseUrl: local.baseUrl,
							deploymentName: local.deploymentName,
							apiKey: local.apiKey,
							expiresIn: getRemainingValidity(claims),
							billingMode: metadata.billingMode,
						},
						{ headers: { "Cache-Control": "no-store" } },
					);
				}
			}
			return unavailableModel(true);
		}
		if (
			source === "copilotkit-document" &&
			claims.mo &&
			(!modelPinned || metadata.planSpentPersonalKey)
		) {
			return unavailableModel();
		}
		// Overrides and plan resolutions can omit caps; fill them from the
		// resolved canonical model, rather than from the organization task model.
		// A plan resolution's canonical name is the plan's model ID, so a served
		// plan pick is looked up by the catalog name it was picked by.
		const catalogModel =
			modelPinned &&
			(metadata.maxOutputTokens == null || metadata.contextWindow == null)
				? await getModelByCanonicalName(
						planPick ?? metadata.canonicalName,
					)
				: null;
		const pinnedMetadata = modelPinned
			? {
					isReasoningModel: isReasoningModelName(
						metadata.canonicalName,
					),
					maxOutputTokens:
						metadata.maxOutputTokens ??
						catalogModel?.maxOutputTokens ??
						null,
					contextWindow:
						metadata.contextWindow ??
						catalogModel?.contextWindow ??
						null,
				}
			: {};

		// Track usage (fire-and-forget)
		trackUsage();

		if (metadata.provider === "OPENAI_CHATGPT_PLAN") {
			return exchangeChatGptPlan({
				...pinnedMetadata,
				...(modelPinned && { modelPinned: true }),
				userId,
				source: metadata.planSource,
				model: metadata.modelString,
				tokenValiditySeconds: getRemainingValidity(claims),
				billingMode: metadata.billingMode,
				jinaApiKey: await lookupJinaApiKey(userId, organizationId),
			});
		}

		// Get the raw API key for external services
		// We need to get this separately since getAIModelWithMetadata uses it internally
		// The key behind the model just resolved: the member's own while
		// their ChatGPT plans are spent and they opted it in (Fizzy #3085).
		const { getRAGProviderConfigForModel } = await import("@repo/ai");
		const providerConfig = await getRAGProviderConfigForModel(
			{ userId, organizationId },
			metadata,
		);

		if (
			source === "copilotkit-document" &&
			claims.mo &&
			(providerConfig.provider !== metadata.provider ||
				((metadata.provider === "CUSTOM" ||
					metadata.provider === "AZURE_AI_FOUNDRY") &&
					providerConfig.deploymentName?.trim()))
		) {
			return unavailableModel();
		}

		// providerConfig.apiKey is already decrypted by getRAGProviderConfig()
		const decryptedApiKey = providerConfig.apiKey;
		if (
			providerConfig.anthropicBearerSource &&
			request.headers.get("X-AI-Credential-Kind") !== "bearer"
		) {
			return NextResponse.json(
				{
					error: "This agent must support Anthropic Bearer credentials.",
					code: "ANTHROPIC_BEARER_REQUIRED",
				},
				{ status: 409 },
			);
		}

		const model = metadata.modelString;
		const providerToUse = metadata.provider;

		// Calculate remaining token validity
		const jinaApiKey = await lookupJinaApiKey(userId, organizationId);
		const bearer = await providerConfig
			.anthropicBearerSource?.()
			.catch(() => null);
		if (
			providerConfig.anthropicBearerSource &&
			(!bearer || bearer.expiresAt <= Date.now())
		) {
			return NextResponse.json(
				{
					error: "Anthropic identity token exchange failed.",
					code: "ANTHROPIC_FEDERATION_UNAVAILABLE",
				},
				{ status: 503 },
			);
		}
		const expiresIn = bearer
			? Math.max(0, Math.floor((bearer.expiresAt - Date.now()) / 1000))
			: getRemainingValidity(claims);

		// Return the exchange result with full provider configuration
		// Use the resolved provider which may differ from the user's default
		// (e.g., if user has Cerebras but the model requires OpenAI)
		const response: ExchangeResponse = {
			...pinnedMetadata,
			...(modelPinned && { modelPinned: true }),
			apiKey: decryptedApiKey,
			...(bearer && {
				credentialKind: bearer.kind,
				accessToken: bearer.token,
				credentialExpiresAt: bearer.expiresAt,
			}),
			provider: providerToUse || "unknown",
			canonicalModelName: metadata.canonicalName,
			model: model, // Full model string compatible with the provider
			expiresIn,
			billingMode: metadata.billingMode,
			billingCustomerId: metadata.billingCustomerId || undefined,
		};

		// Include base URL based on the resolved provider
		// Use DEFAULT_BASE_URLS from @repo/ai - SINGLE SOURCE OF TRUTH
		// SDK-based providers (OPENAI_DIRECT, ANTHROPIC_DIRECT, GROQ, MISTRAL_AI, COHERE) don't have entries
		if (bearer) {
			response.baseUrl = "https://api.anthropic.com";
		} else if (providerConfig.baseUrl) {
			response.baseUrl = providerConfig.baseUrl;
		} else if (
			providerToUse &&
			DEFAULT_BASE_URLS[providerToUse as keyof typeof DEFAULT_BASE_URLS]
		) {
			response.baseUrl =
				DEFAULT_BASE_URLS[
					providerToUse as keyof typeof DEFAULT_BASE_URLS
				];
		}

		// Include Jina API key if configured
		if (jinaApiKey) {
			response.jinaApiKey = jinaApiKey;
		}

		// Include deployment name for Azure AI Foundry
		if (providerConfig.deploymentName) {
			response.deploymentName = providerConfig.deploymentName;
		}

		console.log("[AI Exchange] Token exchange successful", {
			provider: response.provider,
			model: response.model,
			hasBaseUrl: !!response.baseUrl,
			hasJinaKey: !!jinaApiKey,
			hasDeploymentName: !!response.deploymentName,
			expiresIn,
		});

		return NextResponse.json(response, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch {
		console.error("[AI Exchange] Could not exchange AI token");
		return NextResponse.json(
			{
				error: "Could not exchange AI token.",
			},
			{ status: 500 },
		);
	}
}

/** Jina AI API key for web search/scraping, when the user configured one. */
async function lookupJinaApiKey(
	userId: string,
	organizationId: string | undefined,
): Promise<string | undefined> {
	try {
		const jinaConfig = await getSearchProviderConfig({
			userId,
			organizationId,
			providerName: "jina",
		});
		if (jinaConfig?.encryptedApiKey) {
			console.log("[AI Exchange] Jina API key found for user");
			return decryptApiKey(jinaConfig.encryptedApiKey);
		}
	} catch {
		// Non-critical - Jina key is optional
		console.warn("[AI Exchange] Failed to get Jina API key");
	}
	return undefined;
}

// Handed-over plan tokens stop being served this long before they expire, so
// an agent never starts a call with one about to lapse.
const PLAN_TOKEN_EXPIRY_MARGIN_SECONDS = 60;

/**
 * A ChatGPT plan — the member's own or an organization's shared account: the
 * server-refreshed access token stands in for the provider key. It is never paired with the organization's key or base
 * URL, and the agent's cache of it ends before the token does.
 */
async function exchangeChatGptPlan(params: {
	isReasoningModel?: boolean;
	maxOutputTokens?: number | null;
	contextWindow?: number | null;
	modelPinned?: true;
	userId: string;
	source: AIModelMetadata["planSource"];
	model: string;
	tokenValiditySeconds: number;
	billingMode: string;
	jinaApiKey: string | undefined;
}): Promise<NextResponse<ExchangeResponse | ErrorResponse>> {
	const plan = await getChatGptPlanAgentConfig({
		userId: params.userId,
		model: params.model,
		source: params.source,
	});
	if (!plan.ok) {
		return NextResponse.json(
			{
				error: plan.error,
				code: plan.code,
				resetAt: plan.resetAt ?? null,
			},
			{ status: plan.status },
		);
	}
	const tokenSeconds = Math.floor(
		(plan.expiresAt.getTime() - Date.now()) / 1000 -
			PLAN_TOKEN_EXPIRY_MARGIN_SECONDS,
	);
	console.log("[AI Exchange] Token exchange successful", {
		provider: plan.config.provider,
		model: plan.config.model,
	});
	return NextResponse.json(
		{
			...(params.modelPinned && {
				modelPinned: true,
				isReasoningModel: params.isReasoningModel,
				maxOutputTokens: params.maxOutputTokens,
				contextWindow: params.contextWindow,
			}),
			apiKey: plan.config.apiKey,
			provider: plan.config.provider,
			model: plan.config.model,
			expiresIn: Math.max(
				0,
				Math.min(params.tokenValiditySeconds, tokenSeconds),
			),
			billingMode: params.billingMode,
			planSource: plan.planSource,
			...(params.jinaApiKey && { jinaApiKey: params.jinaApiKey }),
		},
		{ headers: { "Cache-Control": "no-store" } },
	);
}

/**
 * OPTIONS - Handle CORS preflight requests
 */
export async function OPTIONS(): Promise<NextResponse> {
	return new NextResponse(null, {
		status: 204,
		headers: {
			"Access-Control-Allow-Methods": "POST, OPTIONS",
			"Access-Control-Allow-Headers": `Content-Type, ${AI_TOKEN_HEADER}, X-AI-Credential-Kind`,
			"Access-Control-Max-Age": "86400",
		},
	});
}

function unavailableModel(local = false) {
	return NextResponse.json(
		{
			code: "AI_MODEL_UNAVAILABLE",
			error: local
				? "The selected local model is unavailable."
				: "The selected model is no longer available.",
		},
		{ status: 412 },
	);
}
