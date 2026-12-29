import { ORPCError } from "@orpc/server";
import {
	DatabricksOAuthError,
	getDatabricksOAuthToken,
	resolveAzureDeploymentTarget,
} from "@repo/ai";
import {
	type AnthropicBearerSource,
	anthropicBearerFetch,
	getAnthropicFederatedToken,
} from "@repo/ai/lib/anthropic-federation";
import { type AIProvider, db } from "@repo/database";
import {
	ANTHROPIC_FEDERATION_UNAVAILABLE,
	getAnthropicFederationConfig,
} from "@repo/database/prisma/queries/anthropic-federation";
import { hasPermission, resolveOrgPermissions } from "@repo/permissions";
import { decryptApiKey } from "@repo/utils";
import {
	fetchAgentEndpoint,
	validateCustomProviderUrl,
} from "@repo/utils/agent-endpoint";
import { z } from "zod";
import { checkRateLimit } from "../../../../lib/rate-limit";
import {
	Permissions,
	requireInputOrgPermission,
	requirePermission,
	resolveOrganizationId,
	tenantProtectedProcedure,
} from "../../../../orpc/procedures";
import { requireOrgMembership } from "../../../organizations/lib/membership";
import {
	listDatabricksModels,
	validateDatabricksToken,
} from "../../lib/databricks";
import { refineProviderCredentials } from "../../lib/provider-credentials";
// Shared with `providers/upsert.ts` so the SSRF rules applied when TESTING a
// URL are identical to those applied when STORING one.
import { validateProviderUrl } from "../../lib/provider-url";

const AIProviderEnum = z.enum([
	"VERCEL_GATEWAY",
	"CLOUDFLARE_AI",
	"OPENROUTER",
	"AZURE_AI_FOUNDRY",
	"AWS_BEDROCK",
	"GOOGLE_VERTEX_AI",
	"DATABRICKS",
	"OPENAI_DIRECT",
	"ANTHROPIC_DIRECT",
	"GROQ",
	"TOGETHER_AI",
	"DEEPSEEK",
	"COHERE",
	"MISTRAL_AI",
	"FIREWORKS",
	"PERPLEXITY",
	"XAI",
	"CEREBRAS",
	"CUSTOM",
]);

type AIProviderType = z.infer<typeof AIProviderEnum>;

interface ConnectionTestResult {
	success: boolean;
	message: string;
	latencyMs?: number;
	models?: string[];
	error?: string;
}

/**
 * Rate limit configuration for connection test endpoints
 * Stricter limits to prevent brute force and resource exhaustion
 */
const CONNECTION_TEST_RATE_LIMIT = {
	limit: 5, // 5 attempts
	windowMs: 60_000, // per minute
};

/**
 * Check rate limit for connection test endpoints
 * Prevents brute force and resource exhaustion attacks
 */
async function checkConnectionTestRateLimit(
	userId: string,
): Promise<{ allowed: boolean; resetInSeconds?: number; statusCode?: number }> {
	const key = `test-connection:${userId}`;
	const result = await checkRateLimit(
		key,
		CONNECTION_TEST_RATE_LIMIT.limit,
		CONNECTION_TEST_RATE_LIMIT.windowMs,
	);
	return {
		allowed: result.allowed,
		resetInSeconds: result.resetInSeconds,
		statusCode: result.statusCode,
	};
}

/**
 * Test connection for OpenAI-compatible providers (OpenAI, Groq, Together, etc.)
 */
