import { ollamaOverride, resolveOllamaPick } from "./ollama-servers";
/**
 * Dynamic Model Selection from Database
 * This module provides model selection that reads from the database,
 * supporting user/org preferences, enforced policies, and system defaults.
 * The resolution priority is:
 * 1. Organization enforced preference (if enforceForMembers = true)
 * 2. User preference for specific agent
 * 3. Organization preference for specific agent
 * 4. User preference for task type
 * 5. Organization preference for task type
 * 6. System default for task type
 * 7. Hardcoded fallback (if database is empty)
 */

import { AnthropicFederationUnavailableError } from "@repo/database/prisma/queries/anthropic-federation";
import { logger } from "@repo/logs";
import {
	type AnswerModelSnapshot,
	AnswerModelUnavailableError,
	type AnswerRouteChange,
	answerRouteFingerprint,
	answerRouteHash,
	isUnusableAnswerModel,
} from "./answer-model-snapshot";
import {
	ANTHROPIC_ORIGIN,
	type AnthropicBearerSource,
	getAnthropicBearerSource,
} from "./anthropic-federation";
import {
	embeddingModelFitsVectorStore,
	UnsupportedEmbeddingModelError,
} from "./embedding-dimensions";
import {
	GATEWAY_FLEX_JOB_TYPES,
	gatewayFlexDisabled,
} from "./gateway-service-tier";
import { buildProviderModelString } from "./provider-model-string";

export { buildProviderModelString } from "./provider-model-string";

import {
	GATEWAY_PROVIDERS as DB_GATEWAY_PROVIDERS,
	getActiveModels,
	getAiProviderApiKey,
	getAiProviderApiKeyByProvider,
	getAvailableCanonicalNameForProviderModelId,
	getEmbeddingProviderConfig,
	getModelByCanonicalName,
	getModelForTask,
	getOrganizationSystemAiProviderApiKey,
	getOrgDecisionProvider,
	getPlanSpentPersonalProviderConfig,
	getProviderModelMappingForCanonical,
	getSystemAiProviderApiKey,
	getTaskDefaultModel,
	TEXT_TASK_TYPES,
} from "@repo/database";
import { assertWithinAiUsageLimits } from "@repo/payments";
import { waitUntil } from "@vercel/functions";
import type { AiCallPurpose } from "./call-purpose";
import type { AiFeatureKey } from "./feature-keys";
import type { AiJobKey } from "./job-keys";

// Use inline type imports to avoid export conflicts with models.ts
// The database uses different naming conventions (GROQ vs groq, etc.)
type DbAIProvider = import("@repo/database").AIProvider;
type DbAiTaskType = import("@repo/database").AiTaskType;

/** Task complexity levels for dynamic selection */
export type DynamicTaskComplexity = "simple" | "medium" | "complex";

/** Context for model resolution */
export interface ModelResolutionContext {
	userId: string;
	organizationId?: string;
	agentId?: string;
	/**
	 * Resolve from the organization's own configuration only, never the
	 * acting user's personal provider: its embedding provider, else its
	 * default provider, else the deployment's gateway. For an index the whole
	 * organization shares (company context, Fizzy #2719), whose vectors must
	 * come from the same model whoever writes or searches them. EMBEDDING
	 * only, and requires `organizationId`. Absent keeps today's resolution.
	 */
	organizationOnly?: boolean;
}

/** Options for model selection */
export interface DynamicModelSelectionOptions {
	taskType: DbAiTaskType;
	complexity?: DynamicTaskComplexity;
	requiresToolCalling?: boolean;
	preferredProvider?: DbAIProvider;
	maxTokensNeeded?: number;
	providerConfig?: import("@repo/database").AiProviderConfig;
	/** Resolve the post-reset default without mutating saved preferences. */
	ignorePreferences?: boolean;
}

/** Result of dynamic model selection */
export interface DynamicModelSelectionResult {
	modelId: string;
	canonicalName: string;
	displayName: string;
	provider: DbAIProvider;
	providerModelId: string;
	selectionSource: string;
	maxTokens?: number;
	/** Max output (completion) tokens from the catalog model, when known */
	maxOutputTokens?: number;
}

// Import the database TaskComplexity type
type DbTaskComplexity = import("@repo/database").TaskComplexity;

/** Map complexity string to database enum */
function mapComplexityToDb(
	complexity: DynamicTaskComplexity,
): DbTaskComplexity {
	switch (complexity) {
		case "simple":
			return "SIMPLE";
		case "medium":
			return "MEDIUM";
		case "complex":
			return "COMPLEX";
		default:
			return "MEDIUM";
	}
}

/** Map lowercase task type to database enum */
function mapTaskTypeToDb(taskType: string): DbAiTaskType {
	return taskType.toUpperCase() as DbAiTaskType;
}

/**
 * DECISION is an evaluation-model modality, not a language-model task. Keep
 * this at every language-resolution entry point so a future caller cannot hand
 * a decision model to `getModel()` and receive a malformed language model.
 */
function assertLanguageModelTask(taskType: string): void {
	if (taskType.toUpperCase() === "DECISION") {
		throw new Error(
			"DECISION tasks require a typed evaluation model. Use getAIDecisionModel instead of getAIModel.",
		);
	}
}

/**
 * Gateway providers that can route to other underlying providers.
 * Using centralized definition from @repo/database.
 */
const GATEWAY_PROVIDERS = new Set<DbAIProvider>(DB_GATEWAY_PROVIDERS);

/**
 * Map of underlying providers that each gateway can route to.
 * The key is the gateway provider, value is an array of supported direct providers.
 */
const GATEWAY_SUPPORTED_PROVIDERS: Partial<
	Record<DbAIProvider, DbAIProvider[]>
> = {
	VERCEL_GATEWAY: [
		"GROQ",
		"OPENAI_DIRECT",
		"ANTHROPIC_DIRECT",
		"MISTRAL_AI",
		"COHERE",
		"DEEPSEEK",
	],
	OPENROUTER: [
		"OPENAI_DIRECT",
		"ANTHROPIC_DIRECT",
		"GROQ",
		"MISTRAL_AI",
		"DEEPSEEK",
		"TOGETHER_AI",
	],
	CLOUDFLARE_AI: ["OPENAI_DIRECT", "ANTHROPIC_DIRECT"],
	// Direct providers don't route to others - empty arrays
};

/**
 * Map of provider names to their gateway prefix.
 * When using a gateway, models from these providers are accessed via prefix.
 */
const PROVIDER_TO_GATEWAY_PREFIX: Partial<Record<DbAIProvider, string>> = {
	GROQ: "groq",
	OPENAI_DIRECT: "openai",
	ANTHROPIC_DIRECT: "anthropic",
	MISTRAL_AI: "mistral",
	DEEPSEEK: "deepseek",
	TOGETHER_AI: "together",
	COHERE: "cohere",
	PERPLEXITY: "perplexity",
	XAI: "xai",
	FIREWORKS: "fireworks",
	// Gateways and cloud providers don't need prefixes
};

/**
 * Checks if a gateway can route to a specific provider.
 */
function canGatewayRouteToProvider(
	gateway: DbAIProvider,
	provider: DbAIProvider,
): boolean {
	if (!GATEWAY_PROVIDERS.has(gateway)) {
		return false;
	}
	const supported = GATEWAY_SUPPORTED_PROVIDERS[gateway];
	if (!supported) {
		return false;
	}
	return supported.includes(provider);
}

/**
 * Transforms a provider model ID for use through a gateway.
 * Example: GROQ model "llama-3.3-70b-versatile" becomes "groq/llama-3.3-70b-versatile" for VERCEL_GATEWAY.
 */
export function transformModelIdForGateway(
	providerModelId: string,
	sourceProvider: DbAIProvider,
	_gateway: DbAIProvider,
): string {
	const prefix = PROVIDER_TO_GATEWAY_PREFIX[sourceProvider];
	if (!prefix) {
		return providerModelId;
	}

	// If model already has the prefix, return as-is
	if (providerModelId.startsWith(`${prefix}/`)) {
		return providerModelId;
	}

	return `${prefix}/${providerModelId}`;
}

// NOTE: Hardcoded fallback functions have been REMOVED.
// All model configuration MUST come from the database.
// If models are not configured, the system throws a clear error.
// To seed the database: pnpm --filter @repo/database seed:ai-models

/**
 * Dynamically select a model based on context and preferences.
 * SIMPLIFIED: Uses the new getModelForTask which queries:
 * 1. User override for this task type + provider
 * 2. Org override for this task type + provider (if in org context)
 * 3. System default for this task type + provider
 */
export async function selectModelDynamic(
	options: DynamicModelSelectionOptions,
	context: ModelResolutionContext,
): Promise<DynamicModelSelectionResult> {
	const {
		taskType,
		complexity = "medium",
		requiresToolCalling = false,
		preferredProvider,
	} = options;
	assertLanguageModelTask(taskType);

	// Determine effective task type
	const effectiveTaskType = requiresToolCalling
		? ("TOOL_CALLING" as DbAiTaskType)
		: mapTaskTypeToDb(taskType as string);

	// Must have a preferred provider to select a model
	if (!preferredProvider) {
		throw new Error(
			"[ModelSelector] preferredProvider is required. Please configure a default AI provider.",
		);
	}

	const dbComplexity = mapComplexityToDb(complexity);
	let connection =
		options.providerConfig?.provider === preferredProvider
			? options.providerConfig
			: undefined;
	if (
		!connection &&
		TEXT_TASK_TYPES.some((task) => task === effectiveTaskType)
	) {
		const defaultConnection = await getAiProviderApiKey({
			userId: context.userId,
			organizationId: context.organizationId,
			retainUnavailableFederation: true,
		});
		connection =
			defaultConnection?.provider === preferredProvider
				? defaultConnection
				: await getAiProviderApiKeyByProvider({
						userId: context.userId,
						organizationId: context.organizationId,
						provider: preferredProvider,
					});
	}

	// Use simplified getModelForTask which handles user override, org override, and system default
	const result = await getModelForTask(
		context.userId,
		preferredProvider,
		effectiveTaskType,
		context.organizationId ?? null,
		dbComplexity,
		connection,
		options.ignorePreferences ? { ignorePreferences: true } : undefined,
	);

	if (result?.model) {
		return {
			modelId: result.model.id,
			canonicalName: result.model.canonicalName,
			displayName: result.model.displayName,
			provider: preferredProvider,
			providerModelId:
				result.providerModelId ?? result.model.canonicalName,
			selectionSource: result.source,
			maxTokens: result.model.contextWindow ?? undefined,
			maxOutputTokens: result.model.maxOutputTokens ?? undefined,
		};
	}

	// Fallback: try to get any system default for this task type (without provider filter)
	const defaultModel = await getTaskDefaultModel(
		effectiveTaskType,
		dbComplexity,
		undefined,
		connection,
	);

	if (defaultModel) {
		// Find the mapping for the preferred provider
		const providerMapping = defaultModel.providerMappings?.find(
			(m) => m.provider === preferredProvider,
		);

		if (providerMapping) {
			// Preferred provider has a mapping for this model - use it
			return {
				modelId: defaultModel.id,
				canonicalName: defaultModel.canonicalName,
				displayName: defaultModel.displayName,
				provider: preferredProvider,
				providerModelId: providerMapping.providerModelId,
				selectionSource: "system_default",
				maxTokens: defaultModel.contextWindow ?? undefined,
				maxOutputTokens: defaultModel.maxOutputTokens ?? undefined,
			};
		}

		// Preferred provider doesn't have this model - find an available provider
		// This handles cases like Cerebras (no embeddings) falling back to OpenAI
		// IMPORTANT: For embedding tasks, we should NOT fall back to a different provider
		// because that would cause credential mismatch (using Azure key against OpenAI endpoint)
		if (effectiveTaskType === "EMBEDDING") {
			throw new Error(
				`[ModelSelector] Embedding provider "${preferredProvider}" does not have a model mapping for embeddings. ` +
					"Please ensure the AI model catalog is seeded with: pnpm --filter @repo/database seed:ai-models " +
					"or configure a different embedding provider that supports embeddings.",
			);
		}

		if (preferredProvider === "CUSTOM") {
			const openAiMapping = defaultModel.providerMappings?.find(
				(m) => m.provider === "OPENAI_DIRECT",
			);
			return {
				modelId: defaultModel.id,
				canonicalName: defaultModel.canonicalName,
				displayName: defaultModel.displayName,
				provider: "CUSTOM" as DbAIProvider,
				providerModelId:
					openAiMapping?.providerModelId ??
					defaultModel.canonicalName,
				selectionSource: "system_default",
				maxTokens: defaultModel.contextWindow ?? undefined,
				maxOutputTokens: defaultModel.maxOutputTokens ?? undefined,
			};
		}

		const availableMapping = defaultModel.providerMappings?.[0];
		if (availableMapping) {
			console.log(
				`[ModelSelector] Provider "${preferredProvider}" doesn't support ${effectiveTaskType}. ` +
					`Falling back to "${availableMapping.provider}" which has "${availableMapping.providerModelId}".`,
			);
			return {
				modelId: defaultModel.id,
				canonicalName: defaultModel.canonicalName,
				displayName: defaultModel.displayName,
				provider: availableMapping.provider as DbAIProvider,
				providerModelId: availableMapping.providerModelId,
				selectionSource: "system_default",
				maxTokens: defaultModel.contextWindow ?? undefined,
				maxOutputTokens: defaultModel.maxOutputTokens ?? undefined,
			};
		}

		// Model exists but has no available provider mappings
		return {
			modelId: defaultModel.id,
			canonicalName: defaultModel.canonicalName,
			displayName: defaultModel.displayName,
			provider: preferredProvider,
			providerModelId: defaultModel.canonicalName,
			selectionSource: "system_default",
			maxTokens: defaultModel.contextWindow ?? undefined,
			maxOutputTokens: defaultModel.maxOutputTokens ?? undefined,
		};
	}

	// NO HARDCODED FALLBACKS - throw a clear error instead
	// This ensures configuration issues are caught early rather than silently using wrong models
	throw new Error(
		`[ModelSelector] No model configured for provider "${preferredProvider}" and task type "${effectiveTaskType}". ` +
			"Please ensure the AI model catalog is seeded: pnpm --filter @repo/database seed:ai-models",
	);
}

/**
 * Get the model ID for a task type with context
 */
export async function getModelForTaskDynamic(
	taskType: DbAiTaskType | string,
	context: ModelResolutionContext,
	options?: {
		complexity?: DynamicTaskComplexity;
		requiresToolCalling?: boolean;
		preferredProvider?: DbAIProvider;
	},
): Promise<string> {
	const result = await selectModelDynamic(
		{
			taskType: mapTaskTypeToDb(taskType as string),
			complexity: options?.complexity,
			requiresToolCalling: options?.requiresToolCalling,
			preferredProvider: options?.preferredProvider,
		},
		context,
	);
	return result.providerModelId;
}