async function testOpenAICompatible(
	apiKey: string,
	baseUrl: string,
	providerName: string,
	requestFn: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<ConnectionTestResult> {
	const start = Date.now();
	try {
		const response = await requestFn(`${baseUrl}/models`, {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(10000), // 10 second timeout
		});

		if (response.status === 401) {
			return {
				success: false,
				message: "Connection failed: Invalid credentials",
			};
		}

		if (response.status === 403) {
			return {
				success: false,
				message: "Connection failed: Insufficient permissions",
			};
		}

		if (!response.ok) {
			return {
				success: false,
				message: "Connection failed: Provider returned an error",
			};
		}

		const data = (await response.json()) as {
			data?: Array<{ id: string }>;
		};
		const models = data.data?.map((m) => m.id).slice(0, 20);

		return {
			success: true,
			message: `Connected to ${providerName} successfully`,
			latencyMs: Date.now() - start,
			models,
		};
	} catch (error) {
		// Generic error message to prevent information disclosure
		return {
			success: false,
			message: "Connection test failed",
			error:
				error instanceof Error && error.name === "TimeoutError"
					? "Request timed out"
					: undefined,
		};
	}
}

/**
 * Test Anthropic connection
 */
async function testAnthropic(
	apiKey: string,
	bearerSource?: AnthropicBearerSource,
): Promise<ConnectionTestResult> {
	const start = Date.now();
	try {
		// Exercise the Messages API with the selected credential.
		const send = bearerSource ? anthropicBearerFetch(bearerSource) : fetch;
		const response = await send("https://api.anthropic.com/v1/messages", {
			method: "POST",
			headers: {
				...(!bearerSource && { "x-api-key": apiKey }),
				// The key probe keeps its historical header: Anthropic rejects it
				// with a 400 after authenticating, which that probe counts as
				// success. The federated probe needs a 200, so it sends a valid one.
				"anthropic-version": bearerSource ? "2023-06-01" : "2024-01-01",
				"content-type": "application/json",
			},
			body: JSON.stringify({
				model: bearerSource
					? "claude-haiku-4-5-20251001"
					: "claude-3-5-haiku-latest",
				max_tokens: 1,
				messages: [{ role: "user", content: "." }],
			}),
			signal: AbortSignal.timeout(10000), // 10 second timeout
		});

		if (response.status === 401) {
			return {
				success: false,
				message: "Connection failed: Invalid credentials",
			};
		}

		// Preserve the legacy key probe’s 400 handling. For federation, verify
		// that the workspace token can run a model.
		if (
			response.status === 200 ||
			(!bearerSource && response.status === 400)
		) {
			return {
				success: true,
				message: "Connected to Anthropic successfully",
				latencyMs: Date.now() - start,
				models: bearerSource
					? ["claude-haiku-4-5-20251001"]
					: [
							"claude-3-5-sonnet-latest",
							"claude-3-5-haiku-latest",
							"claude-3-opus-latest",
						],
			};
		}

		return {
			success: false,
			message: "Connection failed: Provider returned an error",
		};
	} catch (error) {
		return {
			success: false,
			message: "Connection test failed",
			error:
				error instanceof Error && error.name === "TimeoutError"
					? "Request timed out"
					: undefined,
		};
	}
}

/**
 * Test Vercel AI Gateway connection
 */
async function testVercelGateway(
	apiKey: string,
): Promise<ConnectionTestResult> {
	const start = Date.now();
	try {
		// Vercel AI Gateway uses OpenAI-compatible endpoint
		const response = await fetch("https://ai-gateway.vercel.sh/v1/models", {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(10000), // 10 second timeout
		});

		if (response.status === 401 || response.status === 403) {
			return {
				success: false,
				message: "Connection failed: Invalid credentials",
			};
		}

		if (response.ok) {
			return {
				success: true,
				message: "Connected to Vercel AI Gateway successfully",
				latencyMs: Date.now() - start,
			};
		}

		// Gateway might return different status, check key format as fallback
		return {
			success: apiKey.startsWith("vck_"),
			message: apiKey.startsWith("vck_")
				? "Vercel AI Gateway key format is valid"
				: "Connection failed: Invalid key format",
		};
	} catch (error) {
		// Gateway might not have models endpoint, validate key format
		return {
			success: apiKey.startsWith("vck_"),
			message: apiKey.startsWith("vck_")
				? "Vercel AI Gateway key format is valid"
				: "Connection failed: Invalid key format",
			error:
				error instanceof Error && error.name === "TimeoutError"
					? "Request timed out"
					: undefined,
		};
	}
}

/**
 * Test xAI (Grok) connection
 */
async function testXAI(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(apiKey, "https://api.x.ai/v1", "xAI");
}

/**
 * Test Cerebras connection
 */
async function testCerebras(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(
		apiKey,
		"https://api.cerebras.ai/v1",
		"Cerebras",
	);
}

/**
 * Test Cloudflare AI Gateway connection
 * Note: Cloudflare requires a custom baseUrl for each account
 */
async function testCloudflareGateway(
	apiKey: string,
	baseUrl?: string,
): Promise<ConnectionTestResult> {
	if (!baseUrl) {
		return {
			success: false,
			message:
				"Cloudflare AI Gateway requires a custom base URL. Please configure your gateway URL in the format: https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/openai",
		};
	}
	return testOpenAICompatible(apiKey, baseUrl, "Cloudflare AI Gateway");
}

/**
 * Test DeepSeek connection
 */
async function testDeepSeek(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(
		apiKey,
		"https://api.deepseek.com/v1",
		"DeepSeek",
	);
}

/**
 * Test Mistral AI connection
 */
async function testMistral(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(
		apiKey,
		"https://api.mistral.ai/v1",
		"Mistral AI",
	);
}

/**
 * Test Fireworks connection
 */
async function testFireworks(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(
		apiKey,
		"https://api.fireworks.ai/inference/v1",
		"Fireworks",
	);
}

/**
 * Test Perplexity connection
 */
async function testPerplexity(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(
		apiKey,
		"https://api.perplexity.ai",
		"Perplexity",
	);
}

/**
 * Test Cohere connection
 */
async function testCohere(apiKey: string): Promise<ConnectionTestResult> {
	const start = Date.now();
	try {
		const response = await fetch("https://api.cohere.ai/v1/models", {
			headers: { Authorization: `Bearer ${apiKey}` },
			signal: AbortSignal.timeout(10000), // 10 second timeout
		});

		if (response.status === 401) {
			return {
				success: false,
				message: "Connection failed: Invalid credentials",
			};
		}

		if (!response.ok) {
			return {
				success: false,
				message: "Connection failed: Provider returned an error",
			};
		}

		const data = (await response.json()) as {
			models?: Array<{ name: string }>;
		};
		const models = data.models?.map((m) => m.name).slice(0, 20);

		return {
			success: true,
			message: "Connected to Cohere successfully",
			latencyMs: Date.now() - start,
			models,
		};
	} catch (error) {
		return {
			success: false,
			message: "Connection test failed",
			error:
				error instanceof Error && error.name === "TimeoutError"
					? "Request timed out"
					: undefined,
		};
	}
}

/**
 * Test OpenRouter connection
 */
async function testOpenRouter(apiKey: string): Promise<ConnectionTestResult> {
	return testOpenAICompatible(
		apiKey,
		"https://openrouter.ai/api/v1",
		"OpenRouter",
	);
}

interface AzureErrorBody {
	code?: string;
	message?: string;
	param?: string;
}

// Azure answers a chat request to a non-chat deployment (embeddings, image)
// with a 400 whose body carries only this message and no `code`.
const AZURE_OPERATION_UNSUPPORTED = /operation is unsupported/i;

const AZURE_MODEL_RAN_MESSAGE =
	/max_(?:completion_)?tokens|output limit|token limit/i;

/**
 * True when a 400 error means the deployment processed the probe: the
 * one-token cap was hit, or the deployment does not accept the sampling
 * parameter the probe sent.
 */
function azureErrorShowsModelRan(error: AzureErrorBody | undefined): boolean {
	if (!error) {
		return false;
	}
	return (
		error.code === "unsupported_parameter" ||
		error.code === "unsupported_value" ||
		error.param === "max_completion_tokens" ||
		AZURE_MODEL_RAN_MESSAGE.test(error.message ?? "")
	);
}

/**
 * Test Azure AI Foundry (Azure OpenAI) connection.
 *
 * Probes the configured deployment with the same chat request every in-app
 * Azure call makes (URL, body `model` and `api-version` come from
 * `resolveAzureDeploymentTarget`, shared with the model factory), capped at
 * one output token. The previous probe asked Azure to list deployments, which
 * current Azure AI Foundry resources do not answer, so a working key and
 * deployment failed the test. Both endpoint shapes route chat requests by
 * deployment name, so it is required.
 */
async function testAzureAIFoundry(
	apiKey: string,
	baseUrl?: string,
	deploymentName?: string,
): Promise<ConnectionTestResult> {
	if (!baseUrl) {
		return {
			success: false,
			message:
				"Azure AI Foundry requires a base URL. Please provide your Azure OpenAI resource endpoint (e.g., https://{resource-name}.openai.azure.com)",
		};
	}

	const deployment = deploymentName?.trim();
	if (!deployment) {
		return {
			success: false,
			message:
				"Azure AI Foundry requires a deployment name. Enter the name you gave the model deployment in Azure AI Foundry.",
		};
	}

	const start = Date.now();
	try {
		const target = resolveAzureDeploymentTarget(baseUrl, deployment);
		const chatUrl = target.apiVersion
			? `${target.baseURL}/chat/completions?api-version=${target.apiVersion}`
			: `${target.baseURL}/chat/completions`;
		const response = await fetch(chatUrl, {
			method: "POST",
			headers: {
				"api-key": apiKey,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				...(target.model ? { model: target.model } : {}),
				messages: [{ role: "user", content: "." }],
				max_completion_tokens: 1,
			}),
			redirect: "error",
			signal: AbortSignal.timeout(10000), // 10 second timeout
		});

		if (response.status === 401) {
			return {
				success: false,
				message: "Connection failed: Invalid credentials",
			};
		}

		if (response.status === 403) {
			return {
				success: false,
				message: "Connection failed: Insufficient permissions",
			};
		}

		if (response.status === 404) {
			return {
				success: false,
				message: `Connection failed: Azure found no deployment named "${deployment}" at this endpoint. Check the deployment name, and that the URL is your resource endpoint (e.g., https://{resource-name}.openai.azure.com) or your project's /openai/v1 endpoint (e.g., https://{resource-name}.services.ai.azure.com/api/projects/{project-name}/openai/v1).`,
			};
		}

		if (response.status === 429) {
			return {
				success: false,
				message:
					"Connection failed: Azure is rate-limiting this deployment. Try again shortly.",
			};
		}

		if (response.status === 400) {
			// A 400 proves the deployment ran only when Azure's error says so: the
			// one-token cap was too small for a reasoning model, or an older
			// deployment (gpt-35-turbo, gpt-4) rejected `max_completion_tokens`.
			// Any other 400 (wrong URL shape, malformed request) means the
			// request never reached the model, so it fails with Azure's message.
			const body = (await response.json().catch(() => null)) as {
				error?: AzureErrorBody;
			} | null;
			const azureError = body?.error;
			if (
				azureError?.code === "OperationNotSupported" ||
				AZURE_OPERATION_UNSUPPORTED.test(azureError?.message ?? "")
			) {
				return {
					success: false,
					message: `Connection failed: The deployment "${deployment}" does not support chat completions. Choose a chat model deployment.`,
				};
			}
			if (!azureErrorShowsModelRan(azureError)) {
				return {
					success: false,
					message: azureError?.message
						? `Connection failed: Azure rejected the request: ${azureError.message}`
						: "Connection failed: Azure rejected the request",
				};
			}
		} else if (!response.ok) {
			return {
				success: false,
				message: "Connection failed: Provider returned an error",
			};
		}

		return {
			success: true,
			message: "Connected to Azure AI Foundry successfully",
			latencyMs: Date.now() - start,
		};
	} catch (error) {
		// Azure answered with a redirect, which is never followed: replaying the
		// request would forward the API key to the redirect target.
		if (
			error instanceof TypeError &&
			error.cause instanceof Error &&
			/redirect/i.test(error.cause.message)
		) {
			return {
				success: false,
				message:
					"Connection failed: Azure redirected the request. Use your resource endpoint or project endpoint URL exactly as shown in Azure AI Foundry.",
			};
		}
		// Check if it's a network error (invalid URL)
		if (error instanceof TypeError && error.message.includes("fetch")) {
			return {
				success: false,
				message:
					"Connection failed: Could not connect to Azure. Please verify your resource endpoint URL.",
				error: error.message,
			};
		}
		return {
			success: false,
			message: "Connection test failed",
			error:
				error instanceof Error && error.name === "TimeoutError"
					? "Request timed out"
					: error instanceof Error
						? error.message
						: undefined,
		};
	}
}