/**
 * Get all available models from the database catalog
 */
export async function getAvailableModels(options?: {
	family?: string;
	forTask?: DbAiTaskType;
}) {
	const models = await getActiveModels({
		family: options?.family,
	});

	if (options?.forTask) {
		return models.filter((m: { suitableForTasks: DbAiTaskType[] }) =>
			// biome-ignore lint/style/noNonNullAssertion: forTask is defined because of the truthy check above
			m.suitableForTasks.includes(options.forTask!),
		);
	}

	return models;
}

/**
 * Resolve full model configuration for AI calls
 * Returns everything needed to make an AI API call
 */
export async function resolveModelConfiguration(
	taskType: DbAiTaskType,
	context: ModelResolutionContext,
	options?: {
		complexity?: DynamicTaskComplexity;
		requiresToolCalling?: boolean;
		preferredProvider?: DbAIProvider;
	},
): Promise<{
	modelId: string;
	provider: DbAIProvider;
	providerModelId: string;
	selectionSource: string;
	contextWindow: number;
}> {
	const result = await selectModelDynamic(
		{
			taskType,
			complexity: options?.complexity,
			requiresToolCalling: options?.requiresToolCalling,
			preferredProvider: options?.preferredProvider,
		},
		context,
	);

	return {
		modelId: result.modelId,
		provider: result.provider,
		providerModelId: result.providerModelId,
		selectionSource: result.selectionSource,
		contextWindow: result.maxTokens ?? 32768,
	};
}

/**
 * Get the full model string (provider/model) for use with AI SDK
 * This is the main entry point for getting dynamically configured models
 * @example
 * // In an API route or server action:
 * const modelStr = await getConfiguredModelString("CHAT", { userId, organizationId });
 * const model = getModel(modelStr, { apiKey });
 * // With preferred provider (uses that provider's model ID if available):
 * const modelStr = await getConfiguredModelString("TOOL_CALLING", { userId }, { preferredProvider: "OPENAI_DIRECT" });
 */
export async function getConfiguredModelString(
	taskType: DbAiTaskType | string,
	context: ModelResolutionContext,
	options?: {
		complexity?: DynamicTaskComplexity;
		requiresToolCalling?: boolean;
		preferredProvider?: DbAIProvider;
	},
): Promise<string> {
	const dbTaskType = mapTaskTypeToDb(taskType as string);
	const result = await selectModelDynamic(
		{
			taskType: dbTaskType,
			complexity: options?.complexity,
			requiresToolCalling: options?.requiresToolCalling,
			preferredProvider: options?.preferredProvider,
		},
		context,
	);

	// If providerModelId already has a provider prefix (contains "/"), return as-is
	// This handles special cases like "openai/gpt-oss-120b" which already include the prefix
	if (result.providerModelId.includes("/")) {
		return result.providerModelId;
	}

	// Map database provider to AI SDK provider prefix
	const providerPrefix = mapProviderToPrefix(result.provider);

	// Return in format "provider/model" for AI SDK
	return `${providerPrefix}/${result.providerModelId}`;
}

/**
 * Map database AIProvider enum to AI SDK provider prefix.
 * IMPORTANT: This should only be called for direct providers, not gateways.
 * Gateway model IDs should already include the correct prefix (e.g., "openai/gpt-4o").
 * If a gateway provider reaches this function, it indicates a bug in the model selection logic.
 */
function mapProviderToPrefix(provider: DbAIProvider): string {
	switch (provider) {
		case "GROQ":
			return "groq";
		case "OPENAI_DIRECT":
		case "CUSTOM":
			return "openai";
		case "ANTHROPIC_DIRECT":
			return "anthropic";
		case "DEEPSEEK":
			return "deepseek";
		case "MISTRAL_AI":
			return "mistral";
		case "TOGETHER_AI":
			return "together";
		case "COHERE":
			return "cohere";
		case "PERPLEXITY":
			return "perplexity";
		case "XAI":
			return "xai";
		case "FIREWORKS":
			return "fireworks";
		case "CEREBRAS":
			return "cerebras";
		// Gateways should never reach this point - their model IDs should already have prefixes
		// If we get here, it's a bug in the model selection logic
		case "VERCEL_GATEWAY":
		case "CLOUDFLARE_AI":
		case "OPENROUTER":
			console.error(
				`[ModelSelector] BUG: Gateway provider "${provider}" reached mapProviderToPrefix. ` +
					"Gateway model IDs should already include provider prefix. " +
					"This indicates a missing or invalid provider mapping in the database.",
			);
			// Return "openai" as a safer default than "groq" since most gateway models are OpenAI-compatible
			return "openai";
		// Cloud platforms - these typically use their own model naming
		case "AZURE_AI_FOUNDRY":
			return "azure";
		case "AWS_BEDROCK":
			return "bedrock";
		case "GOOGLE_VERTEX_AI":
			return "vertex";
		case "DATABRICKS":
			return "databricks";
		default:
			console.error(
				`[ModelSelector] Unknown provider "${provider}" in mapProviderToPrefix. ` +
					"Please add this provider to the switch statement.",
			);
			return "openai";
	}
}

// ============================================================================
// High-Level Helper Functions
// ============================================================================

/**
 * Result from resolveModelWithProvider - contains everything needed for AI calls
 */
export interface ResolvedModelConfig {
	federatedOrganizationId?: string;
	/** Identity of the selected provider config, before legacy request options are combined. */
	routeHash?: string;
	/** The model string to pass to getModel - already includes provider prefix if needed */
	modelString: string;
	/** The provider type (e.g., "VERCEL_GATEWAY", "OPENAI_DIRECT") */
	provider: DbAIProvider;
	/** The ENCRYPTED API key (if available) — decrypt via `resolveProviderApiKey` */
	apiKey: string | null;
	/**
	 * Service-principal client id (Databricks OAuth M2M). Set instead of
	 * `apiKey` when the tenant configured a service principal; callers must go
	 * through `resolveProviderApiKey` to mint the bearer token.
	 */
	clientId: string | null;
	/** Encrypted service-principal secret (Databricks OAuth M2M). */
	encryptedClientSecret: string | null;
	/** The base URL for providers that require it (e.g., Azure AI Foundry) */
	baseUrl: string | null;
	/** The config ID for updating last used timestamp */
	configId: string | null;
	/** Source of the provider config ("user" or "organization") */
	configSource: "user" | "organization" | null;
	/** How the model was selected */
	selectionSource: string;
	/** The canonical model name (for logging/display) */
	canonicalName: string;
	/** For Azure AI Foundry - the user-defined deployment name */
	deploymentName: string | null;
	/** Max output (completion) tokens from the catalog model, when known */
	maxOutputTokens?: number;
	/** Context-window size (total tokens) from the catalog model, when known */
	contextWindow?: number;
	/** Internal error hint (only set when resolution fails) */
	_error?: string;
}

/**
 * Resolves the model string AND provider configuration in one call.
 * This is the recommended way to get model configuration for AI calls.
 * It ensures the model is compatible with the user's configured provider.
 * @example
 * ```typescript
 * const config = await resolveModelWithProvider("SIMPLE", { userId, organizationId });
 * if (!hasProviderCredentials(config)) {
 * throw new Error("No AI provider configured");
 * }
 * const model = getModel(config.modelString, {
 * // Resolves a decrypted PAT, or mints a Databricks service-principal token
 * apiKey: await resolveProviderApiKey(config),
 * provider: config.provider
 * });
 * ```
 * @param taskType - The task type (SIMPLE, COMPLEX, CHAT, etc.)
 * @param context - User/org context for preference lookup
 * @param options - Additional options (complexity, requiresToolCalling)
 */
export async function resolveModelWithProvider(
	taskType: DbAiTaskType | string,
	context: ModelResolutionContext,
	options?: {
		complexity?: DynamicTaskComplexity;
		requiresToolCalling?: boolean;
		/**
		 * The provider to run on instead of the tenant's default: the
		 * member's own key, while their ChatGPT plans are spent (Fizzy #3085),
		 * or the tenant's config for the provider `getAIModelOnProvider`
		 * names. A model that needs another provider then resolves no
		 * credential at all, never another key of the organization's.
		 */
		providerConfig?: Awaited<ReturnType<typeof getAiProviderApiKey>>;
	},
): Promise<ResolvedModelConfig> {
	const dbTaskType = mapTaskTypeToDb(taskType as string);
	assertLanguageModelTask(dbTaskType);
	const isEmbeddingTask = dbTaskType === "EMBEDDING";
	if (
		context.organizationOnly &&
		(!isEmbeddingTask || !context.organizationId)
	) {
		throw new Error(
			"[ModelSelector] organizationOnly resolution applies to EMBEDDING with an organizationId",
		);
	}

	// Local development only: a local server serves every embedding
	// (local-models.ts). Null outside NODE_ENV=development.
	const localEmbeddings = isEmbeddingTask ? getLocalEmbeddingsConfig() : null;
	if (localEmbeddings) {
		return toLocalResolvedConfig(localEmbeddings);
	}

	// Step 1: Get the appropriate provider configuration
	// For EMBEDDING tasks, use the dedicated embedding provider (if configured)
	// This ensures embeddings always use the same model, preventing vector incompatibility
	let providerConfig:
		| Awaited<ReturnType<typeof getEmbeddingProviderConfig>>
		| undefined;

	if (isEmbeddingTask) {
		// First try to get the dedicated embedding provider
		const embeddingProvider = await getEmbeddingProviderConfig({
			userId: context.userId,
			organizationId: context.organizationId || undefined,
		});

		if (embeddingProvider.provider) {
			providerConfig = embeddingProvider;
		} else if (context.organizationOnly && context.organizationId) {
			// The same fallback minus the personal rung, so every member
			// resolves the one model the organization's index is written in.
			providerConfig = await getOrganizationSystemAiProviderApiKey({
				organizationId: context.organizationId,
			});
		} else {
			// Fall back to default provider if no embedding provider is configured.
			// SYSTEM entry point on purpose: embedding is indexing work —
			// document and context ingestion, tool ingestion, orchestrator
			// memory — which R13 leaves on its current resolution, including the
			// deployment's own gateway key. Generation below does not.
			providerConfig = await getSystemAiProviderApiKey({
				userId: context.userId,
				organizationId: context.organizationId || undefined,
			});
		}
	} else {
		// For all other tasks, use the default provider. TENANT entry point:
		// this is the user-facing generation path, and it must resolve on a
		// provider the tenant configured or not at all — the platform gateway
		// key is structurally out of reach here (Fizzy #1875).
		providerConfig =
			options?.providerConfig ??
			(await getAiProviderApiKey({
				userId: context.userId,
				organizationId: context.organizationId || undefined,
				retainUnavailableFederation: true,
			}));
	}

	// Step 2: Determine the preferred provider
	// Only use configured provider - no automatic fallback to gateway
	// If no provider is configured, return early with null apiKey so caller can handle appropriately
	if (!providerConfig.provider) {
		const errorMessage = isEmbeddingTask
			? "No embedding provider configured. Please set an embedding provider in Settings → AI Providers."
			: "No AI provider configured.";
		return {
			modelString: "",
			provider: "VERCEL_GATEWAY" as DbAIProvider, // Placeholder, won't be used since apiKey is null
			apiKey: null,
			clientId: null,
			encryptedClientSecret: null,
			baseUrl: null,
			configId: null,
			configSource: null,
			selectionSource: "none",
			canonicalName: "",
			deploymentName: null,
			_error: errorMessage, // Internal hint for callers
		};
	}

	if (isEmbeddingTask) {
		assertEmbeddingCredential(
			Boolean(providerConfig.federatedOrganizationId),
		);
	}

	// Track the deployment alongside the credentials and endpoint.
	let finalDeploymentName = providerConfig.deploymentName ?? null;
	let routeHash = answerRouteHash(providerConfig);

	const preferredProvider = providerConfig.provider as DbAIProvider;

	// Step 3: Get the model string with the preferred provider
	const result = await selectModelDynamic(
		{
			taskType: dbTaskType,
			complexity: options?.complexity,
			requiresToolCalling: options?.requiresToolCalling,
			preferredProvider,
			providerConfig,
		},
		context,
	);

	// Step 4: Build the final model string
	// IMPORTANT: Model string format depends on the provider type:
	// - Gateway providers (VERCEL_GATEWAY, OPENROUTER): Need prefixes for routing (e.g., "openai/gpt-4o-mini")
	// - Inference providers (GROQ): Keep prefixes as-is - they use them to identify model families (e.g., "openai/gpt-oss-120b")
	// - Direct model providers (OPENAI_DIRECT, ANTHROPIC_DIRECT, DEEPSEEK): No prefixes (e.g., just "gpt-4o-mini")
	const isGateway = GATEWAY_PROVIDERS.has(result.provider);
	const modelString = buildProviderModelString(
		result.providerModelId,
		result.provider,
	);

	// Step 5: Validate the result
	// If we got a gateway provider but no "/" in model string, something is wrong
	if (isGateway && !modelString.includes("/")) {
		console.error(
			`[ModelSelector] Invalid model string "${modelString}" for gateway provider "${result.provider}". ` +
				`Gateway models must include provider prefix (e.g., "openai/gpt-4o"). ` +
				`This may indicate missing provider mappings in the database for model "${result.canonicalName}".`,
		);
	}

	// Step 6: Handle provider mismatch for specialized task types
	// If the selected model requires a different provider than the user's default,
	// we need to get the API key for that specific provider.
	// This happens when:
	// - User's default is CEREBRAS/GROQ/DEEPSEEK (inference providers)
	// - Task is EMBEDDING/IMAGE/AUDIO which requires OPENAI_DIRECT
	let finalApiKey = providerConfig.apiKey ?? null;
	let finalClientId = providerConfig.clientId ?? null;
	let finalEncryptedClientSecret =
		providerConfig.encryptedClientSecret ?? null;
	let finalConfigId = providerConfig.configId ?? null;
	let finalConfigSource = providerConfig.source ?? null;

	// Check if the selected model's provider differs from user's default provider
	// This can happen when:
	// 1. hardcoded_fallback: Task type (EMBEDDING/IMAGE/AUDIO) requires OpenAI but user has Cerebras default
	// 2. system_default: User selected a model (e.g., gpt-4o-mini) that only works with OpenAI
	// 3. user_preference: User selected a model from a non-default provider
	const providerMismatch = result.provider !== preferredProvider;

	// Credential metadata belongs to the selected provider, including on
	// mismatch paths that fail to find a usable connection.
	let federatedOrganizationId = providerMismatch
		? undefined
		: providerConfig.federatedOrganizationId;

	// CRITICAL: For embedding tasks, provider mismatch is a fatal error
	// We cannot use Azure API key against OpenAI endpoint (or vice versa)
	// This prevents silent credential mismatch bugs
	if (isEmbeddingTask && providerMismatch) {
		console.error(
			"[ModelSelector] CRITICAL: Provider mismatch for EMBEDDING task. " +
				`Configured embedding provider: "${preferredProvider}", but model requires: "${result.provider}". ` +
				"This would cause credential mismatch. Please run: pnpm --filter @repo/database seed:ai-models",
		);
		return {
			modelString: "",
			provider: preferredProvider,
			apiKey: null,
			clientId: null,
			encryptedClientSecret: null,
			baseUrl: null,
			configId: null,
			configSource: null,
			selectionSource: "error",
			canonicalName: "",
			deploymentName: null,
			_error:
				`Embedding provider "${preferredProvider}" does not have model mappings. ` +
				"Please run: pnpm --filter @repo/database seed:ai-models",
		};
	}

	const needsFallbackKey =
		providerMismatch &&
		(result.selectionSource === "hardcoded_fallback" ||
			result.selectionSource === "system_default" ||
			result.selectionSource === "user_preference");

	// Track base URL for providers that need it (e.g., Azure AI Foundry)
	let finalBaseUrl = providerConfig.baseUrl ?? null;

	if (needsFallbackKey && options?.providerConfig) {
		// The member's own key was chosen to run this call: a model it cannot
		// serve resolves nothing, rather than a key of the organization's that
		// its policy said not to bill.
		finalApiKey = null;
		finalClientId = null;
		finalEncryptedClientSecret = null;
		finalConfigId = null;
		finalConfigSource = null;
		finalBaseUrl = null;
		finalDeploymentName = null;
	} else if (needsFallbackKey) {
		// Model selection requires a different provider than user's default
		// Try to get the API key for the actual provider needed
		console.log(
			`[ModelSelector] Model for ${dbTaskType} requires provider "${result.provider}" ` +
				`but user's default is "${preferredProvider}". Checking for ${result.provider} API key...`,
		);

		try {
			const fallbackProviderConfig = await getAiProviderApiKeyByProvider({
				userId: context.userId,
				organizationId: context.organizationId || undefined,
				provider: result.provider,
			});

			// Refuse a platform-served key here. This block is generation-only —
			// an embedding task with a provider mismatch has already returned
			// above — so the tenant rule applies to everything that reaches it.
			//
			// It is the one rung by which generation could still reach the
			// deployment's gateway key. `getAiProviderApiKeyByProvider` is
			// deliberately unsplit: it refuses in organization context, but its
			// personal branch ends in `getPlatformGatewayProviderConfig()`, and
			// the call above passes `context.organizationId || undefined`. After
			// the org-only elimination a falsy organization id does not mean the
			// caller is working personally — it means something failed to
			// resolve one, which is exactly when this must not quietly succeed.
			//
			// `source` is the discriminator: the gateway returns a real working
			// key while leaving `source` unset, so credentials with a null
			// `source` are the platform-served shape and nothing else.
			const fallbackIsPlatformServed =
				fallbackProviderConfig.source === null;

			// A Databricks service-principal config has no apiKey, so check for
			// EITHER credential shape — an apiKey-only check would report the
			// fallback provider as unconfigured and null out a valid config.
			if (
				hasProviderCredentials(fallbackProviderConfig) &&
				!fallbackIsPlatformServed
			) {
				routeHash = answerRouteHash(fallbackProviderConfig);
				federatedOrganizationId =
					fallbackProviderConfig.federatedOrganizationId;
				finalApiKey = fallbackProviderConfig.apiKey;
				finalClientId = fallbackProviderConfig.clientId ?? null;
				finalEncryptedClientSecret =
					fallbackProviderConfig.encryptedClientSecret ?? null;
				finalConfigId = fallbackProviderConfig.configId ?? null;
				finalConfigSource = fallbackProviderConfig.source ?? null;
				finalBaseUrl = fallbackProviderConfig.baseUrl ?? null;
				finalDeploymentName =
					fallbackProviderConfig.deploymentName ?? null;
				console.log(
					`[ModelSelector] Found ${result.provider} credentials for ${dbTaskType} task`,
				);
			} else {
				console.warn(
					`[ModelSelector] No ${result.provider} credentials configured. ` +
						`${dbTaskType} tasks require ${result.provider}. ` +
						`Please configure ${result.provider} in AI Providers settings.`,
				);
				// Return null credentials so caller knows to show an error
				finalApiKey = null;
				finalClientId = null;
				finalEncryptedClientSecret = null;
				finalConfigId = null;
				finalConfigSource = null;
				finalBaseUrl = null;
				finalDeploymentName = null;
			}
		} catch (error) {
			if (error instanceof AnthropicFederationUnavailableError) {
				throw error;
			}
			console.warn(
				`[ModelSelector] Failed to get ${result.provider} credentials:`,
				error,
			);
			finalApiKey = null;
			finalClientId = null;
			finalEncryptedClientSecret = null;
			finalConfigId = null;
			finalConfigSource = null;
			finalBaseUrl = null;
			finalDeploymentName = null;
		}
	}

	if (
		federatedOrganizationId &&
		!hasProviderCredentials({ federatedOrganizationId })
	) {
		throw new AnthropicFederationUnavailableError();
	}

	return {
		modelString,
		provider: result.provider,
		...(federatedOrganizationId && { federatedOrganizationId }),
		apiKey: finalApiKey,
		clientId: finalClientId,
		encryptedClientSecret: finalEncryptedClientSecret,
		baseUrl: finalBaseUrl,
		configId: finalConfigId,
		configSource: finalConfigSource,
		selectionSource: result.selectionSource,
		canonicalName: result.canonicalName,
		deploymentName: finalDeploymentName,
		routeHash,
		maxOutputTokens: result.maxOutputTokens,
		// `DynamicModelSelectionResult.maxTokens` carries the catalog model's
		// contextWindow (see selectModelDynamic); surface it under the
		// unambiguous `contextWindow` name for output-budget clamping.
		contextWindow: result.maxTokens,
	};
}