/**
 * Get the test function for a provider
 */
async function testDatabricks(
	apiKey: string,
	baseUrl?: string,
): Promise<ConnectionTestResult> {
	if (!baseUrl) {
		return {
			success: false,
			message:
				"Databricks requires a workspace URL (e.g., https://{workspace-id}.cloud.databricks.com)",
		};
	}

	const start = Date.now();

	// Best-effort model listing — this also confirms the credential when it
	// succeeds, and surfaces the available model/endpoint names.
	const list = await listDatabricksModels(baseUrl, apiKey);
	if (list.ok) {
		return {
			success: true,
			message: "Connected to Databricks successfully",
			latencyMs: Date.now() - start,
			models: list.models.slice(0, 20),
		};
	}
	if (list.status === 401) {
		return {
			success: false,
			message: "Connection failed: Invalid credentials",
		};
	}

	// Listing failed for another reason — e.g. the token can query models but
	// not list them, or the configured Unity AI Gateway base exposes no /models
	// route. Fall back to a least-privilege identity check so a valid,
	// inference-capable token still connects rather than false-failing on a 403.
	const auth = await validateDatabricksToken(baseUrl, apiKey);
	if (auth.ok) {
		return {
			success: true,
			message:
				"Connected to Databricks (token valid; could not list models — enter model/endpoint names manually in AI Models)",
			latencyMs: Date.now() - start,
		};
	}
	return {
		success: false,
		message: `Connection failed: ${auth.message}`,
	};
}