/**
 * Validates that a model is available for a given provider.
 * Use this to check if a user's model preference is compatible with their provider
 * before attempting to use it.
 * @param canonicalName - The canonical model name (e.g., "gpt-4o-mini")
 * @param provider - The provider to check (e.g., "GROQ", "VERCEL_GATEWAY")
 * @returns true if the model has a mapping for this provider (or can be routed through it)
 */
export async function isModelAvailableForProvider(
	canonicalName: string,
	provider: DbAIProvider,
): Promise<boolean> {
	try {
		const models = await getActiveModels();
		const model = models.find(
			(m: { canonicalName: string }) => m.canonicalName === canonicalName,
		);

		if (!model) {
			return false;
		}

		// Check for direct provider mapping
		const hasDirectMapping = model.providerMappings?.some(
			(m: { provider: DbAIProvider }) => m.provider === provider,
		);
		if (hasDirectMapping) {
			return true;
		}

		// Check if provider is a gateway that can route to any of the model's providers
		if (GATEWAY_PROVIDERS.has(provider)) {
			return (
				model.providerMappings?.some((m: { provider: DbAIProvider }) =>
					canGatewayRouteToProvider(
						provider,
						m.provider as DbAIProvider,
					),
				) ?? false
			);
		}

		return false;
	} catch {
		return false;
	}
}

/**
 * Gets the list of providers that support a given model.
 * Useful for UI to show which providers a user can select for a model.
 * @param canonicalName - The canonical model name
 * @returns Array of providers that support this model
 */
export async function getProvidersForModel(
	canonicalName: string,
): Promise<DbAIProvider[]> {
	try {
		const models = await getActiveModels();
		const model = models.find(
			(m: { canonicalName: string }) => m.canonicalName === canonicalName,
		);

		if (!model || !model.providerMappings) {
			return [];
		}

		const providers: DbAIProvider[] = model.providerMappings.map(
			(m: { provider: DbAIProvider }) => m.provider,
		);

		// Also add gateways that can route to these providers
		for (const gateway of GATEWAY_PROVIDERS) {
			if (!providers.includes(gateway)) {
				const canRoute = providers.some((p) =>
					canGatewayRouteToProvider(gateway, p),
				);
				if (canRoute) {
					providers.push(gateway);
				}
			}
		}

		return providers;
	} catch {
		return [];
	}
}

// ============================================================================
// CENTRALIZED AI MODEL ACCESS - Single Entry Point
// ============================================================================

import {
	chatGptPlanModelOverride,
	SubscriptionPlanExhaustedError,
} from "@repo/agent-types/chatgpt-plan-fetch";
import {
	touchChatGptPlanCredential,
	touchChatGptPlanOrgAccount,
	updateProviderLastUsed,
} from "@repo/database";
import { getTenantAiGatewayBillingState } from "@repo/payments";
import {
	type LanguageModel,
	type LanguageModelMiddleware,
	wrapLanguageModel,
} from "ai";
// Import from model-factory to avoid circular dependency with index.ts
import {
	getEmbeddingModel,
	getEvaluationModel,
	getModel,
} from "../model-factory";
import { isAiInteractiveRequestFor } from "./chatgpt-plan/interactive-context";
import { resolveChatGptPlanModel } from "./chatgpt-plan/models";
import { ChatGptPlanAuthError } from "./chatgpt-plan/oauth";
import {
	bulkRunsNeedSharedPlanMessage,
	type ChatGptPlanPersonalKeyPick,
	chatGptPlanSourceForCall,
	sharedPlansSkipMembersMessage,
} from "./chatgpt-plan/pool";
import { createChatGptPlanModel } from "./chatgpt-plan/provider";
import {
	CHATGPT_PLAN_API_BILLING,
	createChatGptPlanRotationMiddleware,
} from "./chatgpt-plan/rotation";
import { type PlanSourceRef, planSourceKey } from "./chatgpt-plan/sources";
import { isReasoningModelName } from "./databricks-compat";
import {
	hasProviderCredentials,
	hasServicePrincipalCredentials,
	resolveProviderApiKey,
} from "./databricks-oauth";
import {
	getDecisionModelFallbacks,
	withDecisionUsageLimits,
} from "./decision-model-fallback";
import { wrapDecisionModelWithTelemetry } from "./decision-telemetry";
import {
	wrapDecisionModelWithDispatchGuard,
	wrapEmbeddingModelWithDispatchGuard,
	wrapModelWithDispatchGuard,
} from "./dispatch-guard-middleware";
import { aiApiFallbackApproved, currentAiJobType } from "./job-context";
import {
	getLocalDecisionModel,
	getLocalEmbeddingModel,
	getLocalEmbeddingsConfig,
	getLocalModelConfig,
	LOCAL_MODEL_SELECTION_SOURCE,
	type LocalModelConfig,
	toLocalEmbeddingsRAGProviderConfig,
	toLocalResolvedConfig,
} from "./local-models";
import { createTextToolCallRecoveryMiddleware } from "./text-tool-call-middleware";
import {
	wrapDecisionModelWithTurnBudget,
	wrapEmbeddingModelWithTurnBudget,
	wrapModelWithTurnBudget,
} from "./turn-budget-middleware";
import { wrapModelWithUsageLimits } from "./usage-limit-middleware";
import { getAiBillingCategory } from "./usage-logging";
import {
	type AggregateUsageRecord,
	recordAggregateUsage,
	wrapEmbeddingModelWithUsageLogging,
	wrapEvaluationModelWithUsageLogging,
	wrapModelWithUsageLogging,
} from "./usage-logging-middleware";

/**
 * Error thrown when AI provider is not configured
 */
export class AIProviderNotConfiguredError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "AIProviderNotConfiguredError";
	}
}

/**
 * Context for AI operations - user, organization, and optional project info.
 * `projectId` is the optional project scope: when set, the AI usage limits
 * chokepoint also evaluates project-scoped limits for this project (alongside
 * workspace-global limits). Callers operating inside a project (story AI,
 * document AI, project-scoped sidekick, etc.) should pass it through;
 * tenant-wide AI surfaces (generic chat, settings forms) leave it undefined
 * so only workspace-global limits apply.
 */
export interface AIOperationContext {
	userId: string;
	organizationId?: string;
	projectId?: string;
	/** Authorized Workspace/page and persisted workflow run, when known. */
	frameId?: string;
	workflowExecutionId?: string;
	/** Registered agent identity supplied by its server-side executor. */
	agentId?: string;
	/**
	 * Embedding only: resolve from the organization's configuration, never
	 * the user's personal provider (`ModelResolutionContext.organizationOnly`).
	 */
	organizationOnly?: boolean;
	/**
	 * Which user-facing AI feature this call belongs to (Fizzy #2230). Recorded
	 * on the AiUsageLog row by the usage interceptor. Optional — untagged
	 * callers write null; use a key from AI_FEATURE_KEYS.
	 */
	featureKey?: AiFeatureKey;
	/**
	 * The resolved PromptVersion id this call runs with, when the caller went
	 * through prompt resolution. Lets adoption dashboards segment outcomes by
	 * prompt version. Optional.
	 */
	promptVersionId?: string;
	/**
	 * Scheduled/background pipeline issuing this call (Fizzy #1894). Recorded
	 * on the AiUsageLog row by the usage interceptor; undefined = user-initiated.
	 * Use a key from AI_JOB_TYPES.
	 */
	jobType?: AiJobKey;
	/** Usage-only attribution; excluded from routing and budget decisions. */
	callPurpose?: AiCallPurpose;
	/**
	 * This one bulk run may use the organization's provider once every shared
	 * ChatGPT plan is spent ("Run now on API billing"). Unset follows the run
	 * the work belongs to (`runWithAiApiFallbackApproved`).
	 */
	apiFallbackApproved?: boolean;
	/**
	 * Groups the rows of one conversation or meeting (an AgentConversation id,
	 * a Parlume session id, or a chats-table chat id). Recorded verbatim on `AiUsageLog.conversationId`.
	 */
	conversationId?: string;
	/**
	 * The call is the member's own interactive work, so it may run on their
	 * ChatGPT plan (Fizzy #2939). Left unset, a call inside that member's own
	 * oRPC browser request counts as interactive (`runWithAiInteractiveContext`)
	 * and any other call does not. Entry points outside oRPC that a person
	 * drives — a chat turn, the workflows they start — set it explicitly;
	 * `false` keeps a call on the organization's provider even inside a
	 * request. Embeddings never run on the plan.
	 */
	planEligible?: boolean;
	/**
	 * The caller hands the resolved provider's raw key or base URL to a client
	 * of its own instead of using the returned model, so the member's ChatGPT
	 * plan — which has neither — can never serve it.
	 */
	excludeChatGptPlan?: boolean;
	/**
	 * ChatGPT plans that just refused this work as spent, by their opaque key
	 * (`user:<id>` / `org:<id>`), so the call goes to another (Fizzy #2770).
	 * A key naming no plan of this member or organization matches nothing.
	 */
	excludePlanSources?: readonly string[];
}

/**
 * Options for getting an AI model
 */
export interface GetAIModelOptions {
	/** Server-owned answer route; credential lookup and eligibility remain live. */
	answerSnapshot?: AnswerModelSnapshot;
	/** Task type determines which model to use (SIMPLE, COMPLEX, CHAT, TOOL_CALLING, REASONING) */
	taskType: DbAiTaskType | string;
	/** Task complexity (optional, defaults to "medium") */
	complexity?: DynamicTaskComplexity;
	/** Whether the task requires tool calling capability */
	requiresToolCalling?: boolean;
	/**
	 * Override the dynamically selected model with a specific model string.
	 * When provided, uses this model instead of the task-based selection.
	 * The provider and API key are still resolved from user's configuration.
	 */
	modelOverride?: string;
	/** Ordinary callers always retain automatic per-provider-call logging. */
	usageLogging?: "per-call";
}

/** Aggregate logging is available only with the metadata result's writer. */
export type AggregateAIModelOptions = Omit<
	GetAIModelOptions,
	"usageLogging"
> & { usageLogging: "aggregate" };

type GetAIModelWithMetadataOptions =
	| GetAIModelOptions
	| AggregateAIModelOptions;

/**
 * Metadata about the resolved AI model configuration.
 * Useful for logging, tracking usage, and debugging.
 */
export interface AIModelMetadata {
	answerSnapshot?: AnswerModelSnapshot;
	answerRouteChanges?: AnswerRouteChange[];
	/** The model string used (e.g., "llama-3.3-70b", "openai/gpt-4o") */
	modelString: string;
	/** The provider type (e.g., "GROQ", "VERCEL_GATEWAY", "AZURE_AI_FOUNDRY") */
	provider: DbAIProvider;
	/** Config ID for updating last used timestamp */
	configId: string | null;
	/** Source of the config ("user" or "organization") */
	configSource: "user" | "organization" | null;
	/** How the model was selected (e.g., "user_preference", "system_default", "override") */
	selectionSource: string;
	/** The canonical model name for display */
	canonicalName: string;
	/**
	 * Catalog output-token cap of the resolved model, including known overrides.
	 * Unset when the actual model has no known catalog limit.
	 */
	maxOutputTokens?: number;
	/**
	 * The catalog context-window size (total tokens) of the config-resolved
	 * model. Used to clamp requested output budgets so a large input plus a
	 * large output budget can't over-ask the model's context. Intentionally
	 * left undefined when a `modelOverride` is used because the override
	 * model's context window may differ from the configured model's.
	 */
	contextWindow?: number;
	/**
	 * How this request is treated for platform billing.
	 *
	 * Only the last two can be produced now (Fizzy #1875) — see the reasoning
	 * on `getAiBillingCategory` in `./usage-logging.ts` for why the union stays
	 * four-wide rather than narrowing to them.
	 */
	billingMode:
		| "included_credit"
		| "metered_stripe"
		| "platform_unbilled"
		| "external_provider";
	billingCustomerId: string | null;
	/**
	 * The ChatGPT plan chosen to serve the call, when one did (Fizzy #2770):
	 * the member's own or an organization's shared account. Server-side only;
	 * the agent exchange hands out that plan's token and its opaque key.
	 */
	planSource?: PlanSourceRef;
	/**
	 * The catalog model a chat's plan pick named, set only when the plan
	 * serves that pick (Fizzy #3122). `canonicalName` is then the plan's own
	 * model ID, which a model added from the plan's list does not share.
	 */
	planPick?: string;
	/**
	 * Set when the call runs on the member's own personal key because every
	 * ChatGPT plan serving it is spent (Fizzy #3085): that key's provider and
	 * when the plans reset. Never the key itself.
	 */
	planSpentPersonalKey?: { provider: string; resetAt: Date | null };
	/**
	 * Set once a call that started on a ChatGPT plan moved to the
	 * organization's provider because every plan ran out mid-turn and its
	 * "Use API billing" policy takes the work (Fizzy #3048).
	 */
	planSpentApiBilling?: { resetAt: Date | null };
}

/**
 * Result from getAIModelWithMetadata - includes both model and metadata
 */
export interface AIModelResult {
	/** Ready-to-use LanguageModel instance */
	model: LanguageModel;
	/** Metadata about the configuration (for logging, tracking, etc.) */
	metadata: AIModelMetadata;
	/**
	 * Update the provider's last used timestamp.
	 * Call this after successful AI operations to track usage.
	 * This is fire-and-forget - errors are silently ignored.
	 */
	trackUsage: () => void;
}

/** Metadata result for the narrow callers that own aggregate stream logging. */
export interface AggregateAIModelResult extends AIModelResult {
	recordAggregateUsage: (record: AggregateUsageRecord) => void;
}

/**
 * Result from getAIEmbeddingModelWithMetadata
 */
export interface AIEmbeddingModelResult {
	/** Ready-to-use EmbeddingModel instance */
	model: ReturnType<typeof getEmbeddingModel>;
	/** Metadata about the configuration */
	metadata: AIModelMetadata;
	/** Update the provider's last used timestamp */
	trackUsage: () => void;
}

/** Result from resolving the typed decision-evaluation model. */
export interface AIDecisionModelResult {
	/** Ready-to-use AI SDK decision model, never a text LanguageModel. */
	model: ReturnType<typeof getEvaluationModel>;
	/** Metadata about the configured tenant provider and selected model. */
	metadata: AIModelMetadata;
	/** Update the provider's last-used timestamp after a successful evaluation. */
	trackUsage: () => void;
}

/**
 * A decision call a ChatGPT plan can serve right now. Every caller of
 * {@link getAIDecisionModelWithMetadata} decides with its language model when
 * no decision model resolves, and that language model runs on the plan.
 */
class DecisionModelDeferredToChatGptPlanError extends AIProviderNotConfiguredError {
	constructor() {
		super(
			"A ChatGPT plan serves this call; deciding with the language model instead of the organization's decision provider.",
		);
		this.name = "DecisionModelDeferredToChatGptPlanError";
	}
}

/**
 * Whether a ChatGPT plan serves this call's language model, by the same
 * rules as that model (Fizzy #3033). When every plan is spent the call
 * follows the policy for its kind of work: under "Use API billing" (audited)
 * the configured decision provider runs, otherwise the plan's refusal is
 * thrown, without moving to API billing. A plan that needs reconnecting,
 * or a fault, reads as no: the configured decision provider runs.
 *
 * @throws SubscriptionPlanExhaustedError when every plan is spent and the
 *   policy stops the work.
 */
async function chatGptPlanCanServeDecision(
	context: AIOperationContext,
): Promise<boolean> {
	if (context.excludeChatGptPlan === true) {
		return false;
	}
	try {
		return (
			(await chatGptPlanSourceForCall(planRoutingContext(context), {
				exclude: context.excludePlanSources,
			})) !== null
		);
	} catch (error) {
		if (error instanceof SubscriptionPlanExhaustedError) {
			throw error;
		}
		return false;
	}
}

/**
 * Resolve the organization-configured typed decision model.
 *
 * Decision models are AI SDK decision models rather
 * than language models, so this cannot use `getAIModelWithMetadata`. It
 * rejects credential fallback sources, to keep a missing organization
 * decision provider from using a personal or platform key.
 *
 * A ChatGPT plan that can serve the same call comes first (Fizzy #2770): the
 * call is refused with {@link DecisionModelDeferredToChatGptPlanError}, so the
 * caller decides with its language model on the plan instead of billing the
 * decision provider. While plans are spent it runs only where the spend policy for that work allows API billing; otherwise the plan's
 * refusal is thrown. Pass the same `jobType` and `planEligible` the caller's
 * language model gets.
 */
export async function getAIDecisionModelWithMetadata(
	callerContext: AIOperationContext,
): Promise<AIDecisionModelResult> {
	const context = withAmbientJobType(callerContext);
	if (!context.organizationId) {
		throw new AIProviderNotConfiguredError(
			"Decision evaluation requires an organization context and a configured decision provider.",
		);
	}
	// Local development only: a local chat model decides (local-models.ts).
	// Null outside NODE_ENV=development.
	const localDecisions = getLocalModelConfig("DECISION");
	if (localDecisions) {
		return localDecisionModelResult(context, localDecisions);
	}
	if (await chatGptPlanCanServeDecision(context)) {
		throw new DecisionModelDeferredToChatGptPlanError();
	}

	const provider =
		(await getOrgDecisionProvider(context.organizationId)) === "DATABRICKS"
			? "DATABRICKS"
			: "VERCEL_GATEWAY";
	const providerConfig = await getAiProviderApiKeyByProvider({
		userId: context.userId,
		organizationId: context.organizationId,
		provider,
	});
	const baseUrl = providerConfig.baseUrl ?? "";
	if (
		providerConfig.provider !== provider ||
		providerConfig.source !== "organization" ||
		(provider === "DATABRICKS"
			? !hasProviderCredentials(providerConfig) || !baseUrl
			: !providerConfig.apiKey)
	) {
		throw new AIProviderNotConfiguredError(
			`Decision evaluation requires this organization's configured ${provider === "DATABRICKS" ? "Databricks" : "Vercel AI Gateway"} provider.`,
		);
	}
	const selection = await getModelForTask(
		context.userId,
		provider,
		"DECISION",
		context.organizationId,
	);
	const model = selection?.model;
	const providerMapping = model?.providerMappings?.find(
		(mapping) => mapping.provider === provider && mapping.isAvailable,
	);
	if (
		!model ||
		!providerMapping?.providerModelId ||
		!model.capabilities.includes("EVALUATION") ||
		!model.suitableForTasks.includes("DECISION")
	) {
		throw new AIProviderNotConfiguredError(
			"No typed decision model is available for this organization's decision provider.",
		);
	}

	const limitScope = {
		userId: context.userId,
		organizationId: context.organizationId,
		projectId: context.projectId ?? null,
		providerConfigId: providerConfig.configId,
		taskType: "DECISION" as DbAiTaskType,
	};
	await assertWithinAiUsageLimits({
		...limitScope,
		modelCanonicalName: model.canonicalName,
	});

	// A system-default decision model may carry a gateway-level fallback
	// (Luna -> Jev). An organization that chose its model explicitly gets no
	// automatic cross-vendor decision-model fallback.
	//
	// The primary check above makes a model whose limit is already exhausted
	// fail before any work. It does not cover later calls: callers reuse this
	// model for many decisions, so `withDecisionUsageLimits` below repeats the
	// primary check, and checks each fallback, immediately before every
	// dispatch.
	const fallbacks =
		provider === "VERCEL_GATEWAY"
			? getDecisionModelFallbacks({
					selectionSource: selection.source,
					canonicalName: model.canonicalName,
				})
			: [];

	const apiKey = await resolveProviderApiKey(providerConfig);
	const billingState = getTenantAiGatewayBillingState({
		provider,
		configSource: providerConfig.source,
	});
	const evaluationModel = getEvaluationModel(
		providerMapping.providerModelId,
		provider === "DATABRICKS"
			? {
					provider,
					apiKey,
					baseUrl,
				}
			: { provider, apiKey, headers: billingState.headers ?? undefined },
	);

	const metadata: AIModelMetadata = {
		modelString: providerMapping.providerModelId,
		provider,
		configId: providerConfig.configId,
		configSource: providerConfig.source,
		selectionSource: selection.source,
		canonicalName: model.canonicalName,
		maxOutputTokens: model.maxOutputTokens ?? undefined,
		contextWindow: model.contextWindow,
		billingMode: billingState.mode,
		billingCustomerId: null,
	};
	const organizationId = context.organizationId;
	// The limit wrapper sits outside the usage-logging wrapper, so a call
	// refused by a limit writes no usage row. The telemetry span wraps the
	// provider model directly, so it measures exactly one `doDecide` network
	// round trip (and one span per SDK retry); a refused call has no span.
	//
	// The same two gates as every language and embedding model above, placed
	// the same way: the caller's dispatch guard outermost (checked before
	// each `doDecide`, its abort signal merged with the caller's deadline),
	// then the usage limits, then the turn token ledger, so a refusal by
	// either check leaves no reservation. Each physical `doDecide` reserves
	// as an AUXILIARY request and settles from its usage. A decision takes
	// no output cap, so its attempts are MEASURED_ONLY. See
	// turn-budget-middleware.ts.
	const trackedEvaluationModel = wrapDecisionModelWithDispatchGuard(
		withDecisionUsageLimits(
			wrapDecisionModelWithTurnBudget(
				wrapEvaluationModelWithUsageLogging(
					wrapDecisionModelWithTelemetry(evaluationModel, {
						provider: metadata.provider,
						requestModelId: metadata.modelString,
						requestModelLabel: metadata.canonicalName ?? undefined,
						organizationId,
						projectId: context.projectId,
						featureKey: context.featureKey,
						jobType: context.jobType,
					}),
					{
						userId: context.userId,
						organizationId,
						projectId: context.projectId,
						conversationId: context.conversationId,
						frameId: context.frameId,
						workflowExecutionId: context.workflowExecutionId,
						agentId: context.agentId,
						provider: metadata.provider,
						providerModelId: metadata.modelString,
						modelCanonicalName: metadata.canonicalName ?? undefined,
						providerConfigId: metadata.configId ?? undefined,
						taskType: "DECISION" as DbAiTaskType,
						billingCategory: getAiBillingCategory(metadata),
						billingCustomerId: metadata.billingCustomerId,
						featureKey: context.featureKey,
						promptVersionId: context.promptVersionId,
						callPurpose: context.callPurpose,
						jobType: context.jobType,
					},
					{
						// Built from the full configured list: a fallback dropped from one
						// call may still answer a later call that carries it.
						answeringModelCanonicalNames: Object.fromEntries(
							fallbacks.map((fallback) => [
								fallback.providerModelId,
								fallback.canonicalName,
							]),
						),
					},
				),
			),
			{
				primaryCanonicalName: model.canonicalName,
				fallbacks,
				organizationId,
				assertWithinLimits: (modelCanonicalName) =>
					assertWithinAiUsageLimits({
						...limitScope,
						modelCanonicalName,
					}),
			},
		),
	);

	return {
		model: trackedEvaluationModel,
		metadata,
		trackUsage: () => {
			if (providerConfig.configId) {
				waitUntil(
					updateProviderLastUsed({
						configId: providerConfig.configId,
						source: "organization",
					}).catch(() => {
						// Tracking is best effort and must not affect a completed evaluation.
					}),
				);
			}
		},
	};
}