/**
 * Exchange a Databricks service principal for a workspace access token so the
 * normal `testDatabricks` checks can run against it.
 *
 * Returns a FAILED `ConnectionTestResult` rather than throwing when the
 * exchange itself fails, so the user can tell "your client ID/secret is wrong"
 * apart from "the workspace rejected an otherwise valid token" — the two have
 * completely different fixes.
 */
async function exchangeServicePrincipalForToken(
	baseUrl: string | undefined,
	clientId: string,
	clientSecret: string,
): Promise<{ token: string } | { failure: ConnectionTestResult }> {
	if (!baseUrl) {
		return {
			failure: {
				success: false,
				message:
					"Databricks service-principal authentication requires a workspace URL (e.g., https://{workspace-id}.cloud.databricks.com)",
			},
		};
	}

	try {
		return {
			token: await getDatabricksOAuthToken(
				baseUrl,
				clientId,
				clientSecret,
			),
		};
	} catch (error) {
		return {
			failure: {
				success: false,
				message:
					"Service principal authentication failed. Check the client ID and client secret, and that the service principal has access to this workspace.",
				error:
					error instanceof DatabricksOAuthError ||
					error instanceof Error
						? error.message
						: undefined,
			},
		};
	}
}

function getProviderTester(
	provider: AIProviderType,
): (
	apiKey: string,
	config?: Record<string, unknown>,
) => Promise<ConnectionTestResult> {
	switch (provider) {
		case "OPENAI_DIRECT":
			return (apiKey) =>
				testOpenAICompatible(
					apiKey,
					"https://api.openai.com/v1",
					"OpenAI",
				);
		case "GROQ":
			return (apiKey) =>
				testOpenAICompatible(
					apiKey,
					"https://api.groq.com/openai/v1",
					"Groq",
				);
		case "TOGETHER_AI":
			return (apiKey) =>
				testOpenAICompatible(
					apiKey,
					"https://api.together.xyz/v1",
					"Together AI",
				);
		case "ANTHROPIC_DIRECT":
			return (apiKey) => testAnthropic(apiKey);
		case "VERCEL_GATEWAY":
			return testVercelGateway;
		case "DEEPSEEK":
			return testDeepSeek;
		case "MISTRAL_AI":
			return testMistral;
		case "FIREWORKS":
			return testFireworks;
		case "PERPLEXITY":
			return testPerplexity;
		case "COHERE":
			return testCohere;
		case "OPENROUTER":
			return testOpenRouter;
		case "CLOUDFLARE_AI":
			return (apiKey, config) =>
				testCloudflareGateway(
					apiKey,
					config?.baseUrl as string | undefined,
				);
		case "XAI":
			return testXAI;
		case "CEREBRAS":
			return testCerebras;
		case "AZURE_AI_FOUNDRY":
			return (apiKey, config) =>
				testAzureAIFoundry(
					apiKey,
					config?.baseUrl as string | undefined,
					config?.deploymentName as string | undefined,
				);
		case "DATABRICKS":
			return (apiKey, config) =>
				testDatabricks(apiKey, config?.baseUrl as string | undefined);
		case "CUSTOM":
			return async (apiKey, config) => {
				const rawBaseUrl = (
					config?.baseUrl as string | undefined
				)?.trim();
				if (!rawBaseUrl) {
					return {
						success: false,
						message:
							"OpenAI-Compatible Endpoint requires an endpoint base URL",
					};
				}
				const urlError = validateCustomProviderUrl(rawBaseUrl);
				if (urlError) {
					return {
						success: false,
						message: urlError,
					};
				}
				const model =
					typeof config?.deploymentName === "string"
						? config.deploymentName.trim()
						: "";
				const endpoint = rawBaseUrl.replace(/\/+$/, "");
				if (model) {
					// A model list can contain embeddings, unavailable tags, and reasoning-only
					// responses. Only a visible chat response verifies a pinned chat model.
					const start = Date.now();
					try {
						const reply = await fetchAgentEndpoint(
							`${endpoint}/chat/completions`,
							{
								method: "POST",
								headers: {
									"Content-Type": "application/json",
									Authorization: `Bearer ${apiKey}`,
								},
								body: JSON.stringify({
									model,
									messages: [
										{
											role: "user",
											content: "Reply with just OK.",
										},
									],
									stream: false,
									max_tokens: 256,
								}),
								signal: AbortSignal.timeout(45000),
							},
						);
						if (!reply.ok) {
							return {
								success: false,
								message:
									reply.status === 401 || reply.status === 403
										? "Check the endpoint credentials."
										: "The endpoint rejected the chat request. Check the model ID and chat support.",
							};
						}
						const body = (await reply.json()) as {
							choices?: Array<{
								message?: { content?: unknown };
							}>;
						};
						const text = body?.choices?.[0]?.message?.content;
						if (typeof text !== "string" || !text.trim()) {
							return {
								success: false,
								message:
									"The model returned no visible text in the short test. Try another chat model.",
							};
						}
						return {
							success: true,
							message:
								"The selected model replied to a chat request.",
							latencyMs: Date.now() - start,
						};
					} catch {
						return {
							success: false,
							message:
								"The chat test failed. Check that Fabric can reach the server and the model is loaded.",
						};
					}
				}
				return await testOpenAICompatible(
					apiKey,
					rawBaseUrl.replace(/\/+$/, ""),
					"OpenAI-Compatible Endpoint",
					fetchAgentEndpoint,
				);
			};
		case "AWS_BEDROCK":
		case "GOOGLE_VERTEX_AI":
			return async () => ({
				success: false,
				message: `${provider} connection testing not yet implemented`,
			});
		default:
			return async () => ({
				success: false,
				message: `Unknown provider: ${provider}`,
			});
	}
}