/**
 * The local-development decision model, wrapped like the gateway one minus
 * what only a gateway has: no cross-vendor fallbacks, no per-model usage
 * limits (the model is free), no billing headers.
 */
function localDecisionModelResult(
	context: AIOperationContext,
	config: LocalModelConfig,
): AIDecisionModelResult {
	const organizationId = context.organizationId;
	const metadata: AIModelMetadata = {
		modelString: config.model,
		provider: "CUSTOM" as DbAIProvider,
		configId: null,
		configSource: null,
		selectionSource: LOCAL_MODEL_SELECTION_SOURCE,
		canonicalName: config.model,
		billingMode: "external_provider",
		billingCustomerId: null,
	};
	const model = wrapDecisionModelWithDispatchGuard(
		wrapDecisionModelWithTurnBudget(
			wrapEvaluationModelWithUsageLogging(
				wrapDecisionModelWithTelemetry(getLocalDecisionModel(config), {
					provider: metadata.provider,
					requestModelId: metadata.modelString,
					requestModelLabel: metadata.canonicalName,
					organizationId,
					projectId: context.projectId,
					featureKey: context.featureKey,
					jobType: context.jobType,
				}),
				{
					userId: context.userId,
					organizationId,
					projectId: context.projectId,
					conversationId: context.conversationId,
					frameId: context.frameId,
					workflowExecutionId: context.workflowExecutionId,
					agentId: context.agentId,
					provider: metadata.provider,
					providerModelId: metadata.modelString,
					modelCanonicalName: metadata.canonicalName,
					taskType: "DECISION" as DbAiTaskType,
					billingCategory: getAiBillingCategory(metadata),
					billingCustomerId: metadata.billingCustomerId,
					featureKey: context.featureKey,
					promptVersionId: context.promptVersionId,
					jobType: context.jobType,
				},
			),
		),
	);
	return { model, metadata, trackUsage: () => {} };
}

/** Resolve only the evaluation model when call metadata is not needed. */
export async function getAIDecisionModel(
	context: AIOperationContext,
): Promise<ReturnType<typeof getEvaluationModel>> {
	return (await getAIDecisionModelWithMetadata(context)).model;
}

/**
 * GET A READY-TO-USE AI MODEL - The Single Entry Point
 * This is the RECOMMENDED way to get an AI model. It handles:
 * 1. Model resolution based on task type and user/org preferences
 * 2. API key retrieval and decryption
 * 3. Provider configuration (including baseUrl for Azure, etc.)
 * 4. Error handling with clear messages
 * @example
 * ```typescript
 * import { getAIModel } from "@repo/ai";
 * // Simple usage - just pass task type and user context
 * const model = await getAIModel(
 * { taskType: "CHAT" },
 * { userId: session.user.id, organizationId: session.session.activeOrganizationId }
 *);
 * // Use with AI SDK
 * const result = await generateText({ model, prompt: "Hello!" });
 * // For tool calling
 * const toolModel = await getAIModel(
 * { taskType: "TOOL_CALLING" },
 * { userId, organizationId }
 *);
 * // With model override (user selected from dropdown)
 * const model = await getAIModel(
 * { taskType: "CHAT", modelOverride: "claude-3-sonnet" },
 * { userId, organizationId }
 *);
 * ```
 * @param options - What kind of model you need
 * @param context - User/org context for preference lookup
 * @returns Ready-to-use LanguageModel instance
 * @throws AIProviderNotConfiguredError if no AI provider is configured
 */
export async function getAIModel(
	options: GetAIModelOptions,
	context: AIOperationContext,
): Promise<LanguageModel> {
	const result = await getAIModelWithMetadata(options, context);
	return result.model;
}

/** An unset `jobType` follows the job the work runs inside (`runWithAiJobType`). */
function withAmbientJobType(
	callerContext: AIOperationContext,
): AIOperationContext {
	const context =
		callerContext.apiFallbackApproved === undefined &&
		aiApiFallbackApproved()
			? { ...callerContext, apiFallbackApproved: true }
			: callerContext;
	if (context.jobType !== undefined) {
		return context;
	}
	const jobType = currentAiJobType();
	return jobType ? { ...context, jobType } : context;
}

/** The context plan routing reads: unset eligibility follows the member's own interactive request. */
function planRoutingContext(context: AIOperationContext): AIOperationContext {
	const { callPurpose: _callPurpose, ...routingContext } = context;
	return routingContext.planEligible === undefined &&
		isAiInteractiveRequestFor(routingContext.userId)
		? { ...routingContext, planEligible: true }
		: routingContext;
}

/**
 * Whether {@link getAIModelWithMetadata} would run this text call on a
 * ChatGPT plan, by the same rules (flag, plan source, interactive or
 * allowlisted background, never impersonated) — for a caller that otherwise
 * hands a raw provider key to a client of its own (Fizzy #2770 D9), so it can
 * resolve through the plan instead. A plan that would serve but is spent or
 * needs reconnecting still counts: resolving through it surfaces that refusal
 * rather than quietly billing the organization's provider.
 */
export async function chatGptPlanServesCall(
	callerContext: AIOperationContext,
): Promise<boolean> {
	const context = withAmbientJobType(callerContext);
	if (context.excludeChatGptPlan === true) {
		return false;
	}
	try {
		return (
			(await chatGptPlanSourceForCall(planRoutingContext(context), {
				exclude: context.excludePlanSources,
			})) !== null
		);
	} catch (error) {
		return (
			error instanceof SubscriptionPlanExhaustedError ||
			error instanceof ChatGptPlanAuthError
		);
	}
}

/**
 * GET AI MODEL WITH METADATA - For cases that need tracking or logging
 * Returns the model instance along with metadata about the configuration.
 * Use this when you need to:
 * - Log which model/provider was used
 * - Track usage (call trackUsage after successful operations)
 * - Debug model selection issues
 * @example
 * ```typescript
 * import { getAIModelWithMetadata } from "@repo/ai";
 * const { model, metadata, trackUsage } = await getAIModelWithMetadata(
 * { taskType: "CHAT" },
 * { userId, organizationId }
 *);
 * console.log(`Using model: ${metadata.modelString} via ${metadata.provider}`);
 * const result = await generateText({ model, prompt: "Hello!" });
 * // Track successful usage (fire-and-forget)
 * trackUsage;
 * ```
 */
export function getAIModelWithMetadata(
	options: AggregateAIModelOptions,
	context: AIOperationContext,
): Promise<AggregateAIModelResult>;
export function getAIModelWithMetadata(
	options: GetAIModelOptions,
	context: AIOperationContext,
): Promise<AIModelResult>;
export async function getAIModelWithMetadata(
	options: GetAIModelWithMetadataOptions,
	callerContext: AIOperationContext,
): Promise<AIModelResult | AggregateAIModelResult> {
	// A local choice must never recover onto a different server or cloud provider.
	if (ollamaOverride(options.modelOverride, options.answerSnapshot)) {
		return resolveAIModelWithMetadata(options, callerContext);
	}
	const changes: AnswerRouteChange[] = [];
	const pinned = options.answerSnapshot;
	let resolved: AIModelResult | AggregateAIModelResult;
	try {
		resolved = await resolveAIModelWithMetadata(options, callerContext);
	} catch (error) {
		if (!pinned || pinned.reResolved || !isUnusableAnswerModel(error)) {
			throw error;
		}
		resolved = await resolveFreshAnswerModel(options, callerContext);
		if (resolved.metadata.answerSnapshot) {
			resolved.metadata.answerSnapshot.reResolved = true;
		}
		recordAnswerChange(
			resolved.metadata,
			pinned,
			"model_unavailable",
			"configuration_unavailable",
		);
	}
	changes.push(...(resolved.metadata.answerRouteChanges ?? []));
	resolved.metadata.answerRouteChanges = changes;
	// Request recovery is scoped to this answer route, including across activities.
	// Only refusals of the selected route trigger resolution; quota/fallback policy
	// remains in the existing provider and ChatGPT-plan middleware.
	if (
		options.answerSnapshot &&
		!resolved.metadata.answerSnapshot?.reResolved
	) {
		const metadata = resolved.metadata;
		const originalResult = resolved;
		let replacement:
			| Promise<AIModelResult | AggregateAIModelResult>
			| undefined;
		const recover = async (error: unknown) => {
			if (!isUnusableAnswerModel(error)) {
				throw error;
			}
			if (replacement) {
				return (await replacement).model;
			}
			const previous = metadata.answerSnapshot;
			replacement ??= resolveFreshAnswerModel(options, callerContext);
			const next = await replacement;
			if (
				"recordAggregateUsage" in originalResult &&
				"recordAggregateUsage" in next
			) {
				originalResult.recordAggregateUsage = next.recordAggregateUsage;
			}
			if (next.metadata.answerSnapshot) {
				next.metadata.answerSnapshot.reResolved = true;
			}
			if (previous && metadata.answerSnapshot === previous) {
				originalResult.metadata = next.metadata;
				next.metadata.answerRouteChanges = changes;
				recordAnswerChange(
					next.metadata,
					previous,
					"model_unavailable",
					"provider_refused",
				);
			}
			return next.model;
		};
		const recovery: LanguageModelMiddleware = {
			specificationVersion: "v4",
			wrapGenerate: async ({ doGenerate, params }) => {
				if (replacement) {
					return (
						(await replacement).model as ReturnType<
							typeof wrapLanguageModel
						>
					).doGenerate(params);
				}
				try {
					return await doGenerate();
				} catch (error) {
					return (
						(await recover(error)) as ReturnType<
							typeof wrapLanguageModel
						>
					).doGenerate(params);
				}
			},
			wrapStream: async ({ doStream, params }) => {
				if (replacement) {
					return (
						(await replacement).model as ReturnType<
							typeof wrapLanguageModel
						>
					).doStream(params);
				}
				try {
					const result = await doStream();
					return {
						...result,
						stream: result.stream.pipeThrough(
							new TransformStream({
								async transform(part, controller) {
									if (
										part.type === "error" &&
										isUnusableAnswerModel(part.error)
									) {
										await recover(part.error);
									}
									controller.enqueue(part);
								},
							}),
						),
					};
				} catch (error) {
					return (
						(await recover(error)) as ReturnType<
							typeof wrapLanguageModel
						>
					).doStream(params);
				}
			},
		};
		resolved.model = wrapLanguageModel({
			model: resolved.model as Parameters<
				typeof wrapLanguageModel
			>[0]["model"],
			middleware: recovery,
		});
	}
	return resolved;
}

async function resolveFreshAnswerModel(
	options: GetAIModelWithMetadataOptions,
	context: AIOperationContext,
) {
	const freshOptions: GetAIModelWithMetadataOptions = {
		...options,
		answerSnapshot: undefined,
	};
	const result = await resolveAIModelWithMetadata(freshOptions, context);
	// Plan request closures share this private options object. Pin the fresh
	// selection before it sends anything, so its later fallback/rotation is
	// retained within the replacement model as well as in workflow state.
	freshOptions.answerSnapshot = result.metadata.answerSnapshot;
	return result;
}

function recordAnswerChange(
	metadata: AIModelMetadata,
	previous: AnswerModelSnapshot,
	cause: AnswerRouteChange["cause"],
	reason: AnswerRouteChange["reason"],
) {
	const next = metadata.answerSnapshot;
	if (!next) {
		return;
	}
	const change = {
		cause,
		reason,
		from: answerRouteFingerprint(previous),
		to: answerRouteFingerprint(next),
	};
	metadata.answerRouteChanges ??= [];
	metadata.answerRouteChanges.push(change);
	logger.info("advisor.answer_route_change", change);
}

/**
 * Resolves `options.modelOverride` on the tenant's own enabled config for
 * `provider` instead of its default one: the organization's when the context
 * names one, else the member's. It refuses, rather than falling back, when
 * that provider has no such config or does not map the model, and a ChatGPT
 * plan never serves it. Usage limits and per-call usage logging apply as in
 * {@link getAIModelWithMetadata}. For evaluation runs that compare models on
 * a provider the tenant configured but did not make its default.
 */
export function getAIModelOnProvider(
	provider: DbAIProvider,
	options: Omit<GetAIModelOptions, "answerSnapshot" | "modelOverride"> & {
		modelOverride: string;
	},
	context: AIOperationContext,
): Promise<AIModelResult> {
	return resolveAIModelWithMetadata(options, context, provider);
}

async function getTenantConfigForProvider(
	provider: DbAIProvider,
	context: AIOperationContext,
) {
	const config = await getAiProviderApiKeyByProvider({
		userId: context.userId,
		organizationId: context.organizationId,
		provider,
	});
	if (!config.configId) {
		throw new AIProviderNotConfiguredError(
			`No enabled ${provider} provider is configured for this ${context.organizationId ? "organization" : "account"}.`,
		);
	}
	return config;
}

async function resolveAIModelWithMetadata(
	options: GetAIModelWithMetadataOptions,
	callerContext: AIOperationContext,
	onProvider?: DbAIProvider,
): Promise<AIModelResult | AggregateAIModelResult> {
	const context = withAmbientJobType(callerContext);
	const {
		taskType,
		complexity,
		requiresToolCalling,
		usageLogging = "per-call",
	} = options;
	assertLanguageModelTask(taskType);
	// A chat's ChatGPT plan pick (Fizzy #2770 F13) runs only on a plan; when
	// this call does not, the task's own model runs instead.
	const modelOverride =
		chatGptPlanModelOverride(options.modelOverride) === null
			? options.modelOverride
			: undefined;

	// Only text work can run on a plan — the member's own or one the
	// organization shares. Embeddings also stay on the organization's provider
	// because vectors from different models would not be comparable.
	const pinned = options.answerSnapshot;
	const localPick = ollamaOverride(options.modelOverride, pinned);
	if (
		localPick &&
		(onProvider || NON_TEXT_TASK_TYPES.has(String(taskType).toUpperCase()))
	) {
		throw new AnswerModelUnavailableError();
	}
	if (
		!localPick &&
		pinned &&
		(await getModelByCanonicalName(pinned.canonicalName))?.isActive ===
			false
	) {
		throw new AnswerModelUnavailableError();
	}
	const routingContext = planRoutingContext(context);
	const serviceTier = pinned
		? pinned.serviceTier
		: context.jobType !== undefined &&
				GATEWAY_FLEX_JOB_TYPES.has(context.jobType) &&
				routingContext.planEligible !== true &&
				!isAiInteractiveRequestFor(context.userId) &&
				!gatewayFlexDisabled()
			? "flex"
			: undefined;
	// Every plan is spent and the member's own key stands in (Fizzy #3085).
	let personalKey: ChatGptPlanPersonalKeyPick | null = null;
	if (
		!NON_TEXT_TASK_TYPES.has(String(taskType).toUpperCase()) &&
		context.excludeChatGptPlan !== true &&
		!onProvider &&
		(!pinned || pinned.provider === "OPENAI_CHATGPT_PLAN")
	) {
		const plan = await chatGptPlanSourceForCall(routingContext, {
			exclude: context.excludePlanSources,
			preferredSource: pinned?.planSource,
		});
		if (plan && "source" in plan) {
			if (localPick) {
				throw new Error(
					"A ChatGPT plan is active. Clear the Ollama selection or turn off the plan.",
				);
			}
			return getChatGptPlanModelWithMetadata(
				options,
				routingContext,
				plan.source,
				context.callPurpose,
			);
		}
		personalKey = localPick ? null : plan;
	}

	// No credit/payment pre-check: whether this tenant may use AI is decided
	// solely by whether a provider resolves below, and the refusal is
	// `AIProviderNotConfiguredError` in step 2 (Fizzy #1875).

	// Step 1: Resolve model configuration (model string, API key, provider, baseUrl)
	const local = localPick
		? await resolveOllamaPick(
				localPick,
				context.userId,
				context.organizationId,
				pinned,
			)
		: null;
	const livePinnedConfig =
		!local && pinned && pinned.provider !== "OPENAI_CHATGPT_PLAN"
			? pinned.personalKeyFallback
				? await getPlanSpentPersonalProviderConfig({
						userId: context.userId,
						configId: pinned.configId ?? undefined,
					})
				: await getAiProviderApiKeyByProvider({
						userId: context.userId,
						organizationId:
							pinned.configSource === "organization"
								? context.organizationId
								: undefined,
						provider: pinned.provider,
					})
			: undefined;
	if (
		!local &&
		pinned &&
		pinned.provider !== "OPENAI_CHATGPT_PLAN" &&
		(!livePinnedConfig ||
			!hasProviderCredentials(livePinnedConfig) ||
			livePinnedConfig.configId !== pinned.configId ||
			livePinnedConfig.source !== pinned.configSource ||
			answerRouteHash(livePinnedConfig) !== pinned.routeHash)
	) {
		throw new AnswerModelUnavailableError();
	}
	const providerConfig = onProvider
		? await getTenantConfigForProvider(onProvider, context)
		: personalKey?.personalKey;
	const config: ResolvedModelConfig =
		local ??
		(livePinnedConfig && pinned
			? {
					...livePinnedConfig,
					provider: pinned.provider,
					configSource: pinned.configSource,
					modelString: pinned.modelString,
					canonicalName: pinned.canonicalName,
					selectionSource: "answer_snapshot",
					routeHash: answerRouteHash(livePinnedConfig),
					deploymentName: livePinnedConfig.deploymentName,
					maxOutputTokens: pinned.maxOutputTokens,
					contextWindow: pinned.contextWindow,
				}
			: await resolveModelWithProvider(
					taskType,
					{
						userId: context.userId,
						organizationId: context.organizationId,
					},
					{
						complexity,
						requiresToolCalling,
						...(providerConfig && { providerConfig }),
					},
				));

	// Step 2: Validate configuration. A Databricks service-principal config has
	// no apiKey — check for either credential shape.
	if (!hasProviderCredentials(config)) {
		// Ahead of `_error`: for a text task that is always the bare "No AI
		// provider configured.", which this hint exists to replace.
		const sharedPlansHint = !context.organizationId
			? null
			: routingContext.planEligible === true
				? await sharedPlansSkipMembersMessage(context.organizationId)
				: await bulkRunsNeedSharedPlanMessage({
						userId: context.userId,
						organizationId: context.organizationId,
						jobType: context.jobType,
					});
		const errorMessage =
			sharedPlansHint ||
			config._error ||
			"No AI provider configured. Please configure an AI provider in Settings → AI Providers.";
		throw new AIProviderNotConfiguredError(errorMessage);
	}

	// Step 3: Resolve the bearer token — a decrypted PAT/API key, or a
	// workspace access token minted from a Databricks service principal.
	// Downstream sees a plain string either way.
	const anthropicBearerSource = getAnthropicBearerSource(config);
	const decryptedApiKey = local
		? local.apiKey
		: anthropicBearerSource
			? undefined
			: await resolveProviderApiKey(config);
	const billingState = getTenantAiGatewayBillingState({
		provider: config.provider,
		configSource: config.configSource,
	});

	// Step 4: Apply overrides only with an available mapping on this provider,
	// either by catalog canonical name or by the provider's own model ID.
	let finalModelString = config.modelString;
	let apiModelOverride = pinned || local ? undefined : modelOverride;
	let canonicalName = config.canonicalName;
	if (apiModelOverride) {
		const mapping = config.provider
			? await getProviderModelMappingForCanonical(
					apiModelOverride,
					config.provider,
				)
			: null;
		const providerCanonical =
			config.provider && !mapping?.exists
				? await getAvailableCanonicalNameForProviderModelId(
						apiModelOverride,
						config.provider,
					)
				: null;
		if (mapping?.providerModelId && config.provider) {
			canonicalName = apiModelOverride;
			finalModelString = buildProviderModelString(
				mapping.providerModelId,
				config.provider as DbAIProvider,
			);
		} else if (providerCanonical) {
			canonicalName = providerCanonical;
			finalModelString = apiModelOverride;
		} else if (onProvider) {
			throw new Error(
				`[ModelSelector] ${onProvider} has no available mapping for ${apiModelOverride}.`,
			);
		} else {
			logger.warn(
				"Skipping model override without an available provider mapping",
				{
					modelOverride: apiModelOverride,
					provider: config.provider,
				},
			);
			apiModelOverride = undefined;
		}
	}
	let resolvedMaxOutputTokens = config.maxOutputTokens;
	if (apiModelOverride && canonicalName !== config.canonicalName) {
		const overrideModel = await getModelByCanonicalName(canonicalName);
		resolvedMaxOutputTokens = overrideModel?.maxOutputTokens ?? undefined;
	}
	const selectionSource = apiModelOverride
		? "override"
		: config.selectionSource;

	// AI usage limits chokepoint (see [ai/llm-integration.md]).
	// Throws AiUsageLimitExceededError on a HARD breach so the request fails
	// BEFORE the model is constructed and the upstream provider is hit. SOFT
	// limits are evaluated post-record (see logAiUsage → recordAiUsageAndCheckOverage).
	// Do not strip — every AI invocation must route through this gate.
	// The same scope is checked again before every request the returned model
	// makes (see the usage-limit wrapper below).
	const limitScope = {
		userId: context.userId,
		organizationId: context.organizationId ?? null,
		projectId: context.projectId ?? null,
		providerConfigId: config.configId,
		modelCanonicalName: canonicalName,
		taskType: mapTaskTypeToDb(taskType as string),
	};
	await assertWithinAiUsageLimits(limitScope);

	// Step 5: Create the model instance.
	// Resolve the "emits <think> tags" signal from the CANONICAL model identity
	// (not the provider model string, which for Databricks is an opaque serving-
	// endpoint alias like `prod-chat` that evades the R1 name patterns; Bug #1942
	// review). getModel prefers this over its own name heuristic.
	const model = getModel(finalModelString, {
		serviceTier,
		userId: context.userId,
		organizationId: context.organizationId,
		apiKey: decryptedApiKey,
		...(anthropicBearerSource && { anthropicBearerSource }),
		provider: config.provider,
		baseUrl: config.baseUrl,
		headers: billingState.headers ?? undefined,
		deploymentName: config.deploymentName,
		isReasoningModel: isReasoningModelName(canonicalName),
		canonicalModelName: canonicalName,
	});

	// Step 6: Build metadata
	const metadata: AIModelMetadata = {
		modelString: finalModelString,
		provider: config.provider,
		configId: config.configId,
		configSource: config.configSource,
		selectionSource,
		canonicalName,
		maxOutputTokens: resolvedMaxOutputTokens,
		contextWindow:
			pinned?.contextWindow ??
			(apiModelOverride ? undefined : config.contextWindow),
		billingMode: billingState.mode,
		// Always null: the Stripe-metered mode is unreachable now that the
		// allowance and the saved-card path are gone.
		billingCustomerId: null,
		...(personalKey && {
			planSpentPersonalKey: {
				provider: config.provider,
				resetAt: personalKey.resetAt,
			},
		}),
	};

	metadata.answerSnapshot = {
		provider: config.provider,
		modelString: finalModelString,
		canonicalName,
		configId: config.configId,
		configSource: config.configSource,
		routeHash: config.routeHash ?? answerRouteHash(config),
		deploymentName: config.deploymentName,
		maxOutputTokens: metadata.maxOutputTokens,
		contextWindow: metadata.contextWindow,
		...(serviceTier ? { serviceTier } : {}),
		...(personalKey || pinned?.personalKeyFallback
			? { personalKeyFallback: true }
			: {}),
		...(pinned?.reResolved ? { reResolved: true } : {}),
	};
	if (pinned?.provider === "OPENAI_CHATGPT_PLAN") {
		recordAnswerChange(
			metadata,
			pinned,
			"api_billing_handoff",
			"account_ineligible",
		);
	}

	// Step 7: Create trackUsage helper
	const trackUsage = () => {
		if (config.configId && config.configSource) {
			waitUntil(
				updateProviderLastUsed({
					configId: config.configId,
					source: config.configSource,
				}).catch(() => {
					// Silently ignore - tracking is best-effort
				}),
			);
		}
	};

	// Global usage interceptor: ordinary resolutions wrap the model so every
	// provider call records an AiUsageLog row by construction. Aggregate mode is
	// intentionally narrow: its metadata-only caller owns one SDK multi-step
	// turn and reuses the same writer once. Manual logModelUsageAsync calls stay
	// no-ops (see usage-logging.ts).
	const usageLoggingContext = {
		userId: context.userId,
		organizationId: context.organizationId,
		projectId: context.projectId,
		provider: metadata.provider,
		providerModelId: metadata.modelString,
		modelCanonicalName: metadata.canonicalName ?? undefined,
		providerConfigId: metadata.configId ?? undefined,
		taskType: mapTaskTypeToDb(taskType as string),
		billingCategory: getAiBillingCategory(metadata),
		billingCustomerId: metadata.billingCustomerId,
		featureKey: context.featureKey,
		promptVersionId: context.promptVersionId,
		callPurpose: context.callPurpose,
		jobType: context.jobType,
		conversationId: context.conversationId,
		frameId: context.frameId,
		workflowExecutionId: context.workflowExecutionId,
		agentId: context.agentId,
	};
	// Dispatch guard (outermost, so a refused request never reaches the usage
	// logger): every model this resolves, in both usage modes, checks the
	// caller's ambient dispatch guard before each physical request and takes
	// its abort signal. A pass-through when the caller installed no guard.
	// See dispatch-guard-middleware.ts.
	//
	// Inside it, and outside the usage logger, the HARD usage limits are
	// checked again before each physical request (callers reuse this model
	// across steps and loops), so a refused request dispatches nothing and
	// writes no usage row. See usage-limit-middleware.ts.
	//
	// Inside both, the turn token ledger reserves each physical request
	// before it is sent and settles it after, when the guard carries one;
	// placed there so a refusal by either check above leaves no reservation.
	// These providers send `maxOutputTokens`, so the ledger's output cap is
	// enforced. See turn-budget-middleware.ts.
	const trackedModel = wrapModelWithDispatchGuard(
		wrapModelWithUsageLimits(
			wrapModelWithTurnBudget(
				usageLogging === "aggregate"
					? model
					: wrapModelWithUsageLogging(model, usageLoggingContext),
				{
					enforcesOutputCap: true,
					maxOutputTokens: metadata.maxOutputTokens,
				},
			),
			() => assertWithinAiUsageLimits(limitScope),
		),
	);

	if (usageLogging === "aggregate") {
		return {
			model: trackedModel,
			metadata,
			trackUsage,
			recordAggregateUsage: (record) =>
				recordAggregateUsage(usageLoggingContext, record),
		};
	}

	return { model: trackedModel, metadata, trackUsage };
}

const NON_TEXT_TASK_TYPES = new Set(["EMBEDDING", "IMAGE", "AUDIO"]);

/**
 * The ChatGPT plan `chatGptPlanSourceForCall` chose: the member's own, or an
 * organization's shared account. Runs the same usage-limit gate, dispatch
 * guard and usage logging as every other resolution. The model is the plan
 * model chosen for the task (preferences, then defaults; see
 * `resolveChatGptPlanModel`), or the chat's model override when the serving
 * plan serves it (Fizzy #2770 F13) — and its usage rows are recorded at zero API
 * cost. A shared account's id is the `providerConfigId` of its usage rows and
 * of the token limits that apply to it.
 */