export const testProviderConnectionProcedure = tenantProtectedProcedure
	.use(requirePermission(Permissions.ORG_AI_CONFIG_READ))
	.route({
		method: "POST",
		path: "/ai-config/providers/test",
		tags: ["AI Config"],
		summary: "Test AI provider connection",
		description:
			"Test if an AI provider API key is valid and the connection works",
	})
	.input(
		z
			.object({
				provider: AIProviderEnum,
				// Optional so a Databricks service principal can be tested
				// instead; the superRefine below requires one of the two.
				authMode: z.literal("federated").optional(),
				apiKey: z.string().min(1).optional(),
				clientId: z.string().min(1).optional(),
				clientSecret: z.string().min(1).optional(),
				baseUrl: z.string().url().optional(),
				// Azure AI Foundry only: the deployment the test probes. The
				// same value `upsert` saves, so the test exercises what is saved.
				deploymentName: z.string().optional(),
				organizationId: z.string().nullable().optional(),
				config: z.record(z.string(), z.unknown()).optional(),
			})
			.superRefine((input, ctx) => {
				// Identical rules to `upsert` — including rejecting BOTH modes
				// at once, which previously slipped through here and silently
				// tested only the PAT, greenlighting an unverified credential.
				refineProviderCredentials(
					input,
					ctx,
					input.provider === "DATABRICKS",
					input.provider,
				);
			}),
	)
	.output(
		z.object({
			success: z.boolean(),
			message: z.string(),
			latencyMs: z.number().optional(),
			models: z.array(z.string()).optional(),
			error: z.string().optional(),
		}),
	)
	.handler(async ({ input, context }) => {
		if (
			input.organizationId !== null &&
			context.tenantContext &&
			context.tenantContext.type === "organization" &&
			(input.provider === "CUSTOM" || Boolean(input.baseUrl))
		) {
			const granted = resolveOrgPermissions(
				context.activeOrganizationRole,
			);
			if (!hasPermission(granted, Permissions.ORG_AI_CONFIG_EDIT)) {
				throw new ORPCError("FORBIDDEN", {
					message: `Missing required permission: ${Permissions.ORG_AI_CONFIG_EDIT}`,
				});
			}
		}

		// Check rate limit before processing
		const rateLimitResult = await checkConnectionTestRateLimit(
			context.user.id,
		);
		if (!rateLimitResult.allowed) {
			if (rateLimitResult.statusCode === 503) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: "Rate limit service temporarily unavailable",
				});
			}
			throw new ORPCError("TOO_MANY_REQUESTS", {
				message: `Too many connection test attempts. Please try again in ${rateLimitResult.resetInSeconds} seconds.`,
			});
		}

		if (input.authMode === "federated") {
			const organizationId = resolveOrganizationId(
				input.organizationId,
				context.session,
			);
			if (
				input.organizationId === null ||
				!organizationId ||
				!getAnthropicFederationConfig(organizationId)
			) {
				return {
					success: false,
					message: ANTHROPIC_FEDERATION_UNAVAILABLE,
				};
			}
			const membership = await requireOrgMembership(
				context.user.id,
				organizationId,
				["owner", "admin"],
			);
			if (!membership) {
				throw new ORPCError("FORBIDDEN", {
					message:
						"Only organization admins can test Anthropic federation.",
				});
			}
			return testAnthropic("", () =>
				getAnthropicFederatedToken(organizationId),
			);
		}

		// Validate baseUrl if provided (SSRF protection)
		if (input.baseUrl) {
			const urlValidation = validateProviderUrl(
				input.baseUrl,
				input.provider,
			);
			if (!urlValidation.valid) {
				return {
					success: false,
					message: urlValidation.error || "Invalid URL",
				};
			}
		}

		// Service-principal mode: mint a workspace access token first, then run
		// the ordinary provider checks against it. A failed exchange returns
		// its own distinct message rather than a generic connection failure.
		let bearerToken = input.apiKey;
		if (!bearerToken && input.clientId && input.clientSecret) {
			const exchanged = await exchangeServicePrincipalForToken(
				input.baseUrl,
				input.clientId,
				input.clientSecret,
			);
			if ("failure" in exchanged) {
				return exchanged.failure;
			}
			bearerToken = exchanged.token;
		}

		if (!bearerToken) {
			return {
				success: false,
				message: "No credentials supplied to test",
			};
		}

		const tester = getProviderTester(input.provider);

		try {
			// Merge baseUrl (and Azure's deployment name) into config for
			// providers that need them
			const configWithBaseUrl = {
				...input.config,
				baseUrl: input.baseUrl,
				...(input.deploymentName !== undefined && {
					deploymentName: input.deploymentName,
				}),
			};
			const result = await tester(bearerToken, configWithBaseUrl);
			return result;
		} catch (_error) {
			throw new ORPCError("INTERNAL_SERVER_ERROR", {
				message: "Failed to test provider connection",
			});
		}
	});