async function getChatGptPlanModelWithMetadata(
	options: GetAIModelWithMetadataOptions,
	context: AIOperationContext,
	source: PlanSourceRef,
	callPurpose?: AiCallPurpose,
): Promise<AIModelResult | AggregateAIModelResult> {
	const taskType = mapTaskTypeToDb(options.taskType as string);
	const providerConfigId = source.kind === "org" ? source.accountId : null;
	const {
		model: modelId,
		reasoningEffort,
		fallbackModel,
		pick,
	} = options.answerSnapshot?.provider === "OPENAI_CHATGPT_PLAN"
		? {
				model: options.answerSnapshot.modelString,
				reasoningEffort: options.answerSnapshot.reasoningEffort,
				fallbackModel: options.answerSnapshot.fallbackModel ?? null,
				pick: undefined,
			}
		: await resolveChatGptPlanModel({
				userId: context.userId,
				organizationId: context.organizationId,
				taskType,
				source,
				// Only a chat's plan pick; a saved provider model is not the plan's.
				override:
					chatGptPlanModelOverride(options.modelOverride) ??
					undefined,
			});
	const limitScope = {
		userId: context.userId,
		organizationId: context.organizationId ?? null,
		projectId: context.projectId ?? null,
		providerConfigId,
		modelCanonicalName: modelId,
		taskType,
	};
	await assertWithinAiUsageLimits(limitScope);

	const metadata: AIModelMetadata = {
		modelString: modelId,
		provider: "OPENAI_CHATGPT_PLAN",
		configId: null,
		configSource: null,
		selectionSource: "chatgpt_plan",
		canonicalName: modelId,
		billingMode: "external_provider",
		billingCustomerId: null,
		planSource: source,
		...(pick && { planPick: pick }),
	};
	metadata.answerSnapshot = {
		provider: "OPENAI_CHATGPT_PLAN",
		modelString: modelId,
		canonicalName: modelId,
		configId: null,
		configSource: null,
		routeHash: "chatgpt-plan",
		planSource: source,
		reasoningEffort,
		fallbackModel,
		...(options.answerSnapshot?.reResolved ? { reResolved: true } : {}),
	};
	if (
		options.answerSnapshot?.planSource &&
		planSourceKey(options.answerSnapshot.planSource) !==
			planSourceKey(source)
	) {
		recordAnswerChange(
			metadata,
			options.answerSnapshot,
			"plan_account_rotation",
			"account_ineligible",
		);
	}

	const trackUsage = () => {
		const touched =
			source.kind === "org"
				? touchChatGptPlanOrgAccount({
						organizationId: source.organizationId,
						accountId: source.accountId,
					})
				: touchChatGptPlanCredential(context.userId);
		touched.catch(() => {
			// Silently ignore - tracking is best-effort
		});
	};
	const usageLoggingContext = {
		userId: context.userId,
		organizationId: context.organizationId,
		projectId: context.projectId,
		providerConfigId: providerConfigId ?? undefined,
		provider: metadata.provider,
		providerModelId: modelId,
		modelCanonicalName: modelId,
		taskType,
		billingCategory: getAiBillingCategory(metadata),
		billingCustomerId: null,
		featureKey: context.featureKey,
		promptVersionId: context.promptVersionId,
		callPurpose,
		jobType: context.jobType,
		conversationId: context.conversationId,
		frameId: context.frameId,
		workflowExecutionId: context.workflowExecutionId,
		agentId: context.agentId,
		costUsd: 0,
	};
	type PlanUsageContext = Omit<
		typeof usageLoggingContext,
		"costUsd" | "billingCustomerId"
	> & { costUsd?: number; billingCustomerId: string | null };
	// Every plan is spent and the organization's "Use API billing" policy
	// takes the work (Fizzy #3048): the turn moves to its provider for the
	// rest of the turn, resolved once, rather than ending on the spent plan.
	// Resolved unlogged, because the usage row stays this model's, now naming
	// that provider at its own price.
	let apiBilling: Promise<AggregateAIModelResult> | undefined;
	let apiBillingModel: AggregateAIModelResult | undefined;
	const servedOnApiBilling = (served: PlanUsageContext) => {
		if (!apiBillingModel) {
			return;
		}
		const api = apiBillingModel.metadata;
		Object.assign(served, {
			provider: api.provider,
			providerModelId: api.modelString,
			modelCanonicalName: api.canonicalName,
			providerConfigId: api.configId ?? undefined,
			billingCategory: getAiBillingCategory(api),
			billingCustomerId: api.billingCustomerId,
		});
		delete served.costUsd;
	};
	const handOff = async (served: PlanUsageContext) => {
		apiBilling ??= getAIModelWithMetadata(
			{
				...options,
				answerSnapshot: undefined,
				usageLogging: "aggregate",
			},
			{ ...context, excludeChatGptPlan: true },
		);
		apiBillingModel = await apiBilling;
		metadata.planSpentApiBilling = { resetAt: null };
		const previous = metadata.answerSnapshot;
		metadata.answerSnapshot = apiBillingModel.metadata.answerSnapshot;
		if (previous?.reResolved && metadata.answerSnapshot) {
			metadata.answerSnapshot.reResolved = true;
		}
		if (options.answerSnapshot && previous) {
			recordAnswerChange(
				metadata,
				previous,
				"api_billing_handoff",
				"plan_exhausted",
			);
		}
		servedOnApiBilling(served);
		return apiBillingModel.model;
	};
	const build = (
		current: PlanSourceRef,
		served: PlanUsageContext,
		requestedOutputTokens?: number,
	) =>
		createChatGptPlanModel({
			sessionKey:
				context.conversationId?.trim() || context.workflowExecutionId,
			userId: context.userId,
			source: current,
			modelId: options.answerSnapshot
				? (metadata.answerSnapshot?.modelString ?? modelId)
				: modelId,
			fallbackModelId: fallbackModel,
			reasoningEffort,
			// The turn token ledger, on every model a request is physically
			// sent through: this account's model and its fallback model here,
			// and each account the rotation moves to (it builds a new plan
			// model through this same function). Every send — the first, a
			// rotated one, a fallback — is therefore its own attempt: it is
			// reserved (and so admitted) before it goes out and settled after,
			// and one refused after it went out stays charged (UNKNOWN). A
			// denied reservation throws the ledger's refusal, which neither
			// the rotation nor the fallback treats as a reason to try again.
			// The plan strips `maxOutputTokens` before these sends, so they
			// are MEASURED_ONLY and reserve the output the caller asked for.
			wrapPhysicalModel: (physical) =>
				wrapModelWithTurnBudget(physical as unknown as LanguageModel, {
					enforcesOutputCap: false,
					requestedOutputTokens,
				}) as unknown as typeof physical,
			// The fallback model's own token limits apply to the call it takes
			// over, on the account serving it (Fizzy #3026).
			beforeModelFallback: (fallbackModelId) =>
				assertWithinAiUsageLimits({
					...limitScope,
					providerConfigId:
						current.kind === "org" ? current.accountId : null,
					modelCanonicalName: fallbackModelId,
				}),
			// The usage row names the model that actually answered.
			onModelFallback: (servedBy) => {
				served.providerModelId = servedBy;
				served.modelCanonicalName = servedBy;
				if (metadata.answerSnapshot) {
					const previous = metadata.answerSnapshot;
					metadata.answerSnapshot = {
						...previous,
						modelString: servedBy,
						canonicalName: servedBy,
					};
					if (options.answerSnapshot) {
						recordAnswerChange(
							metadata,
							previous,
							"plan_model_fallback",
							"model_not_served",
						);
					}
				}
			},
		});
	// Usage contexts stay per request. Legacy calls start rotation afresh;
	// options.answerSnapshot carries successful account/model changes to later
	// requests of this answer, including its SDK retry and the next activity.
	const forRequest = async (requestedOutputTokens: number | undefined) => {
		if (
			options.answerSnapshot &&
			!apiBillingModel &&
			metadata.answerSnapshot?.planSource
		) {
			const previous = metadata.answerSnapshot;
			const previousSource = previous.planSource;
			const eligible = await chatGptPlanSourceForCall(context, {
				preferredSource: previous.planSource,
				exclude: context.excludePlanSources,
			});
			if (eligible === null) {
				await handOff({ ...usageLoggingContext });
			} else if ("source" in eligible) {
				if (
					planSourceKey(eligible.source) !==
					planSourceKey(previousSource as PlanSourceRef)
				) {
					metadata.answerSnapshot = {
						...previous,
						planSource: eligible.source,
					};
					recordAnswerChange(
						metadata,
						previous,
						"plan_account_rotation",
						"account_ineligible",
					);
				}
			} else {
				throw new AnswerModelUnavailableError();
			}
		}
		const requestSource = options.answerSnapshot
			? (metadata.answerSnapshot?.planSource ?? source)
			: source;
		if (options.answerSnapshot && !apiBillingModel) {
			await assertWithinAiUsageLimits({
				...limitScope,
				providerConfigId:
					requestSource.kind === "org"
						? requestSource.accountId
						: null,
				modelCanonicalName:
					metadata.answerSnapshot?.canonicalName ?? modelId,
			});
		}
		const served: PlanUsageContext = {
			...usageLoggingContext,
			providerConfigId:
				requestSource.kind === "org"
					? requestSource.accountId
					: undefined,
		};
		servedOnApiBilling(served);
		const rotating = apiBillingModel
			? (apiBillingModel.model as ReturnType<typeof wrapLanguageModel>)
			: wrapLanguageModel({
					model: build(
						requestSource,
						served,
						requestedOutputTokens,
					) as Parameters<typeof wrapLanguageModel>[0]["model"],
					middleware: createChatGptPlanRotationMiddleware({
						source: requestSource,
						build: (next) =>
							build(next, served, requestedOutputTokens),
						repick: async (exclude) => {
							const next = await chatGptPlanSourceForCall(
								context,
								{
									exclude: [
										...(context.excludePlanSources ?? []),
										...exclude,
									],
								},
							);
							if (next === null) {
								return CHATGPT_PLAN_API_BILLING;
							}
							// A personal key cannot take over a request already sent
							// on a plan; the next call resolves it (Fizzy #3085).
							return "source" in next ? next.source : null;
						},
						handOff: () => handOff(served),
						// The account's own token limits apply to the call it takes over.
						beforeRotate: (next) =>
							assertWithinAiUsageLimits({
								...limitScope,
								providerConfigId:
									next.kind === "org" ? next.accountId : null,
							}),
						onRotated: (next) => {
							if (metadata.answerSnapshot) {
								const previous = metadata.answerSnapshot;
								metadata.answerSnapshot = {
									...previous,
									planSource: next,
								};
								if (options.answerSnapshot) {
									recordAnswerChange(
										metadata,
										previous,
										"plan_account_rotation",
										"plan_exhausted",
									);
								}
							}
							served.providerConfigId =
								next.kind === "org"
									? next.accountId
									: undefined;
						},
					}),
				});
		const model =
			options.usageLogging === "aggregate"
				? rotating
				: (wrapModelWithUsageLogging(
						rotating,
						served,
					) as typeof rotating);
		return { model, served };
	};
	// The turn's aggregate row names the account and model of its latest
	// request.
	const aggregateContext: PlanUsageContext = { ...usageLoggingContext };
	const settleAggregate = (served: PlanUsageContext) => {
		Object.assign(aggregateContext, served);
		if (served.costUsd === undefined) {
			delete aggregateContext.costUsd;
		}
	};
	const perRequest: LanguageModelMiddleware = {
		specificationVersion: "v4",
		wrapGenerate: async ({ params }) => {
			const request = await forRequest(params.maxOutputTokens);
			try {
				return await request.model.doGenerate(params);
			} finally {
				settleAggregate(request.served);
			}
		},
		wrapStream: async ({ params }) => {
			const request = await forRequest(params.maxOutputTokens);
			try {
				return await request.model.doStream(params);
			} finally {
				settleAggregate(request.served);
			}
		},
	};
	// The model wrapped here is never called; each request runs on its own.
	const model = wrapLanguageModel({
		model: build(source, { ...usageLoggingContext }) as Parameters<
			typeof wrapLanguageModel
		>[0]["model"],
		// Outside perRequest to cover plan rotation and the plan model, which bypasses getModel.
		middleware: [createTextToolCallRecoveryMiddleware(), perRequest],
	});
	// Legacy requests check the initial source here. With an answer snapshot,
	// forRequest checks the current eligible account too; beforeRotate checks
	// a replacement account before dispatch.
	//
	// The turn token ledger is not here, around the request as a whole: it
	// is on each physical model inside (see `build`), so the first send, a
	// rotated one and a fallback one are each reserved and settled on their
	// own, and nothing is reserved twice.
	const trackedModel = wrapModelWithDispatchGuard(
		wrapModelWithUsageLimits(model, async () => {
			// Snapshot requests check the serving account in forRequest, after its
			// live eligibility lookup; a retired account's limit cannot gate its successor.
			if (!options.answerSnapshot) {
				await assertWithinAiUsageLimits(limitScope);
			}
		}),
	);
	if (options.usageLogging === "aggregate") {
		return {
			model: trackedModel,
			metadata,
			trackUsage,
			recordAggregateUsage: (record) =>
				recordAggregateUsage(aggregateContext, record),
		};
	}
	return { model: trackedModel, metadata, trackUsage };
}

/**
 * GET A READY-TO-USE EMBEDDING MODEL - Single Entry Point for Embeddings
 * Similar to getAIModel but returns an embedding model for vector operations.
 * @example
 * ```typescript
 * import { getAIEmbeddingModel } from "@repo/ai";
 * const embeddingModel = await getAIEmbeddingModel({
 * userId: session.user.id,
 * organizationId: session.session.activeOrganizationId
 * });
 * const { embedding } = await embed({ model: embeddingModel, value: "Hello world" });
 * ```
 */
export async function getAIEmbeddingModel(
	context: AIOperationContext,
): Promise<ReturnType<typeof getEmbeddingModel>> {
	const result = await getAIEmbeddingModelWithMetadata(context);
	return result.model;
}

function assertEmbeddingCredential(federated: boolean): void {
	if (federated) {
		throw new AIProviderNotConfiguredError(
			"Anthropic federation cannot be used for embeddings. Configure a documents provider with embedding support.",
		);
	}
}

type EmbeddingResolutionContext = Pick<
	AIOperationContext,
	"userId" | "organizationId" | "organizationOnly"
>;

async function resolveUsableEmbeddingConfig(
	context: EmbeddingResolutionContext,
	logSelection = false,
) {
	// Use EMBEDDING task type
	const config = await resolveModelWithProvider("EMBEDDING", {
		userId: context.userId,
		organizationId: context.organizationId,
		...(context.organizationOnly ? { organizationOnly: true } : {}),
	});

	if (logSelection) {
		// Log embedding model selection for debugging
		console.log("[AI:Embedding] Model resolution:", {
			provider: config.provider,
			modelString: config.modelString,
			canonicalName: config.canonicalName,
			selectionSource: config.selectionSource,
			hasApiKey: !!config.apiKey,
			hasServicePrincipal: hasServicePrincipalCredentials(config),
		});
	}

	// Validate configuration. A Databricks service-principal config has no
	// apiKey — check for either credential shape.
	if (!hasProviderCredentials(config)) {
		const errorMessage =
			config._error ||
			"No embedding provider configured. Please configure an AI provider with embedding support in Settings → AI Providers.";
		throw new AIProviderNotConfiguredError(errorMessage);
	}

	// Use catalog identity, not the provider ID or an arbitrary Azure deployment.
	// A local model is not in the catalog but is always asked for the store's
	// width (local-models.ts), so it fits by construction.
	if (
		config.selectionSource !== LOCAL_MODEL_SELECTION_SOURCE &&
		!embeddingModelFitsVectorStore(config.canonicalName)
	) {
		throw new UnsupportedEmbeddingModelError(config.canonicalName);
	}

	return config;
}

/** Check embedding credentials and vector width without gating usage or creating a model. */
export async function assertEmbeddingModelUsable(
	context: EmbeddingResolutionContext,
): Promise<void> {
	await resolveUsableEmbeddingConfig(context);
}

/**
 * GET EMBEDDING MODEL WITH METADATA - For cases that need tracking or logging
 * Returns the embedding model instance along with metadata about the configuration.
 * @example
 * ```typescript
 * import { getAIEmbeddingModelWithMetadata } from "@repo/ai";
 * const { model, metadata, trackUsage } = await getAIEmbeddingModelWithMetadata({
 * userId, organizationId
 * });
 * console.log(`Using embedding model: ${metadata.modelString}`);
 * const { embedding } = await embed({ model, value: "Hello" });
 * trackUsage;
 * ```
 */
export async function getAIEmbeddingModelWithMetadata(
	context: AIOperationContext,
): Promise<AIEmbeddingModelResult> {
	// No credit/payment pre-check — see `getAIModelWithMetadata`. A missing
	// provider surfaces as `AIProviderNotConfiguredError` below.

	const config = await resolveUsableEmbeddingConfig(context, true);

	// AI usage limits chokepoint for the embedding entry point (;
	// [ai/llm-integration.md]). Embeddings don't thread `providerConfigId` /
	// `modelCanonicalName` through the public surface, so the gate matches
	// only "all providers / all models" limits — consistent with how the
	// provider is resolved downstream. Project context is forwarded when
	// the caller supplied it. Do not strip — embeddings count too.
	await assertWithinAiUsageLimits({
		userId: context.userId,
		organizationId: context.organizationId ?? null,
		projectId: context.projectId ?? null,
		taskType: "EMBEDDING",
	});

	const billingState = getTenantAiGatewayBillingState({
		provider: config.provider,
		configSource: config.configSource,
	});

	// Resolve the bearer token (decrypted PAT, or a Databricks service-principal
	// access token) and create the model. A local-development model has a
	// plaintext stand-in key and is built from its own config.
	const localEmbeddings = getLocalEmbeddingsConfig();
	const model = localEmbeddings
		? getLocalEmbeddingModel(localEmbeddings)
		: getEmbeddingModel(config.modelString, {
				apiKey: await resolveProviderApiKey(config),
				provider: config.provider,
				baseUrl: config.baseUrl,
				headers: billingState.headers ?? undefined,
			});

	// Build metadata
	const metadata: AIModelMetadata = {
		modelString: config.modelString,
		provider: config.provider,
		configId: config.configId,
		configSource: config.configSource,
		selectionSource: config.selectionSource,
		canonicalName: config.canonicalName,
		billingMode: billingState.mode,
		// Always null: the Stripe-metered mode is unreachable now that the
		// allowance and the saved-card path are gone.
		billingCustomerId: null,
	};

	// Create trackUsage helper
	const trackUsage = () => {
		if (config.configId && config.configSource) {
			waitUntil(
				updateProviderLastUsed({
					configId: config.configId,
					source: config.configSource,
				}).catch(() => {
					// Silently ignore - tracking is best-effort
				}),
			);
		}
	};

	// Global embedding usage interceptor — same single-source-of-truth guarantee
	// as language models. logEmbeddingUsageAsync is now a no-op (see usage-logging.ts).
	// Wrapped in the dispatch guard as well, exactly as language models are
	// in getAIModelWithMetadata: each physical embed request checks the
	// caller's ambient guard first.
	// The turn token ledger (when the guard carries one) reserves each
	// physical embed request's input and settles its reported tokens.
	const trackedModel = wrapEmbeddingModelWithDispatchGuard(
		wrapEmbeddingModelWithTurnBudget(
			wrapEmbeddingModelWithUsageLogging(model, {
				userId: context.userId,
				organizationId: context.organizationId,
				projectId: context.projectId,
				conversationId: context.conversationId,
				frameId: context.frameId,
				workflowExecutionId: context.workflowExecutionId,
				agentId: context.agentId,
				provider: metadata.provider,
				providerModelId: metadata.modelString,
				modelCanonicalName: metadata.canonicalName ?? undefined,
				providerConfigId: metadata.configId ?? undefined,
				taskType: "EMBEDDING",
				billingCategory: getAiBillingCategory(metadata),
				billingCustomerId: metadata.billingCustomerId,
				featureKey: context.featureKey,
				callPurpose: context.callPurpose,
				jobType: context.jobType,
			}),
		),
	);

	return { model: trackedModel, metadata, trackUsage };
}

/**
 * Provider configuration for RAG/embedding operations
 */
export interface RAGProviderConfig {
	anthropicBearerSource?: AnthropicBearerSource;
	apiKey: string;
	provider: string | null;
	baseUrl: string | null;
	/** Enabled sub-providers (for gateway providers like Vercel AI Gateway) */
	enabledProviders: string[];
	/** Source of the configuration (user, organization, or environment) */
	source: "organization" | "user" | "environment";
	/** For Azure AI Foundry - the user-defined deployment name */
	deploymentName: string | null;
}

/**
 * Turn a resolved provider config into the decrypted, ready-to-use RAG shape,
 * or refuse when nothing usable resolved.
 *
 * Shared by the two public entry points below, so the ONLY difference between
 * them is which resolver produced the config that reaches this.
 */
async function toRAGProviderConfig(
	providerConfig: Awaited<ReturnType<typeof getAiProviderApiKey>>,
): Promise<RAGProviderConfig> {
	// Validate configuration. A Databricks service-principal config has no
	// apiKey — check for either credential shape.
	if (!hasProviderCredentials(providerConfig)) {
		throw new AIProviderNotConfiguredError(
			"No AI provider configured. Please configure an AI provider in Settings → AI Providers.",
		);
	}

	// Only the exchange route needs to mint a token. Relay callers can use
	// the canonical endpoint hint without receiving a provider credential.
	const anthropicBearerSource = getAnthropicBearerSource(providerConfig);
	return {
		...(anthropicBearerSource && { anthropicBearerSource }),
		apiKey: anthropicBearerSource
			? ""
			: await resolveProviderApiKey(providerConfig),
		provider: providerConfig.provider,
		baseUrl: anthropicBearerSource
			? `${ANTHROPIC_ORIGIN}/v1`
			: providerConfig.baseUrl,
		enabledProviders: providerConfig.enabledProviders,
		source: providerConfig.source || "user",
		deploymentName: providerConfig.deploymentName || null,
	};
}

/**
 * GET PROVIDER CONFIG FOR RAG OPERATIONS — TENANT-FACING entry point for
 * generateEmbeddings and friends.
 *
 * Returns the decrypted provider configuration ready for use with
 * generateEmbeddings and other RAG functions that need
 * apiKey/provider/baseUrl parameters. This centralizes the boilerplate:
 * - Fetching provider config from database
 * - Checking for null API key
 * - Decrypting the API key
 * - Error handling with clear messages
 *
 * **This entry point cannot reach the platform gateway credential at all.** A
 * user-facing RAG operation runs on a provider the tenant configured — its
 * organization's, or the caller's own personal key used inside it — or it does
 * not run, and the refusal is `AIProviderNotConfiguredError` naming the
 * provider settings as the remedy.
 *
 * Background and system work keeps the platform fallback through
 * {@link getSystemRAGProviderConfig}. The two are separate, differently-named
 * functions rather than one function with a flag precisely so a call site
 * cannot be handed the wrong policy.
 *
 * @example
 * ```typescript
 * import { getRAGProviderConfig } from "@repo/ai";
 * import { generateEmbeddings } from "@repo/rag";
 * // Before (repeated in every file):
 * // const providerConfig = await getAiProviderApiKey({ userId, organizationId });
 * // if (!providerConfig?.apiKey) throw new Error("..");
 * // const apiKey = decryptApiKey(providerConfig.apiKey);
 * // await generateEmbeddings(texts, context, { apiKey, provider: providerConfig.provider,.. });
 * // After (clean and centralized):
 * const config = await getRAGProviderConfig({ userId, organizationId });
 * await generateEmbeddings(texts, { userId, organizationId }, config);
 * ```
 * @param context - User/org context for preference lookup
 * @returns Provider config with decrypted API key ready for RAG operations
 * @throws AIProviderNotConfiguredError if the tenant configured no AI provider
 */
export async function getRAGProviderConfig(
	context: AIOperationContext,
): Promise<RAGProviderConfig> {
	// Get the full provider config directly (includes enabledProviders).
	// TENANT entry point: this resolver backs user-facing surfaces (the
	// assistant/CopilotKit route, the agent relay, the AI key exchange) that
	// build their own client instead of going through the instrumented model,
	// so it must refuse rather than reach the platform gateway key.
	return toRAGProviderConfig(
		await getAiProviderApiKey({
			userId: context.userId,
			organizationId: context.organizationId || undefined,
		}),
	);
}

/**
 * {@link getRAGProviderConfig} for the model {@link getAIModelWithMetadata}
 * just resolved: the raw key behind THAT model. For a caller that hands the
 * key to a client of its own (the AI key exchange, the agent config routes).
 *
 * Use the selected connection even when the model has a different provider
 * than the default. A plan-spent personal key is looked up by its pinned row.
 */
export async function getRAGProviderConfigForModel(
	context: AIOperationContext,
	metadata: Pick<AIModelMetadata, "configId" | "planSpentPersonalKey"> &
		Partial<Pick<AIModelMetadata, "provider" | "configSource">>,
): Promise<RAGProviderConfig> {
	if (!metadata.planSpentPersonalKey) {
		if (!metadata.provider || !metadata.configId) {
			const config = await getRAGProviderConfig(context);
			if (metadata.provider && metadata.provider !== config.provider) {
				throw new AIProviderNotConfiguredError(
					"The selected AI provider configuration changed during resolution.",
				);
			}
			return config;
		}
		const config = await getAiProviderApiKeyByProvider({
			userId: context.userId,
			organizationId:
				metadata.configSource === "user"
					? undefined
					: context.organizationId,
			provider: metadata.provider,
		});
		if (
			config.configId !== metadata.configId ||
			config.provider !== metadata.provider
		) {
			throw new AIProviderNotConfiguredError(
				"The selected AI provider configuration changed during resolution.",
			);
		}
		return toRAGProviderConfig(config);
	}
	const personal = metadata.configId
		? await getPlanSpentPersonalProviderConfig({
				userId: context.userId,
				configId: metadata.configId,
			})
		: null;
	if (!personal) {
		throw new AIProviderNotConfiguredError(
			"Your personal key for when the ChatGPT plan is spent is no longer available. Check Settings → AI Providers → Personal.",
		);
	}
	return toRAGProviderConfig(personal);
}

/**
 * GET PROVIDER CONFIG FOR RAG OPERATIONS — BACKGROUND / SYSTEM work.
 *
 * Identical to {@link getRAGProviderConfig} except for the last rung of key
 * resolution: this one goes through `getSystemAiProviderApiKey`, so when the
 * tenant configured nothing it still resolves the deployment's own gateway key
 * (when one is set and the gateway is enabled).
 *
 * Use it ONLY where nobody is waiting on the response — the temporal
 * activities behind document processing, context and wizard embedding,
 * connector sync, tool ingestion, orchestrator memory and the workflows that
 * drive them. Anything a person triggered and is waiting on — an API route
 * under the web app, an oRPC procedure, an MCP sampling request — must use
 * {@link getRAGProviderConfig} instead, which cannot reach the platform key at
 * all.
 *
 * DO NOT reunite these behind a boolean flag. Twenty-eight call sites reach
 * this pair; a flag makes every one of them restate a policy judgement that a
 * typo can invert, and it is the kind of argument that gets copied from a
 * neighbouring call. Two functions cannot be passed the wrong way round.
 *
 * Note the shape difference that made the old single-function fallback
 * invisible: `getSystemAiProviderApiKey`'s platform branch hands back a real,
 * working key but leaves `source` null, while the organization and personal
 * branches stamp a source. Callers asking "did the tenant configure this?"
 * read `source`, so a platform-served request looked unconfigured while still
 * being served — and here that null is additionally coalesced to `"user"` on
 * the way out, which is why nothing downstream ever noticed. That coalesce is
 * preserved deliberately: background callers behave exactly as they did before
 * the split.
 *
 * @param context - User/org context for preference lookup
 * @returns Provider config with decrypted API key ready for RAG operations
 * @throws AIProviderNotConfiguredError if neither the tenant nor the
 *   deployment has a usable provider credential
 */
export async function getSystemRAGProviderConfig(
	context: AIOperationContext,
): Promise<RAGProviderConfig> {
	return toRAGProviderConfig(
		await getSystemAiProviderApiKey({
			userId: context.userId,
			organizationId: context.organizationId || undefined,
		}),
	);
}

/**
 * {@link getRAGProviderConfig} for a person's request that only EMBEDS — a
 * retrieval query, an upload being indexed. The tenant-facing twin of
 * {@link getSystemEmbeddingRAGProviderConfig}: the documents provider first, so
 * an organization whose only key is "embeddings only" (served by ChatGPT plans
 * for everything else) can still search and index; then the tenant's default,
 * never the platform key. Anything that also generates keeps
 * {@link getRAGProviderConfig}.
 */
export async function getEmbeddingRAGProviderConfig(
	context: AIOperationContext,
): Promise<RAGProviderConfig> {
	return resolveEmbeddingRAGProviderConfig(context, getRAGProviderConfig);
}

async function resolveEmbeddingRAGProviderConfig(
	context: AIOperationContext,
	getDefault: (context: AIOperationContext) => Promise<RAGProviderConfig>,
): Promise<RAGProviderConfig> {
	const localEmbeddings = getLocalEmbeddingsConfig();
	if (localEmbeddings) {
		return toLocalEmbeddingsRAGProviderConfig(localEmbeddings);
	}
	const documentsProvider = await getEmbeddingProviderConfig({
		userId: context.userId,
		organizationId: context.organizationId || undefined,
	});
	const resolved = hasProviderCredentials(documentsProvider)
		? await toRAGProviderConfig(documentsProvider)
		: await getDefault(context);
	assertEmbeddingCredential(Boolean(resolved.anthropicBearerSource));
	return resolved;
}

/**
 * {@link getSystemRAGProviderConfig} for background work that only EMBEDS.
 *
 * Consults the tenant's documents provider first, exactly as the embedding
 * model resolution does, so a tenant whose only key is "embeddings only" (never
 * the default, so invisible to the default-provider rungs) still passes the
 * gate. Anything that also generates must keep using
 * {@link getSystemRAGProviderConfig}: an embeddings-only key must never fund it.
 */
export async function getSystemEmbeddingRAGProviderConfig(
	context: AIOperationContext,
): Promise<RAGProviderConfig> {
	return resolveEmbeddingRAGProviderConfig(
		context,
		getSystemRAGProviderConfig,
	);
}