/**
 * Test a saved/configured provider connection
 * Uses the stored encrypted API key to test the connection
 */
export const testSavedProviderConnectionProcedure = tenantProtectedProcedure
	.use(requireInputOrgPermission(Permissions.ORG_AI_CONFIG_READ))
	.route({
		method: "POST",
		path: "/ai-config/providers/test-saved",
		tags: ["AI Config"],
		summary: "Test saved AI provider connection",
		description:
			"Test if a saved AI provider configuration is still valid and working",
	})
	.input(
		z.object({
			provider: AIProviderEnum,
			organizationId: z.string().nullable().optional(),
		}),
	)
	.output(
		z.object({
			success: z.boolean(),
			message: z.string(),
			latencyMs: z.number().optional(),
			models: z.array(z.string()).optional(),
			error: z.string().optional(),
		}),
	)
	.handler(async ({ input, context: { user, session } }) => {
		// Check rate limit before processing
		const rateLimitResult = await checkConnectionTestRateLimit(user.id);
		if (!rateLimitResult.allowed) {
			if (rateLimitResult.statusCode === 503) {
				throw new ORPCError("SERVICE_UNAVAILABLE", {
					message: "Rate limit service temporarily unavailable",
				});
			}
			throw new ORPCError("TOO_MANY_REQUESTS", {
				message: `Too many connection test attempts. Please try again in ${rateLimitResult.resetInSeconds} seconds.`,
			});
		}

		const organizationId = resolveOrganizationId(
			input.organizationId,
			session,
		);
		const provider = input.provider as AIProvider;

		// Get the saved provider config
		let config: {
			provider: string;
			organizationId?: string;
			encryptedApiKey: string | null;
			clientId: string | null;
			encryptedClientSecret: string | null;
			config: unknown;
		} | null = null;

		if (organizationId) {
			config = await db.cloudProviderConfig.findUnique({
				where: {
					organizationId_provider: {
						organizationId,
						provider,
					},
				},
			});
		} else {
			config = await db.userCloudProviderConfig.findUnique({
				where: {
					userId_provider: {
						userId: user.id,
						provider,
					},
				},
			});
		}

		if (!config) {
			return {
				success: false,
				message: `Provider ${provider} is not configured`,
			};
		}

		const configData = (config.config as Record<string, unknown>) || {};
		if (configData.authMode === "federated") {
			const recordOrganizationId = config.organizationId;
			if (
				config.provider !== "ANTHROPIC_DIRECT" ||
				!recordOrganizationId ||
				!getAnthropicFederationConfig(recordOrganizationId)
			) {
				return {
					success: false,
					message: ANTHROPIC_FEDERATION_UNAVAILABLE,
				};
			}
			return testAnthropic("", () =>
				getAnthropicFederatedToken(recordOrganizationId),
			);
		}
		// Check both new encryptedApiKey column and legacy config.apiKey for backward compatibility
		const encryptedApiKey =
			config.encryptedApiKey || (configData.apiKey as string | undefined);
		// A service-principal config has no stored API key — it mints one.
		const hasServicePrincipal = !!(
			config.clientId && config.encryptedClientSecret
		);

		if (!encryptedApiKey && !hasServicePrincipal) {
			return {
				success: false,
				message: `No credentials found for provider ${provider}`,
			};
		}

		// Validate baseUrl if present (SSRF protection)
		const baseUrl = configData.baseUrl as string | undefined;
		if (baseUrl) {
			const urlValidation = validateProviderUrl(baseUrl, input.provider);
			if (!urlValidation.valid) {
				return {
					success: false,
					message:
						urlValidation.error ||
						"Invalid provider URL configuration",
				};
			}
		}

		// Resolve the bearer token: decrypt the stored key, or exchange the
		// stored service principal for a workspace access token.
		let apiKey: string;
		if (encryptedApiKey) {
			try {
				apiKey = decryptApiKey(encryptedApiKey);
			} catch (error) {
				return {
					success: false,
					message:
						"Failed to decrypt API key. Please reconfigure the provider.",
					error:
						error instanceof Error
							? error.message
							: "Decryption failed",
				};
			}
		} else {
			let clientSecret: string;
			try {
				clientSecret = decryptApiKey(
					config.encryptedClientSecret as string,
				);
			} catch (error) {
				return {
					success: false,
					message:
						"Failed to decrypt the service principal secret. Please reconfigure the provider.",
					error:
						error instanceof Error
							? error.message
							: "Decryption failed",
				};
			}

			const exchanged = await exchangeServicePrincipalForToken(
				baseUrl,
				config.clientId as string,
				clientSecret,
			);
			if ("failure" in exchanged) {
				return exchanged.failure;
			}
			apiKey = exchanged.token;
		}

		// Get the tester for this provider
		const tester = getProviderTester(input.provider);

		try {
			const testConfig = {
				baseUrl: configData.baseUrl as string | undefined,
				deploymentName: configData.deploymentName as string | undefined,
			};
			const result = await tester(apiKey, testConfig);
			return result;
		} catch (error) {
			return {
				success: false,
				message: "Failed to test provider connection",
				error: error instanceof Error ? error.message : "Unknown error",
			};
		}
	});
