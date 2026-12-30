export const runtime = "nodejs";

import { createHash, randomUUID } from "node:crypto";
import { type McpSession, UpstashSessionStore } from "@fabricorg/mcp-server";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	CallToolRequestSchema,
	CompleteRequestSchema,
	CreateMessageResultSchema,
	ElicitResultSchema,
	ErrorCode,
	GetPromptRequestSchema,
	isInitializeRequest,
	type JSONRPCMessage,
	JSONRPCMessageSchema,
	ListPromptsRequestSchema,
	ListResourcesRequestSchema,
	ListResourceTemplatesRequestSchema,
	ListToolsRequestSchema,
	McpError,
	ReadResourceRequestSchema,
	SubscribeRequestSchema,
	UnsubscribeRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { verifyUserApiKey } from "@repo/api/modules/users/procedures/api-keys";
import { auth } from "@repo/auth";
import { gatewayAuthenticateHeader } from "@repo/auth/lib/oauth-scopes";
import { isOrganizationLive } from "@repo/database";
import { automationTemplateScope } from "@repo/database/prisma/queries/lib/automation-template-scope";
import {
	type BrowserAutomationInput,
	type BrowserRagIngestionInput,
	getTemporalClient,
	type HybridExecutionInput,
	type TemplateExecutionInput,
} from "@repo/temporal";
import { getBaseUrl } from "@repo/utils";
import {
	type McpWorkflowAiRouting,
	mcpWorkflowAiRouting,
} from "@saas/mcp/lib/gateway/workflow-ai-routing";
import {
	type McpKeyIdentity,
	recordCliReach,
	toOAuthClientIdentity,
	toOrganizationKeyIdentity,
	toUserKeyIdentity,
} from "@saas/mcp/lib/record-cli-reach";
import { recordOrganizationRefusal } from "@saas/mcp/lib/record-organization-refusal";
import type { NextRequest } from "next/server";
import { browserToolScope } from "../../modules/saas/mcp/lib/gateway/browser-tool-scope";
import {
	attachFabricMcpAppMeta,
	durableIdentityForGatewaySession,
	executeWithDurableEnvelope,
	FABRIC_MCP_APP_RESOURCES,
	FABRIC_TOOL_UI_RESOURCE_MAP,
	isDurableMcpToolRequest,
	isStatelessMcpRequest,
	platformToolPersistenceAllowed,
	readFabricMcpAppResource,
} from "../../modules/saas/mcp/lib/gateway/mcp-apps";
import {
	authorizePlatformToolCall,
	executeAuthorizedPlatformToolCall,
	executePlatformTool,
	PLATFORM_TOOL_DEFINITIONS,
	platformToolReplayAllowed,
} from "../../modules/saas/mcp/lib/gateway/platform-tools";
import {
	credentialSubject,
	scopeSatisfied,
	type ToolScope,
} from "../../modules/saas/mcp/lib/gateway/tool-scope";
import { crossProjectDraftToolVisible } from "../../modules/saas/mcp/lib/gateway/tools/cross-project-draft-policy";
import type {
	GatewayCredential,
	GatewaySession,
	GatewayToolDefinition,
} from "../../modules/saas/mcp/lib/gateway/types";

const SERVER_NAME = "fabric-mcp-server";
const SERVER_VERSION = "1.1.0";
const BROWSER_TASK_QUEUE = "workflow-builder";
const PUBLIC_SESSION_USER_ID = "__fabric_public_session__";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SUBSCRIPTIONS_KEY_PREFIX = "mcp:session-subscriptions:";

const PNG_BASE64 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WnR5i8AAAAASUVORK5CYII=";
const WAV_BASE64 =
	"UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";

interface AuthResult {
	userId: string;
	organizationId: string | null;
	userName: string;
	email: string;
	role: "user" | "admin";
	/** What proved this identity. See `GatewayCredential`. */
	credential: GatewayCredential;
	/**
	 * Scopes the presenting key was granted. A browser session gets `["*"]`:
	 * no key chose scopes, and the interactive checks that already govern the
	 * UI are not loosened by anything here.
	 */
	scopes: string[];
	/**
	 * Which key row proved this identity — kind plus persisted id.
	 *
	 * Populated by the two key branches and left ABSENT by the session and
	 * anonymous branches, which is what stops in-app browsing being recorded
	 * as a CLI connection (Fizzy #2457, R2).
	 *
	 * That is a CONVENTION those branches keep, not something the compiler
	 * checks. `AuthResult` is a flat interface and `credential` is a plain
	 * string union, so `{ credential: "session", keyIdentity:
	 * toUserKeyIdentity(id) }` type-checks today and would record a browser
	 * session as a CLI connection. What actually holds the line is the pair of
	 * connection-record suites — `__tests__/api/mcp-hosted-connection-record`
	 * for this host and `__tests__/api/mcp-connection-record` for the gateway —
	 * which assert that a session request writes nothing. The risk is not
	 * theoretical: building an identity is now a one-line call to a shared
	 * helper that anything can reach.
	 *
	 * KNOWN FOLLOW-UP, deliberately deferred: make `AuthResult` a discriminated
	 * union on `credential`, so the session variant cannot carry a key identity
	 * at all and the convention above becomes a compiler error instead of a
	 * test failure. It threads through this file and the gateway route, which is
	 * why it is a follow-up of its own rather than a passenger on the
	 * ordering fix below.
	 *
	 * `credential` alone could not carry the identity either way: every
	 * organization key would collapse into one record and revocation would stop
	 * meaning anything.
	 */
	keyIdentity?: McpKeyIdentity;
}

/**
 * Why a request that presented usable credentials still gets no session.
 *
 * All three are refusals of the same kind — the caller is known, and the
 * organization they would run in could not be settled — so they are reasons
 * inside one `refused` outcome rather than three outcomes of their own. That
 * shape is deliberate: every consumer already branches on
 * `status === "refused"` and returns, so a reason added here cannot be
 * silently unhandled by one of them, whereas a new *status* would be. Only
 * the response builder reads the reason, and it must handle each one.
 *
 * - `not_a_member` — the request named an organization; the caller does not
 *   belong to it. Nothing about retrying with the same key changes that.
 * - `ambiguous` — the request named nothing, and the caller belongs to
 *   several organizations. They have somewhere to go but have not said
 *   where, and naming one is a remedy they can actually apply, so the
 *   refusal has to point at it.
 * - `no_membership` — the request named nothing and the caller belongs to no
 *   organization at all. There is nowhere to resolve to, and no header they
 *   could send would create one.
 */
type OrganizationRefusal =
	| { reason: "not_a_member"; requestedOrganizationId: string }
	| { reason: "ambiguous_organization"; organizationIds: string[] }
	| { reason: "no_membership" }
	| { reason: "wrong_resource"; projectId?: string | null };

/**
 * What authenticating one request concluded. Three answers, not two.
 *
 * `anonymous` means no usable credentials were presented — this route serves
 * those as a public session, so it is a normal outcome rather than an error.
 * `refused` means credentials WERE presented and no organization could be
 * settled for them — see `OrganizationRefusal` for the three ways that
 * happens.
 *
 * The distinction has to survive as far as the request handlers. Both cases
 * used to be `null`, and every session path treats a null fresh result as "no
 * credentials this time, keep using the stored session" — so a refusal
 * expressed as absence would be answered by serving the caller the tenant
 * their session already carried.
 */
type AuthOutcome =
	| { status: "authenticated"; authResult: AuthResult }
	| { status: "anonymous" }
	| { status: "unauthenticated"; message: string }
	| { status: "wrong_resource"; message: string }
	| { status: "refused"; refusal: OrganizationRefusal };

const ANONYMOUS_AUTH: AuthOutcome = { status: "anonymous" };

function authenticatedAs(authResult: AuthResult): AuthOutcome {
	return { status: "authenticated", authResult };
}

/**
 * The authenticated identity, or `null` for a public session. Only safe to
 * call once a `refused` outcome has been handled — it deliberately collapses
 * `refused` into `null`, which is why every caller checks for the refusal
 * first and returns before reaching here.
 */
function authResultOf(outcome: AuthOutcome): AuthResult | null {
	return outcome.status === "authenticated" ? outcome.authResult : null;
}

interface RequestSession {
	server: Server;
	transport: WebStandardStreamableHTTPServerTransport;
	gatewaySession: GatewaySession | null;
	subscriptions: Set<string>;
	sessionId?: string;
	persistSubscriptions?: () => Promise<void>;
}

interface McpToolResult {
	content: Array<Record<string, unknown>>;
	isError?: boolean;
	structuredContent?: unknown;
}

interface DurableMcpSession {
	core: McpSession;
	subscriptions: string[];
}

interface McpRouteOptions {
	enableConformanceFixtures: boolean;
}

const fallbackSessions = new Map<string, McpSession>();
const fallbackSubscriptions = new Map<string, Set<string>>();
let sessionStore: UpstashSessionStore | null | undefined;
let subscriptionsRedis:
	| {
			smembers(key: string): Promise<string[]>;
			sadd(key: string, ...members: string[]): Promise<number>;
			del(key: string): Promise<number>;
			expire(key: string, seconds: number): Promise<number>;
	  }
	| null
	| undefined;

const CONFORMANCE_TOOL_DEFINITIONS: GatewayToolDefinition[] = [
	{
		name: "test_simple_text",
		description: "Returns simple text content for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_image_content",
		description: "Returns image content for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_audio_content",
		description: "Returns audio content for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_embedded_resource",
		description:
			"Returns embedded resource content for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_multiple_content_types",
		description:
			"Returns mixed text, image, and embedded resource content for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_tool_with_logging",
		description:
			"Sends logging notifications during tool execution for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_error_handling",
		description:
			"Returns a structured tool error for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_tool_with_progress",
		description:
			"Sends progress notifications during tool execution for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_sampling",
		description:
			"Requests client sampling during tool execution for MCP conformance testing.",
		inputSchema: {
			type: "object",
			properties: {
				prompt: { type: "string", description: "Prompt to sample" },
			},
			required: ["prompt"],
		},
	},
	{
		name: "test_elicitation",
		description:
			"Requests client elicitation during tool execution for MCP conformance testing.",
		inputSchema: {
			type: "object",
			properties: {
				message: {
					type: "string",
					description: "Prompt shown to the user",
				},
			},
			required: ["message"],
		},
	},
	{
		name: "test_elicitation_sep1034_defaults",
		description:
			"Exercises elicitation default values for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "test_elicitation_sep1330_enums",
		description:
			"Exercises elicitation enum schema variants for MCP conformance testing.",
		inputSchema: { type: "object", properties: {} },
	},
];

const BROWSER_TOOL_DEFINITIONS: GatewayToolDefinition[] = [
	{
		name: "run_browser_task",
		description:
			"Execute browser automation tasks on web pages. Supports clicking, typing, scrolling, screenshots, and content extraction.",
		inputSchema: {
			type: "object",
			properties: {
				url: { type: "string", description: "The URL to navigate to" },
				actions: {
					type: "array",
					description:
						"Browser actions to execute (click, type, select, wait, scroll, screenshot, extract, evaluate)",
					items: {
						type: "object",
						properties: {
							type: {
								type: "string",
								enum: [
									"navigate",
									"click",
									"type",
									"select",
									"wait",
									"scroll",
									"screenshot",
									"extract",
									"evaluate",
								],
							},
							selector: {
								type: "string",
								description: "CSS selector",
							},
							value: {
								type: "string",
								description: "Value to type or select",
							},
							timeout: {
								type: "number",
								description: "Timeout in ms",
							},
						},
						required: ["type"],
					},
				},
				extractors: {
					type: "array",
					description: "Content extractors to run after actions",
					items: {
						type: "object",
						properties: {
							name: { type: "string" },
							selector: { type: "string" },
							attribute: { type: "string" },
							multiple: { type: "boolean" },
							transform: {
								type: "string",
								enum: ["text", "html", "markdown"],
							},
						},
						required: ["name", "selector"],
					},
				},
				takeScreenshots: {
					type: "boolean",
					description: "Whether to take screenshots during execution",
				},
			},
			required: ["url"],
		},
	},
	{
		name: "run_hybrid_task",
		description:
			"Execute hybrid API/browser tasks with 5 execution modes: api-first, browser-first, api-only, browser-only, or parallel.",
		inputSchema: {
			type: "object",
			properties: {
				mode: {
					type: "string",
					enum: [
						"api-first",
						"browser-first",
						"api-only",
						"browser-only",
						"parallel",
					],
					description: "Execution mode",
				},
				steps: {
					type: "array",
					description: "Steps to execute",
					items: {
						type: "object",
						properties: {
							type: { type: "string", enum: ["api", "browser"] },
							name: { type: "string" },
							url: { type: "string" },
							method: {
								type: "string",
								enum: ["GET", "POST", "PUT", "DELETE", "PATCH"],
							},
							headers: { type: "object" },
							body: {},
							actions: {
								type: "array",
								items: {
									type: "object",
									properties: {
										type: {
											type: "string",
											enum: [
												"navigate",
												"click",
												"type",
												"select",
												"wait",
												"scroll",
												"screenshot",
												"extract",
												"evaluate",
											],
										},
										selector: { type: "string" },
										value: { type: "string" },
										timeout: { type: "number" },
									},
									required: ["type"],
								},
							},
							extractors: {
								type: "array",
								items: {
									type: "object",
									properties: {
										name: { type: "string" },
										selector: { type: "string" },
										attribute: { type: "string" },
										multiple: { type: "boolean" },
										transform: {
											type: "string",
											enum: ["text", "html", "markdown"],
										},
									},
									required: ["name", "selector"],
								},
							},
						},
						required: ["type", "url"],
					},
				},
				fallbackOnError: {
					type: "boolean",
					description:
						"Whether to fallback to an alternative method on error",
				},
				variables: {
					type: "object",
					description: "Variables for template substitution",
				},
			},
			required: ["mode", "steps"],
		},
	},
	{
		name: "execute_template",
		description:
			"Execute a saved automation template with parameter substitution. Templates are reusable browser automation workflows.",
		inputSchema: {
			type: "object",
			properties: {
				templateId: {
					type: "string",
					description: "ID of the saved automation template",
				},
				parameters: {
					type: "object",
					description:
						"Parameter values to substitute in the template",
				},
				takeScreenshots: {
					type: "boolean",
					description: "Whether to take screenshots during execution",
				},
			},
			required: ["templateId", "parameters"],
		},
	},
	{
		name: "list_templates",
		description:
			"List available automation templates. Templates can be filtered by category or tags.",
		inputSchema: {
			type: "object",
			properties: {
				category: {
					type: "string",
					description: "Filter templates by category",
				},
				tags: {
					type: "array",
					items: { type: "string" },
					description: "Filter templates by tags",
				},
			},
		},
	},
	{
		name: "extract_web_content",
		description:
			"Extract content from web pages for RAG processing. Useful for ingesting web content into knowledge bases.",
		inputSchema: {
			type: "object",
			properties: {
				urls: {
					type: "array",
					items: { type: "string" },
					description: "URLs to extract content from",
				},
				selectors: {
					type: "object",
					description: "CSS selectors for content extraction",
					properties: {
						content: {
							type: "string",
							description: "Selector for main content",
						},
						title: {
							type: "string",
							description: "Selector for title",
						},
						exclude: {
							type: "array",
							items: { type: "string" },
							description: "Selectors to exclude",
						},
					},
				},
				waitForSelector: {
					type: "string",
					description: "Wait for this selector before extraction",
				},
			},
			required: ["urls"],
		},
	},
];

const CONFORMANCE_RESOURCES = [
	{
		uri: "test://static-text",
		name: "Static Text Resource",
		description: "Static text resource for MCP conformance testing.",
		mimeType: "text/plain",
	},
	{
		uri: "test://static-binary",
		name: "Static Binary Resource",
		description: "Static binary resource for MCP conformance testing.",
		mimeType: "image/png",
	},
];

const CONFORMANCE_RESOURCE_TEMPLATES = [
	{
		name: "test_template_resource",
		uriTemplate: "test://template/{id}/data",
		description:
			"Parameterized template resource for MCP conformance testing.",
		mimeType: "application/json",
	},
];

const CONFORMANCE_PROMPTS = [
	{
		name: "test_simple_prompt",
		description: "Simple prompt for MCP conformance testing.",
	},
	{
		name: "test_prompt_with_arguments",
		description: "Parameterized prompt for MCP conformance testing.",
		arguments: [
			{
				name: "arg1",
				description: "First test argument",
				required: true,
			},
			{
				name: "arg2",
				description: "Second test argument",
				required: true,
			},
		],
	},
	{
		name: "test_prompt_with_embedded_resource",
		description: "Prompt with embedded resource content for MCP testing.",
		arguments: [
			{
				name: "resourceUri",
				description: "URI of the resource to embed",
				required: true,
			},
		],
	},
	{
		name: "test_prompt_with_image",
		description: "Prompt with image content for MCP conformance testing.",
	},
];

async function authenticateRequest(request: NextRequest): Promise<AuthOutcome> {
	const authHeader = request.headers.get("authorization");

	if (authHeader?.startsWith("Bearer ")) {
		const rawKey = authHeader.slice(7);
		const keyHash = createHash("sha256").update(rawKey).digest("hex");
		const { db, isOrganizationMember, resolveUserOrganization } =
			await import("@repo/database");

		const orgKey = await db.organizationApiKey.findFirst({
			where: {
				keyHash,
				isActive: true,
				OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
			},
			select: {
				id: true,
				organizationId: true,
				createdByUserId: true,
				scopes: true,
			},
		});

		if (orgKey) {
			await db.organizationApiKey.update({
				where: { id: orgKey.id },
				data: { lastUsedAt: new Date(), usageCount: { increment: 1 } },
			});

			const user = await db.user.findUnique({
				where: { id: orgKey.createdByUserId },
				select: { name: true, email: true, role: true },
			});

			if (!user) {
				return ANONYMOUS_AUTH;
			}

			// The organization comes from the key record, so there is nothing
			// caller-supplied to resolve here — but the key says only who its
			// creator is, never that they still belong to that organization.
			// Membership is the permission, and permissions resolve live, so
			// an offboarded creator loses this key on their next request
			// instead of keeping it until someone deletes the row by hand.
			//
			// Falls through to the anonymous public session, as every other
			// failure on this route does: the caller keeps a working MCP
			// connection and loses every organization-scoped capability,
			// which is exactly what losing membership should mean.
			if (
				!(await isOrganizationMember(
					orgKey.createdByUserId,
					orgKey.organizationId,
				))
			) {
				return ANONYMOUS_AUTH;
			}

			return authenticatedAs({
				userId: orgKey.createdByUserId,
				organizationId: orgKey.organizationId,
				userName: user.name || "Unknown",
				email: user.email,
				role: (user.role as "user" | "admin") || "user",
				credential: "organization-key",
				scopes: orgKey.scopes,
				keyIdentity: toOrganizationKeyIdentity(orgKey.id),
			});
		}

		if (rawKey.startsWith("fat_")) {
			const { verifyOAuthAccessToken } = await import("@repo/database");
			const token = await verifyOAuthAccessToken(rawKey, {
				appUrl: getBaseUrl(),
				audience: "mcp",
			});
			if (!token.valid) {
				return {
					status: "unauthenticated",
					message: "The OAuth access token is invalid or expired.",
				};
			}
			if (token.projectId !== null) {
				return {
					status: "wrong_resource",
					message:
						"This access token is limited to one project. Connect to that project's MCP gateway instead.",
				};
			}
			// Organization grants are the only OAuth grants valid at the
			// organization-wide resource. Project grants carry the explicit
			// "mcp" audience and are refused above; organization grants carry null.
			if (token.audience !== null) {
				return {
					status: "wrong_resource",
					message:
						"This access token was not issued for the organization-wide MCP resource.",
				};
			}
			return authenticatedAs({
				userId: token.userId,
				organizationId: token.organizationId,
				userName: token.userName || "Unknown",
				email: token.email,
				role: (token.role as "user" | "admin") || "user",
				credential: "oauth",
				scopes: token.scopes,
				keyIdentity: toOAuthClientIdentity(token.clientRowId),
			});
		}

		const result = await verifyUserApiKey(rawKey);
		if (!result.valid || !result.userId) {
			return ANONYMOUS_AUTH;
		}

		const user = await db.user.findUnique({
			where: { id: result.userId },
			select: { name: true, email: true, role: true },
		});

		if (!user) {
			return ANONYMOUS_AUTH;
		}

		const keyIdentity = toUserKeyIdentity(result.keyId);

		// Everything except the tenant is settled at this point, and both
		// outcomes below carry it unchanged.
		const identity = {
			userId: result.userId,
			userName: user.name || "Unknown",
			email: user.email,
			role: (user.role as "user" | "admin") || "user",
			credential: "personal-key" as const,
			scopes: result.scopes ?? [],
			keyIdentity,
		};

		// The tenant on this branch is whatever the request asked for, so it is
		// only honoured once the caller is confirmed to be a member of it.
		const requestedOrganizationId =
			request.headers.get("x-organization-id") ?? null;

		if (requestedOrganizationId) {
			if (
				!(await isOrganizationMember(
					result.userId,
					requestedOrganizationId,
				))
			) {
				recordOrganizationRefusal(
					request.headers,
					{
						userId: result.userId,
						email: user.email,
						name: user.name ?? null,
					},
					requestedOrganizationId,
					"mcp-http",
				);
				return {
					status: "refused",
					refusal: {
						reason: "not_a_member",
						requestedOrganizationId,
					},
				};
			}

			return authenticatedAs({
				...identity,
				organizationId: requestedOrganizationId,
			});
		}

		// Nothing named. A personal key carries a user and no tenant, and this
		// server has to run inside exactly one organization, so the answer comes
		// from the shared resolver rather than from this file — the gateway asks
		// the same question and the two must not drift apart. It resolves only
		// where the answer is unambiguous and authorised (Fizzy #1875, R4b);
		// everything else is an absence, and an absence is a refusal here, not a
		// quiet fall-through to no tenant at all.
		const resolution = await resolveUserOrganization(result.userId);

		// Switch, not a chain of `if`s, and the two vocabularies are kept
		// visibly apart. The resolver's `kind` is owned by `@repo/database`;
		// this route's refusal `reason` is a wire contract shared with the
		// gateway. They are deliberately not the same words, so the mapping
		// between them has to be written down — and an exhaustive switch is
		// what makes the compiler check it. A chain of equality tests silently
		// accepts a literal that can never match, which is exactly how a
		// fail-closed branch turns into a fall-through.
		switch (resolution.kind) {
			case "ambiguous":
				// Not audited, unlike `not_a_member`: nothing was selected, so
				// there is no denied selection to record. The caller
				// under-specified the request rather than reaching for a
				// tenant, and the refusal tells them how to specify it.
				return {
					status: "refused",
					refusal: {
						reason: "ambiguous_organization",
						organizationIds: resolution.organizationIds,
					},
				};
			case "no_membership":
				return {
					status: "refused",
					refusal: { reason: "no_membership" },
				};
			case "resolved":
				return authenticatedAs({
					...identity,
					organizationId: resolution.organizationId,
				});
		}
	}

	const session = await auth.api.getSession({ headers: request.headers });
	if (!session?.user) {
		// No credentials at all — served as a public session, and left alone on
		// purpose. There is no user here, so there is no membership to resolve;
		// running the resolver would mean inventing an identity to run it for.
		return ANONYMOUS_AUTH;
	}

	// A browser session carries an `activeOrganizationId` that was validated
	// when the caller switched into it — but it is a STORED field, so it
	// outlives the membership being revoked. Nothing else on this branch is
	// caller-supplied or freshly derived, which makes it the one place here
	// that has to re-read membership. The gateway checks the same thing on its
	// own browser branch, and two entry points disagreeing about whether a
	// removed member still has access is the worst shape that divergence could
	// take.
	//
	// This branch stays excluded from the organization-only rule (Fizzy #1875,
	// R6), and that exclusion is about a NULL organization: a browser session
	// may still legitimately sit in personal context while personal context
	// exists. It was never about a stale one.
	const browserOrganizationId = session.session.activeOrganizationId ?? null;
	const { isOrganizationMember, resolveUserOrganization } = await import(
		"@repo/database"
	);
	if (browserOrganizationId) {
		if (
			!(await isOrganizationMember(
				session.user.id,
				browserOrganizationId,
			))
		) {
			return {
				status: "refused",
				refusal: {
					reason: "not_a_member",
					requestedOrganizationId: browserOrganizationId,
				},
			};
		}
	}

	// A session that names NO organization used to mean personal context, and
	// this branch passed the null straight through. That was correct while
	// personal context was somewhere a browser could be; it is not somewhere
	// any more, and FR4 says this server must not resolve to it under any code
	// path — this was the path.
	//
	// Sessions are seeded with an organization at creation now, so this is the
	// residue: a session minted before that shipped, or a caller whose
	// membership is ambiguous enough that the seeding declined to guess. Both
	// go through the same shared resolver the key branch uses, and an absence
	// is a refusal here rather than a quiet fall-through to no tenant.
	if (!browserOrganizationId) {
		const resolution = await resolveUserOrganization(session.user.id);
		switch (resolution.kind) {
			case "ambiguous":
				return {
					status: "refused",
					refusal: {
						reason: "ambiguous_organization",
						organizationIds: resolution.organizationIds,
					},
				};
			case "no_membership":
				return {
					status: "refused",
					refusal: { reason: "no_membership" },
				};
			case "resolved":
				return authenticatedAs({
					userId: session.user.id,
					organizationId: resolution.organizationId,
					userName: session.user.name || "Unknown",
					email: session.user.email,
					role: (session.user.role as "user" | "admin") || "user",
					credential: "session",
					scopes: ["*"],
				});
		}
	}

	return authenticatedAs({
		userId: session.user.id,
		organizationId: browserOrganizationId,
		userName: session.user.name || "Unknown",
		email: session.user.email,
		role: (session.user.role as "user" | "admin") || "user",
		credential: "session",
		scopes: ["*"],
	});
}

function subscriptionsKey(sessionId: string): string {
	return `${SUBSCRIPTIONS_KEY_PREFIX}${sessionId}`;
}

function getSessionStore(): UpstashSessionStore | null {
	if (sessionStore !== undefined) {
		return sessionStore;
	}

	if (
		!process.env.UPSTASH_REDIS_REST_URL ||
		!process.env.UPSTASH_REDIS_REST_TOKEN
	) {
		sessionStore = null;
		return sessionStore;
	}

	try {
		sessionStore = new UpstashSessionStore();
	} catch (error) {
		console.error(
			"[Fabric MCP] Failed to initialize session store:",
			error,
		);
		sessionStore = null;
	}

	return sessionStore;
}

async function getSubscriptionsRedis() {
	if (subscriptionsRedis !== undefined) {
		return subscriptionsRedis;
	}

	if (
		!process.env.UPSTASH_REDIS_REST_URL ||
		!process.env.UPSTASH_REDIS_REST_TOKEN
	) {
		subscriptionsRedis = null;
		return subscriptionsRedis;
	}

	try {
		const { Redis } = await import("@upstash/redis");
		subscriptionsRedis = new Redis({
			url: process.env.UPSTASH_REDIS_REST_URL,
			token: process.env.UPSTASH_REDIS_REST_TOKEN,
		});
	} catch (error) {
		console.error(
			"[Fabric MCP] Failed to initialize subscriptions Redis client:",
			error,
		);
		subscriptionsRedis = null;
	}

	return subscriptionsRedis;
}

function authResultToSessionInput(authResult: AuthResult | null) {
	if (authResult) {
		return {
			userId: authResult.userId,
			organizationId: authResult.organizationId,
			userName: authResult.userName,
			email: authResult.email,
			role: authResult.role,
		};
	}

	return {
		userId: PUBLIC_SESSION_USER_ID,
		organizationId: null,
		userName: "Public MCP Session",
		email: "public@fabric.local",
		role: "user" as const,
		// No key was presented, so there are no key scopes to honour. What
		// this session cannot reach, it cannot reach because it has no tenant:
		// every organization-scoped query already returns nothing for it.
		// Narrowing here instead would be a behaviour change smuggled in under
		// an unrelated fix.
		credential: "session" as const,
		scopes: ["*"],
	};
}

function restoreAuthResult(session: McpSession): AuthResult | null {
	if (session.userId === PUBLIC_SESSION_USER_ID) {
		return null;
	}

	return {
		userId: session.userId,
		organizationId: session.organizationId,
		userName: session.userName,
		email: session.email,
		role: session.role,
		// The persisted session carries neither field. Read them off this value
		// and you get "no credential, no scopes" — which is why it must never be
		// used as authority on its own. `effectiveAuthResult` below is the only
		// supported way to turn a restored session into something a request can
		// run as; it takes these two from the live authentication.
		//
		// An earlier version of this comment claimed authorization always came
		// from the live result. It did not: the callers wrote
		// `storedAuthResult ?? authResult`, so a restored session ran with an
		// empty scope set and every scoped tool call on this route was refused,
		// while `initialize` — which checks no scope — kept succeeding.
		credential: "session" as const,
		scopes: [],
		// Absent for the same reason: the durable session never stored which
		// key opened it. `effectiveAuthResult` puts the live one back, which is
		// what keeps a reused session recording its CLI reach (Fizzy #2457, R2)
		// instead of silently writing nothing from the second request on.
		keyIdentity: undefined,
	};
}

/**
 * The identity a request with a stored session should run as.
 *
 * Identity and tenant come from the stored session — that is what makes a
 * session a session, and `checkStoredSessionAuth` has already confirmed the
 * live caller matches it. What the presented credential may *do* is re-read
 * from this request's own authentication every time, because that is the only
 * place it is true: the durable session has no scopes to carry.
 *
 * Splitting the two is what stops a restored session from either over- or
 * under-granting. Under-granting is what actually happened, and it is not the
 * harmless direction it sounds like — it took out every tool call on this route.
 */
function effectiveAuthResult(
	stored: AuthResult | null,
	live: AuthResult | null,
): AuthResult | null {
	if (!stored) {
		return live;
	}
	if (!live) {
		// Unreachable in practice: `checkStoredSessionAuth` refuses a stored
		// session that no live identity matches. Kept as the closed answer, so a
		// future caller that skips that check cannot silently open this up.
		return stored;
	}
	return {
		...stored,
		credential: live.credential,
		scopes: live.scopes,
		keyIdentity: live.keyIdentity,
	};
}

function getSessionExpiry(expiresAt: string): number {
	const ms = new Date(expiresAt).getTime() - Date.now();
	return Math.max(1, Math.ceil(ms / 1000));
}

async function createDurableSession(
	authResult: AuthResult | null,
	protocolVersion: string,
): Promise<DurableMcpSession> {
	const store = getSessionStore();

	if (store) {
		const core = await store.create({
			...authResultToSessionInput(authResult),
			protocolVersion,
		});
		return { core, subscriptions: [] };
	}

	const sessionId = randomUUID();
	const nowIso = new Date().toISOString();
	const core: McpSession = {
		sessionId,
		...authResultToSessionInput(authResult),
		createdAt: nowIso,
		expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
		lastActivityAt: nowIso,
		protocolVersion,
	};
	fallbackSessions.set(sessionId, core);
	fallbackSubscriptions.set(sessionId, new Set());
	return { core, subscriptions: [] };
}

async function getDurableSession(
	sessionId: string,
): Promise<DurableMcpSession | null> {
	const store = getSessionStore();
	if (store) {
		const core = await store.get(sessionId);
		if (!core) {
			return null;
		}

		const redis = await getSubscriptionsRedis();
		const subscriptions = redis
			? await redis.smembers(subscriptionsKey(sessionId))
			: [...(fallbackSubscriptions.get(sessionId) ?? new Set<string>())];
		return {
			core,
			subscriptions,
		};
	}

	const core = fallbackSessions.get(sessionId);
	if (!core) {
		return null;
	}
	if (new Date(core.expiresAt).getTime() <= Date.now()) {
		fallbackSessions.delete(sessionId);
		fallbackSubscriptions.delete(sessionId);
		return null;
	}

	return {
		core,
		subscriptions: [...(fallbackSubscriptions.get(sessionId) ?? new Set())],
	};
}

/**
 * Persist an organization switch onto the durable session.
 *
 * The switch tool moves the in-memory session, and this route stores its
 * sessions across requests — so without this the move is forgotten and the
 * stored session still names the organization the caller just left. That is
 * not merely a lost setting: the next request re-authenticates, resolves the
 * NEW organization (the switch persisted last-active), disagrees with the
 * stored one, and the session is refused. The tool would brick the session it
 * just succeeded on.
 *
 * The gateway has always done this for its own store. Both entry points offer
 * the same tool, so both have to remember what it did.
 */
async function updateDurableSessionOrganization(
	sessionId: string,
	organizationId: string | null,
): Promise<void> {
	const store = getSessionStore();
	if (store) {
		await store.update(sessionId, { organizationId });
		return;
	}

	const existing = fallbackSessions.get(sessionId);
	if (existing) {
		existing.organizationId = organizationId;
		fallbackSessions.set(sessionId, existing);
	}
}

async function touchDurableSession(sessionId: string): Promise<void> {
	const store = getSessionStore();
	if (store) {
		await store.touch(sessionId);
		const redis = await getSubscriptionsRedis();
		const session = await store.get(sessionId);
		if (redis && session) {
			await redis.expire(
				subscriptionsKey(sessionId),
				getSessionExpiry(session.expiresAt),
			);
		}
		return;
	}

	const existing = fallbackSessions.get(sessionId);
	if (!existing) {
		return;
	}
	existing.lastActivityAt = new Date().toISOString();
	existing.expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
	fallbackSessions.set(sessionId, existing);
}

async function saveSubscriptions(
	sessionId: string,
	subscriptions: Iterable<string>,
	expiresAt: string,
): Promise<void> {
	const values = [...new Set(subscriptions)];
	const redis = await getSubscriptionsRedis();

	if (redis) {
		const key = subscriptionsKey(sessionId);
		await redis.del(key);
		if (values.length > 0) {
			await redis.sadd(key, ...values);
			await redis.expire(key, getSessionExpiry(expiresAt));
		}
		return;
	}

	fallbackSubscriptions.set(sessionId, new Set(values));
}

async function deleteDurableSession(sessionId: string): Promise<void> {
	const store = getSessionStore();
	if (store) {
		await store.delete(sessionId);
	}
	fallbackSessions.delete(sessionId);

	const redis = await getSubscriptionsRedis();
	if (redis) {
		await redis.del(subscriptionsKey(sessionId));
	}
	fallbackSubscriptions.delete(sessionId);
}

function getSessionIdHeader(request: NextRequest): string | null {
	return request.headers.get("mcp-session-id");
}

function createJsonRpcErrorResponse(
	status: number,
	code: number,
	message: string,
	/**
	 * JSON-RPC's own extension point for machine-readable detail. The gateway
	 * answers the same refusals with a `reason` field, and a client should not
	 * have to parse prose on one entry point and read a field on the other to
	 * tell "name one of yours" from "you have none to name".
	 */
	data?: Record<string, unknown>,
): Response {
	return new Response(
		JSON.stringify({
			jsonrpc: "2.0",
			error: { code, message, ...(data ? { data } : {}) },
			id: null,
		}),
		{
			status,
			headers: {
				"Content-Type": "application/json",
			},
		},
	);
}

/**
 * The response for a request whose organization could not be settled.
 *
 * Never 401 — the credentials were fine in all three cases. The status then
 * says whether the caller can do anything about it: 400 when the request was
 * under-specified and re-sending it with a header fixes it, 403 when it was
 * not. That split is what stops a caller in several organizations reading
 * their refusal as a lockout, and stops a caller in none reading theirs as a
 * missing header they could go and add.
 */
function createOrganizationRefusalResponse(
	refusal: OrganizationRefusal,
): Response {
	switch (refusal.reason) {
		case "not_a_member":
			return createJsonRpcErrorResponse(
				403,
				-32000,
				`Access denied: you are not a member of organization ${refusal.requestedOrganizationId}`,
				{ reason: "not_a_member" },
			);
		case "ambiguous_organization":
			// The ids are the caller's own organizations, and naming one is the
			// whole remedy, so the message spells them out rather than making
			// them go and look. Order carries no precedence — the resolver
			// sorts purely so the list is stable to read.
			return createJsonRpcErrorResponse(
				400,
				-32000,
				`Organization required: you are a member of ${refusal.organizationIds.length} organizations and this request named none. Send the x-organization-id header set to one of: ${refusal.organizationIds.join(", ")}`,
				{ reason: "ambiguous_organization" },
			);
		case "no_membership":
			return createJsonRpcErrorResponse(
				403,
				-32000,
				"Access denied: this key resolves to no organization, because its owner belongs to none. " +
					"Nothing this session can send will supply one — its owner has to join or create an organization first.",
				{ reason: "no_membership" },
			);
		case "wrong_resource":
			return createJsonRpcErrorResponse(
				403,
				-32000,
				refusal.projectId
					? `Access denied: this OAuth token is bound to project ${refusal.projectId} and cannot be used on the organization-wide /mcp endpoint. Connect to /api/mcp-gateway/projects/${refusal.projectId} instead.`
					: "Access denied: this OAuth token is not valid for the /mcp resource.",
				{
					reason: "wrong_resource",
					...(refusal.projectId
						? { projectId: refusal.projectId }
						: {}),
				},
			);
	}
}

function createOAuthRefusalResponse(
	outcome: Extract<
		AuthOutcome,
		{ status: "unauthenticated" | "wrong_resource" }
	>,
): Response {
	return Response.json(
		{ error: outcome.message },
		{
			status: 401,
			headers: {
				"WWW-Authenticate": gatewayAuthenticateHeader(getBaseUrl(), {
					invalidToken: true,
				}),
			},
		},
	);
}

/**
 * Decide whether a stored session may be reused for this request.
 *
 * A session belonging to a real account is reusable only while the request
 * still authenticates as the same user in the same organization. Absent
 * credentials no longer qualify: this path used to fall back to the stored
 * session whenever fresh authentication produced nothing, which meant the
 * tenancy decision taken when the session was created outlived every later
 * re-evaluation of it, for as long as the session lived.
 *
 * A stored PUBLIC session is unaffected — there is no identity in it to
 * disagree with, and the caller is served exactly as before.
 *
 * Returns an error `Response` when the session must not be reused, `null`
 * when it may be.
 */
function checkStoredSessionAuth(
	storedAuthResult: AuthResult | null,
	authOutcome: AuthOutcome,
): Response | null {
	if (authOutcome.status === "refused") {
		return createOrganizationRefusalResponse(authOutcome.refusal);
	}
	if (
		authOutcome.status === "unauthenticated" ||
		authOutcome.status === "wrong_resource"
	) {
		return createOAuthRefusalResponse(authOutcome);
	}

	if (!storedAuthResult) {
		return null;
	}

	const authResult = authResultOf(authOutcome);
	if (
		!authResult ||
		authResult.userId !== storedAuthResult.userId ||
		authResult.organizationId !== storedAuthResult.organizationId
	) {
		return createJsonRpcErrorResponse(
			401,
			-32000,
			"Authentication failed for MCP session",
		);
	}

	return null;
}

function extractMessages(rawBody: unknown): JSONRPCMessage[] | null {
	try {
		if (Array.isArray(rawBody)) {
			return rawBody.map((message) =>
				JSONRPCMessageSchema.parse(message),
			);
		}

		return [JSONRPCMessageSchema.parse(rawBody)];
	} catch {
		return null;
	}
}

function getInitializeProtocolVersion(
	messages: JSONRPCMessage[] | null,
): string | null {
	if (!messages) {
		return null;
	}

	const initializeRequest = messages.find((message) =>
		isInitializeRequest(message),
	);
	return initializeRequest?.params.protocolVersion ?? null;
}

function buildGatewaySession(
	authResult: AuthResult,
	sessionId: string = randomUUID(),
): GatewaySession {
	const now = new Date();
	return {
		sessionId,
		userId: authResult.userId,
		organizationId: authResult.organizationId,
		userName: authResult.userName,
		email: authResult.email,
		role: authResult.role,
		credential: authResult.credential,
		credentialId: authResult.keyIdentity?.credentialId ?? authResult.userId,
		scopes: authResult.scopes,
		createdAt: now,
		expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
	};
}

function getDnsRebindingAllowlist(): {
	allowedHosts: string[];
	allowedOrigins: string[];
} {
	const allowedHosts = new Set<string>();
	const allowedOrigins = new Set<string>();

	const addHostAndOrigin = (origin: string) => {
		try {
			const url = new URL(origin);
			allowedHosts.add(url.host);
			allowedOrigins.add(url.origin);
		} catch {
			// Ignore invalid configured URLs.
		}
	};

	const addSiblingHostVariants = (origin: string) => {
		try {
			const url = new URL(origin);
			const { protocol, hostname, port } = url;

			if (
				hostname === "localhost" ||
				hostname === "127.0.0.1" ||
				hostname === "::1" ||
				hostname === "[::1]"
			) {
				return;
			}

			const normalizedHostname = hostname.replace(/\.$/, "");
			const isIpv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalizedHostname);
			const isIpv6 =
				normalizedHostname.includes(":") ||
				normalizedHostname.startsWith("[") ||
				normalizedHostname.endsWith("]");
			if (isIpv4 || isIpv6) {
				return;
			}

			const baseHostname = normalizedHostname.startsWith("www.")
				? normalizedHostname.slice(4)
				: normalizedHostname;
			const labelCount = baseHostname.split(".").filter(Boolean).length;
			if (labelCount !== 2) {
				return;
			}

			const siblingHostname = normalizedHostname.startsWith("www.")
				? baseHostname
				: `www.${baseHostname}`;

			if (!siblingHostname || siblingHostname === hostname) {
				return;
			}

			const siblingOrigin = `${protocol}//${siblingHostname}${port ? `:${port}` : ""}`;
			addHostAndOrigin(siblingOrigin);
		} catch {
			// Ignore invalid configured URLs.
		}
	};

	const configuredSiteUrl =
		process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3001";
	addHostAndOrigin(configuredSiteUrl);
	addSiblingHostVariants(configuredSiteUrl);
	addHostAndOrigin("http://localhost:3001");
	addHostAndOrigin("http://127.0.0.1:3001");
	addHostAndOrigin("http://[::1]:3001");

	return {
		allowedHosts: [...allowedHosts],
		allowedOrigins: [...allowedOrigins],
	};
}

function buildToolsForSession(
	session: RequestSession,
	options: McpRouteOptions,
): GatewayToolDefinition[] {
	const tools = options.enableConformanceFixtures
		? [...CONFORMANCE_TOOL_DEFINITIONS]
		: [];

	const gatewaySession = session.gatewaySession;
	if (gatewaySession) {
		const platformWithUi = PLATFORM_TOOL_DEFINITIONS.filter((tool) =>
			crossProjectDraftToolVisible(tool.name, gatewaySession),
		).map((tool) => {
			const uiResourceUri = FABRIC_TOOL_UI_RESOURCE_MAP[tool.name];
			if (!uiResourceUri) {
				return tool;
			}
			return {
				...tool,
				_meta: {
					...(tool._meta ?? {}),
					ui: { resourceUri: uiResourceUri },
					"ui/resourceUri": uiResourceUri,
				},
			};
		});
		tools.push(...platformWithUi, ...BROWSER_TOOL_DEFINITIONS);
	}

	return tools;
}

function getServerCapabilities(options: McpRouteOptions) {
	if (options.enableConformanceFixtures) {
		return {
			tools: { listChanged: true },
			logging: {},
			completions: {},
			resources: { subscribe: true, listChanged: true },
			prompts: { listChanged: true },
		};
	}
	// No standalone GET SSE stream in production (GET → 405), so a
	// listChanged notification could never reach a client.
	return { tools: {}, resources: {} };
}

function getPromptResult(
	name: string,
	args: Record<string, unknown> | undefined,
): {
	description?: string;
	messages: Array<{
		role: "user";
		content:
			| { type: "text"; text: string }
			| {
					type: "resource";
					resource: {
						uri: string;
						mimeType: string;
						text: string;
					};
			  }
			| { type: "image"; data: string; mimeType: string };
	}>;
} {
	switch (name) {
		case "test_simple_prompt":
			return {
				description: "Simple prompt for conformance testing.",
				messages: [
					{
						role: "user",
						content: {
							type: "text",
							text: "This is a simple prompt for testing.",
						},
					},
				],
			};
		case "test_prompt_with_arguments": {
			const arg1 = String(args?.arg1 ?? "");
			const arg2 = String(args?.arg2 ?? "");
			return {
				description: "Prompt with arguments for conformance testing.",
				messages: [
					{
						role: "user",
						content: {
							type: "text",
							text: `Prompt with arguments: arg1='${arg1}', arg2='${arg2}'`,
						},
					},
				],
			};
		}
		case "test_prompt_with_embedded_resource": {
			const resourceUri = String(
				args?.resourceUri ?? "test://example-resource",
			);
			return {
				description: "Prompt with embedded resource content.",
				messages: [
					{
						role: "user",
						content: {
							type: "resource",
							resource: {
								uri: resourceUri,
								mimeType: "text/plain",
								text: "Embedded resource content for testing.",
							},
						},
					},
					{
						role: "user",
						content: {
							type: "text",
							text: "Please process the embedded resource above.",
						},
					},
				],
			};
		}
		case "test_prompt_with_image":
			return {
				description: "Prompt with image content.",
				messages: [
					{
						role: "user",
						content: {
							type: "image",
							data: PNG_BASE64,
							mimeType: "image/png",
						},
					},
					{
						role: "user",
						content: {
							type: "text",
							text: "Please analyze the image above.",
						},
					},
				],
			};
		default:
			throw new McpError(
				ErrorCode.InvalidParams,
				`Prompt ${name} not found`,
			);
	}
}

function getResourceResult(uri: string): {
	contents: Array<
		| { uri: string; mimeType: string; text: string }
		| { uri: string; mimeType: string; blob: string }
	>;
} {
	if (uri === "test://static-text") {
		return {
			contents: [
				{
					uri,
					mimeType: "text/plain",
					text: "This is the content of the static text resource.",
				},
			],
		};
	}

	if (uri === "test://static-binary") {
		return {
			contents: [
				{
					uri,
					mimeType: "image/png",
					blob: PNG_BASE64,
				},
			],
		};
	}

	const templateMatch = /^test:\/\/template\/([^/]+)\/data$/.exec(uri);
	if (templateMatch) {
		const id = templateMatch[1];
		return {
			contents: [
				{
					uri,
					mimeType: "application/json",
					text: JSON.stringify({
						id,
						templateTest: true,
						data: `Data for ID: ${id}`,
					}),
				},
			],
		};
	}

	throw new McpError(ErrorCode.InvalidParams, `Resource ${uri} not found`);
}

function getCompletionValues(
	ref: { type?: string; name?: string; uri?: string },
	argument: { name?: string; value?: string } | undefined,
) {
	const value = String(argument?.value ?? "").toLowerCase();

	if (
		ref.type === "ref/prompt" &&
		ref.name === "test_prompt_with_arguments"
	) {
		const values = ["testValue1", "testValue2", "testing", "tester"].filter(
			(candidate) => candidate.toLowerCase().includes(value),
		);
		return {
			completion: {
				values,
				total: values.length,
				hasMore: false,
			},
		};
	}

	if (
		ref.type === "ref/resource" &&
		ref.uri === "test://template/{id}/data"
	) {
		const values = ["123", "456", "789"].filter((candidate) =>
			candidate.includes(value),
		);
		return {
			completion: {
				values,
				total: values.length,
				hasMore: false,
			},
		};
	}

	return {
		completion: {
			values: [],
			total: 0,
			hasMore: false,
		},
	};
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function createTaskId(toolName: string): string {
	// Used as a workflowId and also as the path prefix for screenshot uploads
	// (`browser-screenshots/${taskId}/...`). Must be unguessable so a
	// neighboring task cannot be targeted or overwritten.
	return `mcp-${toolName}-${randomUUID()}`;
}

/** Who a workflow an MCP tool starts runs for, and where its AI calls run. */
interface McpWorkflowCaller {
	userId: string;
	organizationId?: string;
	aiRouting: McpWorkflowAiRouting;
}

const BROWSER_PERMISSION_ERROR =
	"Your current organization role does not have permission to use this tool.";
const BROWSER_PERMISSION_UNAVAILABLE_ERROR =
	"Could not verify your organization permission; try again.";

async function browserPermissionError(
	name: string,
	userId: string,
	organizationId: string | undefined,
): Promise<string | null> {
	if (!organizationId) {
		return BROWSER_PERMISSION_UNAVAILABLE_ERROR;
	}
	try {
		const {
			canExecuteOrganizationAgents,
			canCreateOrganizationContext,
			canManageOrganizationReportTemplates,
			canReadOrganizationReportTemplates,
		} = await import("@repo/database");
		let permitted: boolean;
		switch (name) {
			case "run_browser_task":
			case "run_hybrid_task":
				permitted = await canExecuteOrganizationAgents(
					userId,
					organizationId,
				);
				break;
			case "extract_web_content":
				permitted = await canCreateOrganizationContext(
					userId,
					organizationId,
				);
				break;
			case "execute_template":
				permitted = await canManageOrganizationReportTemplates(
					userId,
					organizationId,
				);
				break;
			case "list_templates":
				permitted = await canReadOrganizationReportTemplates(
					userId,
					organizationId,
				);
				break;
			default:
				return BROWSER_PERMISSION_UNAVAILABLE_ERROR;
		}
		return permitted ? null : BROWSER_PERMISSION_ERROR;
	} catch (error) {
		console.error("[MCP Gateway] Browser tool permission check failed:", {
			toolName: name,
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
		return BROWSER_PERMISSION_UNAVAILABLE_ERROR;
	}
}

async function executeRunBrowserTask(
	args: Record<string, unknown>,
	caller: McpWorkflowCaller,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
	const { userId, organizationId } = caller;
	try {
		const client = await getTemporalClient();
		const taskId = createTaskId("browser-task");

		const input: BrowserAutomationInput = {
			taskId,
			userId,
			organizationId,
			url: args.url as string,
			actions: (args.actions as BrowserAutomationInput["actions"]) || [],
			extractors: args.extractors as BrowserAutomationInput["extractors"],
			takeScreenshotAfterEachAction: args.takeScreenshots as boolean,
			takeScreenshotOnError: true,
		};
		const permissionError = await browserPermissionError(
			"run_browser_task",
			userId,
			organizationId,
		);
		if (permissionError) {
			return { success: false, error: permissionError };
		}

		const handle = await client.workflow.start(
			"browserAutomationWorkflow",
			{
				taskQueue: BROWSER_TASK_QUEUE,
				workflowId: taskId,
				args: [{ ...input, ...caller.aiRouting }],
			},
		);

		return { success: true, result: await handle.result() };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error
					? error.message
					: "Browser task execution failed",
		};
	}
}

async function executeRunHybridTask(
	args: Record<string, unknown>,
	caller: McpWorkflowCaller,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
	const { userId, organizationId } = caller;
	try {
		const client = await getTemporalClient();
		const taskId = createTaskId("hybrid-task");

		const input: HybridExecutionInput = {
			taskId,
			userId,
			organizationId,
			mode: args.mode as HybridExecutionInput["mode"],
			steps: args.steps as HybridExecutionInput["steps"],
			fallbackOnError: args.fallbackOnError as boolean,
			variables: args.variables as Record<string, unknown>,
		};
		const permissionError = await browserPermissionError(
			"run_hybrid_task",
			userId,
			organizationId,
		);
		if (permissionError) {
			return { success: false, error: permissionError };
		}

		const handle = await client.workflow.start("hybridExecutionWorkflow", {
			taskQueue: BROWSER_TASK_QUEUE,
			workflowId: taskId,
			args: [{ ...input, ...caller.aiRouting }],
		});

		return { success: true, result: await handle.result() };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error
					? error.message
					: "Hybrid task execution failed",
		};
	}
}

async function executeTemplate(
	args: Record<string, unknown>,
	caller: McpWorkflowCaller,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
	const { userId, organizationId } = caller;
	try {
		const permissionError = await browserPermissionError(
			"execute_template",
			userId,
			organizationId,
		);
		if (permissionError) {
			return { success: false, error: permissionError };
		}
		if (
			!organizationId ||
			typeof args.templateId !== "string" ||
			!args.templateId
		) {
			return { success: false, error: "Template not found" };
		}
		const { db } = await import("@repo/database");
		const template = await db.automationTemplate.findFirst({
			where: {
				id: args.templateId,
				...automationTemplateScope(organizationId, userId),
			},
			select: { id: true, workflowSteps: true },
		});
		if (!template) {
			return { success: false, error: "Template not found" };
		}
		if (
			!Array.isArray(template.workflowSteps) ||
			!template.workflowSteps.length
		) {
			return {
				success: false,
				error: "Add a step before running this template.",
			};
		}
		const client = await getTemporalClient();
		const taskId = createTaskId("template");
		const input: TemplateExecutionInput = {
			taskId,
			userId,
			organizationId,
			templateId: template.id,
			parameterValues: (args.parameters ?? {}) as Record<string, unknown>,
			takeScreenshots: args.takeScreenshots as boolean,
		};
		const handle = await client.workflow.start(
			"templateExecutionWorkflow",
			{
				taskQueue: BROWSER_TASK_QUEUE,
				workflowId: taskId,
				args: [{ ...input, ...caller.aiRouting }],
			},
		);

		return { success: true, result: await handle.result() };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error
					? error.message
					: "Template execution failed",
		};
	}
}

async function executeListTemplates(
	args: Record<string, unknown>,
	userId: string,
	organizationId?: string,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
	try {
		const { db } = await import("@repo/database");
		const where: Record<string, unknown> = automationTemplateScope(
			organizationId,
			userId,
		);

		if (args.category) {
			where.category = args.category;
		}

		if (args.tags && Array.isArray(args.tags) && args.tags.length > 0) {
			where.tags = { hasSome: args.tags };
		}
		const permissionError = await browserPermissionError(
			"list_templates",
			userId,
			organizationId,
		);
		if (permissionError) {
			return { success: false, error: permissionError };
		}

		const templates = await db.automationTemplate.findMany({
			where,
			select: {
				id: true,
				name: true,
				description: true,
				category: true,
				tags: true,
				isPublic: true,
				useCount: true,
				createdAt: true,
			},
			orderBy: { useCount: "desc" },
			take: 50,
		});

		return {
			success: true,
			result: { templates, count: templates.length },
		};
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error
					? error.message
					: "Failed to list templates",
		};
	}
}

async function executeExtractWebContent(
	args: Record<string, unknown>,
	caller: McpWorkflowCaller,
): Promise<{ success: boolean; result?: unknown; error?: string }> {
	const { userId, organizationId } = caller;
	try {
		const client = await getTemporalClient();
		const taskId = createTaskId("extract-content");

		const input: BrowserRagIngestionInput = {
			urls: args.urls as string[],
			chatId: `mcp-extract-${Date.now()}`,
			userId,
			organizationId,
			selectors: args.selectors as BrowserRagIngestionInput["selectors"],
			waitForSelector: args.waitForSelector as string,
		};
		const permissionError = await browserPermissionError(
			"extract_web_content",
			userId,
			organizationId,
		);
		if (permissionError) {
			return { success: false, error: permissionError };
		}

		const handle = await client.workflow.start(
			"browserRagIngestionWorkflow",
			{
				taskQueue: BROWSER_TASK_QUEUE,
				workflowId: taskId,
				args: [{ ...input, ...caller.aiRouting }],
			},
		);

		return { success: true, result: await handle.result() };
	} catch (error) {
		return {
			success: false,
			error:
				error instanceof Error
					? error.message
					: "Web content extraction failed",
		};
	}
}

async function handleBrowserToolCall(
	name: string,
	toolArgs: Record<string, unknown>,
	session: GatewaySession,
): Promise<McpToolResult> {
	const requiredScope: ToolScope =
		name === "list_templates"
			? { scope: "workflows:read", kind: "read" }
			: { scope: "workflows:run", kind: "write" };
	if (!scopeSatisfied(session.scopes, requiredScope, session.credential)) {
		return {
			content: [
				{
					type: "text",
					text: `This ${credentialSubject(session.credential)} does not have the "${requiredScope.scope}" scope required by ${name}.`,
				},
			],
			isError: true,
		};
	}

	const workflowCaller: McpWorkflowCaller = {
		userId: session.userId,
		organizationId: session.organizationId ?? undefined,
		aiRouting: mcpWorkflowAiRouting(session.credential),
	};
	let browserResult:
		| { success: boolean; result?: unknown; error?: string }
		| undefined;

	switch (name) {
		case "run_browser_task":
			browserResult = await executeRunBrowserTask(
				toolArgs,
				workflowCaller,
			);
			break;
		case "run_hybrid_task":
			browserResult = await executeRunHybridTask(
				toolArgs,
				workflowCaller,
			);
			break;
		case "execute_template":
			browserResult = await executeTemplate(toolArgs, workflowCaller);
			break;
		case "list_templates":
			browserResult = await executeListTemplates(
				toolArgs,
				session.userId,
				session.organizationId ?? undefined,
			);
			break;
		case "extract_web_content":
			browserResult = await executeExtractWebContent(
				toolArgs,
				workflowCaller,
			);
			break;
	}

	if (!browserResult) {
		throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
	}

	if (browserResult.success) {
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify(browserResult.result, null, 2),
				},
			],
		};
	}

	return {
		content: [{ type: "text", text: `Error: ${browserResult.error}` }],
		isError: true,
	};
}

async function handleConformanceToolCall(
	name: string,
	args: Record<string, unknown>,
	_session: RequestSession,
	extra: any,
): Promise<McpToolResult> {
	switch (name) {
		case "test_simple_text":
			return {
				content: [
					{
						type: "text",
						text: "This is a simple text response for testing.",
					},
				],
			};
		case "test_image_content":
			return {
				content: [
					{
						type: "image",
						data: PNG_BASE64,
						mimeType: "image/png",
					},
				],
			};
		case "test_audio_content":
			return {
				content: [
					{
						type: "audio",
						data: WAV_BASE64,
						mimeType: "audio/wav",
					},
				],
			};
		case "test_embedded_resource":
			return {
				content: [
					{
						type: "resource",
						resource: {
							uri: "test://embedded-resource",
							mimeType: "text/plain",
							text: "This is an embedded resource content.",
						},
					},
				],
			};
		case "test_multiple_content_types":
			return {
				content: [
					{
						type: "text",
						text: "Multiple content types test:",
					},
					{
						type: "image",
						data: PNG_BASE64,
						mimeType: "image/png",
					},
					{
						type: "resource",
						resource: {
							uri: "test://mixed-content-resource",
							mimeType: "application/json",
							text: JSON.stringify({ test: "data", value: 123 }),
						},
					},
				],
			};
		case "test_tool_with_logging":
			await extra.sendNotification({
				method: "notifications/message",
				params: { level: "info", data: "Tool execution started" },
			});
			await sleep(50);
			await extra.sendNotification({
				method: "notifications/message",
				params: { level: "info", data: "Tool processing data" },
			});
			await sleep(50);
			await extra.sendNotification({
				method: "notifications/message",
				params: { level: "info", data: "Tool execution completed" },
			});
			return {
				content: [
					{
						type: "text",
						text: "Logging test tool completed successfully.",
					},
				],
			};
		case "test_error_handling":
			return {
				isError: true,
				content: [
					{
						type: "text",
						text: "This tool intentionally returns an error for testing",
					},
				],
			};
		case "test_tool_with_progress": {
			const progressToken = extra._meta?.progressToken;
			if (progressToken !== undefined) {
				await extra.sendNotification({
					method: "notifications/progress",
					params: { progressToken, progress: 0, total: 100 },
				});
			}
			await sleep(50);
			if (progressToken !== undefined) {
				await extra.sendNotification({
					method: "notifications/progress",
					params: { progressToken, progress: 50, total: 100 },
				});
			}
			await sleep(50);
			if (progressToken !== undefined) {
				await extra.sendNotification({
					method: "notifications/progress",
					params: { progressToken, progress: 100, total: 100 },
				});
			}
			return {
				content: [
					{
						type: "text",
						text: "Progress test tool completed successfully.",
					},
				],
			};
		}
		case "test_sampling": {
			const prompt = String(args.prompt ?? "");
			const result = (await extra.sendRequest(
				{
					method: "sampling/createMessage",
					params: {
						messages: [
							{
								role: "user",
								content: {
									type: "text",
									text: prompt,
								},
							},
						],
						maxTokens: 100,
					},
				},
				CreateMessageResultSchema,
			)) as {
				content?:
					| { type?: string; text?: string }
					| Array<{ text?: string }>;
			};

			const responseText = Array.isArray(result.content)
				? (result.content[0]?.text ?? "")
				: (result.content?.text ?? "");

			return {
				content: [
					{
						type: "text",
						text: `LLM response: ${responseText}`,
					},
				],
			};
		}
		case "test_elicitation": {
			const result = await extra.sendRequest(
				{
					method: "elicitation/create",
					params: {
						message: String(args.message ?? ""),
						requestedSchema: {
							type: "object",
							properties: {
								username: {
									type: "string",
									description: "User's response",
								},
								email: {
									type: "string",
									description: "User's email address",
								},
							},
							required: ["username", "email"],
						},
					},
				},
				ElicitResultSchema,
			);

			return {
				content: [
					{
						type: "text",
						text: `User response: ${JSON.stringify(result)}`,
					},
				],
			};
		}
		case "test_elicitation_sep1034_defaults": {
			const result = await extra.sendRequest(
				{
					method: "elicitation/create",
					params: {
						message: "Collect defaults test values",
						requestedSchema: {
							type: "object",
							properties: {
								name: { type: "string", default: "John Doe" },
								age: { type: "integer", default: 30 },
								score: { type: "number", default: 95.5 },
								status: {
									type: "string",
									enum: ["active", "inactive", "pending"],
									default: "active",
								},
								verified: { type: "boolean", default: true },
							},
							required: [
								"name",
								"age",
								"score",
								"status",
								"verified",
							],
						},
					},
				},
				ElicitResultSchema,
			);

			return {
				content: [
					{
						type: "text",
						text: `Elicitation completed: ${JSON.stringify(result)}`,
					},
				],
			};
		}
		case "test_elicitation_sep1330_enums": {
			const result = await extra.sendRequest(
				{
					method: "elicitation/create",
					params: {
						message: "Collect enum test values",
						requestedSchema: {
							type: "object",
							properties: {
								untitledSingle: {
									type: "string",
									enum: ["option1", "option2", "option3"],
								},
								titledSingle: {
									type: "string",
									oneOf: [
										{
											const: "value1",
											title: "First Option",
										},
										{
											const: "value2",
											title: "Second Option",
										},
										{
											const: "value3",
											title: "Third Option",
										},
									],
								},
								legacyEnum: {
									type: "string",
									enum: ["opt1", "opt2", "opt3"],
									enumNames: [
										"Option One",
										"Option Two",
										"Option Three",
									],
								},
								untitledMulti: {
									type: "array",
									items: {
										type: "string",
										enum: ["option1", "option2", "option3"],
									},
								},
								titledMulti: {
									type: "array",
									items: {
										anyOf: [
											{
												const: "value1",
												title: "First Choice",
											},
											{
												const: "value2",
												title: "Second Choice",
											},
											{
												const: "value3",
												title: "Third Choice",
											},
										],
									},
								},
							},
							required: [
								"untitledSingle",
								"titledSingle",
								"legacyEnum",
								"untitledMulti",
								"titledMulti",
							],
						},
					},
				},
				ElicitResultSchema,
			);

			return {
				content: [
					{
						type: "text",
						text: `Elicitation completed: ${JSON.stringify(result)}`,
					},
				],
			};
		}
		default:
			throw new McpError(
				ErrorCode.InvalidParams,
				`Tool ${name} not found`,
			);
	}
}

function createRequestSession(
	authResult: AuthResult | null,
	options?: {
		sessionId?: string;
		subscriptions?: Iterable<string>;
		enableSessionManagement?: boolean;
		sessionExpiresAt?: string;
		hydrateExistingSession?: boolean;
		routeOptions?: McpRouteOptions;
		durableRequest?: Request;
	},
): RequestSession {
	const subscriptions = new Set(options?.subscriptions ?? []);
	const { allowedHosts, allowedOrigins } = getDnsRebindingAllowlist();
	const routeOptions = options?.routeOptions ?? {
		enableConformanceFixtures: false,
	};

	const sessionId = options?.sessionId;
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: options?.enableSessionManagement
			? () => {
					if (!sessionId) {
						throw new Error(
							"Session ID is required in stateful mode",
						);
					}
					return sessionId;
				}
			: undefined,
		enableDnsRebindingProtection: true,
		allowedHosts,
		allowedOrigins,
	});

	const session: RequestSession = {
		server: new Server(
			{
				name: SERVER_NAME,
				version: SERVER_VERSION,
			},
			{
				capabilities: getServerCapabilities(routeOptions),
				instructions: authResult
					? // The authenticated variant only: an unauthenticated
						// caller cannot reach a project, so pointing it at the
						// coding-instruction tools would be noise. Kept to one
						// sentence — this surface has never carried a section
						// structure, and the gateway's fuller handshake is the
						// place that explains the whole flow.
						"Fabric MCP server exposing authenticated Fabric capabilities. " +
						"Projects returned by fabric_get_project and fabric_list_projects carry a codingInstructions field; " +
						"when published is true, load them with fabric_get_project_instruction_bundle and follow them."
					: routeOptions.enableConformanceFixtures
						? "Fabric MCP public conformance surface."
						: "Fabric MCP server exposing public Fabric capabilities.",
			},
		),
		transport,
		gatewaySession: null,
		subscriptions,
		sessionId,
	};

	if (authResult) {
		session.gatewaySession = buildGatewaySession(
			authResult,
			sessionId ?? randomUUID(),
		);
	}

	if (sessionId && options?.sessionExpiresAt) {
		session.persistSubscriptions = async () => {
			const expiresAt = options.sessionExpiresAt;
			if (!expiresAt) {
				return;
			}
			await saveSubscriptions(
				sessionId,
				session.subscriptions,
				expiresAt,
			);
		};
	}

	session.server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: buildToolsForSession(session, routeOptions),
	}));

	session.server.setRequestHandler(
		CallToolRequestSchema,
		async (requestMessage, extra) => {
			const name = requestMessage.params.name;
			const args = (requestMessage.params.arguments ?? {}) as Record<
				string,
				unknown
			>;

			if (
				routeOptions.enableConformanceFixtures &&
				CONFORMANCE_TOOL_DEFINITIONS.some((tool) => tool.name === name)
			) {
				return (await handleConformanceToolCall(
					name,
					args,
					session,
					extra,
				)) as any;
			}

			if (!session.gatewaySession) {
				return {
					isError: true,
					content: [
						{
							type: "text",
							text: "Authentication required for Fabric platform tools.",
						},
					],
				} as any;
			}
			const gatewaySession = session.gatewaySession;

			if (BROWSER_TOOL_DEFINITIONS.some((tool) => tool.name === name)) {
				const required = browserToolScope(name);
				if (!required) {
					return {
						isError: true,
						content: [
							{ type: "text", text: `Unknown tool: ${name}` },
						],
					} as any;
				}
				if (
					!scopeSatisfied(
						gatewaySession.scopes,
						required,
						gatewaySession.credential,
					)
				) {
					return {
						isError: true,
						content: [
							{
								type: "text",
								text: `This ${credentialSubject(gatewaySession.credential)} does not have the "${required.scope}" scope required by ${name}.`,
							},
						],
					} as any;
				}
				return (await handleBrowserToolCall(
					name,
					args,
					gatewaySession,
				)) as any;
			}

			if (PLATFORM_TOOL_DEFINITIONS.some((tool) => tool.name === name)) {
				const durable = isDurableMcpToolRequest(
					options?.durableRequest,
					requestMessage.params as Record<string, unknown>,
					args,
				);
				const runPlatform = async () =>
					attachFabricMcpAppMeta(
						name,
						await executePlatformTool(
							name,
							args,
							gatewaySession,
							"mcp-http",
						),
					);
				const result = (
					durable
						? await executeWithDurableEnvelope({
								toolName: name,
								toolArgs: args,
								organizationId: gatewaySession.organizationId,
								userId: gatewaySession.userId,
								identity: durableIdentityForGatewaySession(
									gatewaySession,
									"platform",
								),
								request: options?.durableRequest,
								rpcParams: requestMessage.params as Record<
									string,
									unknown
								>,
								authorize: async () =>
									authorizePlatformToolCall(
										name,
										args,
										gatewaySession,
										"mcp-http",
									),
								execute: async (authorized) =>
									attachFabricMcpAppMeta(
										name,
										await executeAuthorizedPlatformToolCall(
											authorized,
										),
									),
								persistAllowed:
									platformToolPersistenceAllowed(name),
								replayAllowed: platformToolReplayAllowed(name),
							})
						: await runPlatform()
				) as any;

				// The switch tool mutates the in-memory session; this route
				// stores sessions across requests, so the move has to be
				// written down or the next request refuses the session the
				// switch just succeeded on.
				if (
					name === "fabric_switch_organization" &&
					!result?.isError &&
					sessionId
				) {
					await updateDurableSessionOrganization(
						sessionId,
						session.gatewaySession.organizationId,
					);
				}

				return result;
			}

			throw new McpError(
				ErrorCode.InvalidParams,
				`Tool ${name} not found`,
			);
		},
	);

	if (!routeOptions.enableConformanceFixtures) {
		session.server.setRequestHandler(
			ListResourcesRequestSchema,
			async () => ({
				resources: [...FABRIC_MCP_APP_RESOURCES],
			}),
		);

		session.server.setRequestHandler(
			ReadResourceRequestSchema,
			async (request) => {
				const appResource = readFabricMcpAppResource(
					request.params.uri,
				);
				if (appResource) {
					return appResource;
				}
				throw new McpError(
					ErrorCode.InvalidParams,
					`Resource ${request.params.uri} not found`,
				);
			},
		);
	}

	if (routeOptions.enableConformanceFixtures) {
		session.server.setRequestHandler(
			ListResourcesRequestSchema,
			async () => ({
				resources: CONFORMANCE_RESOURCES,
			}),
		);

		session.server.setRequestHandler(
			ListResourceTemplatesRequestSchema,
			async () => ({
				resourceTemplates: CONFORMANCE_RESOURCE_TEMPLATES,
			}),
		);

		session.server.setRequestHandler(
			ReadResourceRequestSchema,
			async (request) => getResourceResult(request.params.uri),
		);

		session.server.setRequestHandler(
			SubscribeRequestSchema,
			async (request) => {
				session.subscriptions.add(request.params.uri);
				await session.persistSubscriptions?.();
				return {};
			},
		);

		session.server.setRequestHandler(
			UnsubscribeRequestSchema,
			async (request) => {
				session.subscriptions.delete(request.params.uri);
				await session.persistSubscriptions?.();
				return {};
			},
		);

		session.server.setRequestHandler(
			ListPromptsRequestSchema,
			async () => ({
				prompts: CONFORMANCE_PROMPTS,
			}),
		);

		session.server.setRequestHandler(
			GetPromptRequestSchema,
			async (request) =>
				getPromptResult(
					request.params.name,
					request.params.arguments as
						| Record<string, unknown>
						| undefined,
				),
		);

		session.server.setRequestHandler(
			CompleteRequestSchema,
			async (request) =>
				getCompletionValues(
					request.params.ref,
					request.params.argument,
				),
		);
	}

	transport.onerror = (error) => {
		console.error("[Fabric MCP] transport error:", error);
	};

	if (sessionId && options?.hydrateExistingSession) {
		transport.sessionId = sessionId;
		(transport as any)._initialized = true;
	}

	return session;
}

async function handlePostRequest(
	request: NextRequest,
	routeOptions: McpRouteOptions,
): Promise<Response> {
	const authOutcome = await authenticateRequest(request);
	if (authOutcome.status === "refused") {
		return createOrganizationRefusalResponse(authOutcome.refusal);
	}
	if (
		authOutcome.status === "unauthenticated" ||
		authOutcome.status === "wrong_resource"
	) {
		return createOAuthRefusalResponse(authOutcome);
	}
	const authResult = authResultOf(authOutcome);

	// A DEACTIVATED ORGANIZATION REFUSES HERE TOO.
	//
	// Deleting an organization deactivates it for its retention window (Fizzy
	// #2462), and that is enforced by refusing at tenant resolution rather than
	// by filtering
	// the ~168 tables hanging off it. This route resolves its own tenant and
	// never crosses `tenantContextMiddleware`, so without this the corridor is
	// closed to people and open to their agents.
	//
	// Checked against the LIVE auth result rather than the restored session's,
	// which is safe because `checkStoredSessionAuth` already refuses a stored
	// session whose organization disagrees with the live one — so the two are
	// equal by the time any tool runs, and this is the earlier of the two.
	//
	// Deliberately gated on this route as well as `/api/mcp-gateway`, not
	// instead of it. The two authenticate differently and one has already
	// shipped a production outage that the other's passing tests hid.
	if (
		authResult?.organizationId &&
		!(await isOrganizationLive(authResult.organizationId))
	) {
		return createJsonRpcErrorResponse(
			403,
			-32000,
			`Organization ${authResult.organizationId} has been deleted. An owner can restore it from the workspace switcher until it is permanently removed.`,
			{ reason: "deleted_organization" },
		);
	}

	/**
	 * Write this request's connection record, at most once.
	 *
	 * `authenticateRequest` above has already matched the credential, loaded
	 * its owner and re-read membership — and none of that before the usage
	 * counter this must never be keyed off. But it is not the last gate that
	 * can refuse the request: `checkStoredSessionAuth`, below and on two
	 * separate paths, answers 401 when the live identity no longer matches the
	 * session being reused. A CLI still holding a session opened for one
	 * organization, now resolving to another, is refused on every POST — and
	 * recording from here wrote that second organization an
	 * `OrganizationCliFirstReach` row, which is written once and never
	 * invalidated. The organization would read as connected forever, and the
	 * funnel event would fire, on a request that never succeeded
	 * (Fizzy #2457, R2).
	 *
	 * So the call lives at the four points where this function hands the
	 * request to the MCP server, each of them past whatever gate applies to
	 * its own path. Those four are on mutually exclusive branches, but the
	 * guard makes exactly-once a property of this closure rather than
	 * something a reader has to re-derive from ten return statements: a second
	 * call on a path that already recorded writes nothing.
	 *
	 * A browser session carries no key identity and an anonymous public
	 * session is `null`, so both still write nothing.
	 */
	let reachRecorded = false;
	const recordReachForServedRequest = (): void => {
		if (reachRecorded) {
			return;
		}
		reachRecorded = true;
		recordCliReach(authResult);
	};

	let parsedBody: unknown;

	try {
		parsedBody = await request.clone().json();
	} catch {
		const sessionId = getSessionIdHeader(request);
		if (sessionId) {
			const durableSession = await getDurableSession(sessionId);
			if (durableSession) {
				const storedAuthResult = restoreAuthResult(durableSession.core);
				const authFailure = checkStoredSessionAuth(
					storedAuthResult,
					authOutcome,
				);
				if (authFailure) {
					return authFailure;
				}

				// Past the session gate: this request may reuse the stored
				// session and is about to be served.
				recordReachForServedRequest();

				const session = createRequestSession(
					effectiveAuthResult(storedAuthResult, authResult),
					{
						sessionId,
						enableSessionManagement: true,
						hydrateExistingSession: true,
						subscriptions: durableSession.subscriptions,
						sessionExpiresAt: durableSession.core.expiresAt,
						routeOptions,
						durableRequest: request,
					},
				);
				await session.server.connect(session.transport);
				return session.transport.handleRequest(request);
			}
		}

		// No stored session to disagree with — either no id was sent, or the one
		// sent has expired — so there is no session gate to survive here and
		// the transport answers the request on a fresh one.
		recordReachForServedRequest();

		const session = createRequestSession(authResult, {
			routeOptions,
			durableRequest: request,
		});
		await session.server.connect(session.transport);
		return session.transport.handleRequest(request);
	}

	const messages = extractMessages(parsedBody);
	const isInitializationRequest =
		messages?.some((message) => isInitializeRequest(message)) ?? false;

	if (isInitializationRequest) {
		const protocolVersion =
			getInitializeProtocolVersion(messages) ?? "2025-06-18";
		const durableSession = await createDurableSession(
			authResult,
			protocolVersion,
		);
		const session = createRequestSession(authResult, {
			sessionId: durableSession.core.sessionId,
			enableSessionManagement: true,
			sessionExpiresAt: durableSession.core.expiresAt,
			routeOptions,
			durableRequest: request,
		});

		// An initialize opens its own session, so there is nothing stored for
		// `checkStoredSessionAuth` to refuse it against — the connect below is
		// the last thing between this request and the server.
		recordReachForServedRequest();

		await session.server.connect(session.transport);
		const response = await session.transport.handleRequest(request, {
			parsedBody,
		});

		if (!response.ok) {
			await deleteDurableSession(durableSession.core.sessionId);
			return response;
		}

		return response;
	}

	if (isStatelessMcpRequest(request)) {
		recordReachForServedRequest();
		const session = createRequestSession(authResult, {
			enableSessionManagement: false,
			routeOptions,
			durableRequest: request,
		});
		(session.transport as any)._initialized = true;
		await session.server.connect(session.transport);
		const statelessResponse = await session.transport.handleRequest(
			request,
			{
				parsedBody,
			},
		);
		const headers = new Headers(statelessResponse.headers);
		headers.set("X-Mcp-Stateless", "true");
		return new Response(statelessResponse.body, {
			status: statelessResponse.status,
			statusText: statelessResponse.statusText,
			headers,
		});
	}

	const sessionId = getSessionIdHeader(request);
	if (!sessionId) {
		return createJsonRpcErrorResponse(
			400,
			-32000,
			"Bad Request: Mcp-Session-Id header is required",
		);
	}

	const durableSession = await getDurableSession(sessionId);
	if (!durableSession) {
		return createJsonRpcErrorResponse(404, -32001, "Session not found");
	}

	const storedAuthResult = restoreAuthResult(durableSession.core);
	const authFailure = checkStoredSessionAuth(storedAuthResult, authOutcome);
	if (authFailure) {
		return authFailure;
	}

	// Past the session gate, the same rule as the malformed-body path above.
	recordReachForServedRequest();

	const session = createRequestSession(
		effectiveAuthResult(storedAuthResult, authResult),
		{
			sessionId,
			enableSessionManagement: true,
			hydrateExistingSession: true,
			subscriptions: durableSession.subscriptions,
			sessionExpiresAt: durableSession.core.expiresAt,
			routeOptions,
			durableRequest: request,
		},
	);
	await session.server.connect(session.transport);
	const response = await session.transport.handleRequest(request, {
		parsedBody,
	});
	if (response.ok) {
		await touchDurableSession(sessionId);
	}
	return response;
}

async function handleGetRequest(
	request: NextRequest,
	routeOptions: McpRouteOptions,
): Promise<Response> {
	const sessionId = getSessionIdHeader(request);
	if (!sessionId) {
		return createJsonRpcErrorResponse(
			400,
			-32000,
			"Bad Request: Mcp-Session-Id header is required",
		);
	}

	const durableSession = await getDurableSession(sessionId);
	if (!durableSession) {
		return createJsonRpcErrorResponse(404, -32001, "Session not found");
	}

	const authOutcome = await authenticateRequest(request);
	const storedAuthResult = restoreAuthResult(durableSession.core);
	const authFailure = checkStoredSessionAuth(storedAuthResult, authOutcome);
	if (authFailure) {
		return authFailure;
	}

	// Recorded here and not before the gate above. The live outcome is what
	// proves a key was presented on THIS request, and `checkStoredSessionAuth`
	// has already refused a session whose user or organization the request no
	// longer matches — so nothing below can turn this into a 401 and the
	// organization recorded is the one this request runs in (Fizzy #2457, R2).
	// `handlePostRequest` applies the same rule at each of the four points it
	// hands a request to the server; the ordering is the rule, not a detail of
	// this verb.
	recordCliReach(authResultOf(authOutcome));

	const session = createRequestSession(
		effectiveAuthResult(storedAuthResult, authResultOf(authOutcome)),
		{
			sessionId,
			enableSessionManagement: true,
			hydrateExistingSession: true,
			subscriptions: durableSession.subscriptions,
			sessionExpiresAt: durableSession.core.expiresAt,
			routeOptions,
		},
	);
	await session.server.connect(session.transport);
	const response = await session.transport.handleRequest(request);
	if (response.ok) {
		await touchDurableSession(sessionId);
	}
	return response;
}

async function handleDeleteRequest(
	request: NextRequest,
	routeOptions: McpRouteOptions,
): Promise<Response> {
	const sessionId = getSessionIdHeader(request);
	if (!sessionId) {
		return createJsonRpcErrorResponse(
			400,
			-32000,
			"Bad Request: Mcp-Session-Id header is required",
		);
	}

	const durableSession = await getDurableSession(sessionId);
	if (!durableSession) {
		return createJsonRpcErrorResponse(404, -32001, "Session not found");
	}

	const authOutcome = await authenticateRequest(request);
	const storedAuthResult = restoreAuthResult(durableSession.core);
	const authFailure = checkStoredSessionAuth(storedAuthResult, authOutcome);
	if (authFailure) {
		return authFailure;
	}

	// Recorded here and not before the gate above. The live outcome is what
	// proves a key was presented on THIS request, and `checkStoredSessionAuth`
	// has already refused a session whose user or organization the request no
	// longer matches — so nothing below can turn this into a 401 and the
	// organization recorded is the one this request runs in (Fizzy #2457, R2).
	// `handlePostRequest` applies the same rule at each of the four points it
	// hands a request to the server; the ordering is the rule, not a detail of
	// this verb.
	recordCliReach(authResultOf(authOutcome));

	const session = createRequestSession(
		effectiveAuthResult(storedAuthResult, authResultOf(authOutcome)),
		{
			sessionId,
			enableSessionManagement: true,
			hydrateExistingSession: true,
			subscriptions: durableSession.subscriptions,
			sessionExpiresAt: durableSession.core.expiresAt,
			routeOptions,
		},
	);
	await session.server.connect(session.transport);
	const response = await session.transport.handleRequest(request);
	if (response.ok) {
		await deleteDurableSession(sessionId);
	}
	return response;
}

export async function POST(request: NextRequest): Promise<Response> {
	return handlePostRequest(request, {
		enableConformanceFixtures: false,
	});
}

export async function GET(_request: NextRequest): Promise<Response> {
	// The Streamable HTTP spec lets a server refuse the standalone GET
	// SSE stream with 405. Every request here builds a fresh in-memory
	// Server with no event store or cross-instance bridge, so a GET
	// stream can never carry a message — holding one open only burns
	// the full Vercel function budget and logs a 504 timeout (issue
	// #2254). Official SDK clients treat 405 as "standalone SSE
	// unsupported" and carry on. The conformance surface
	// (/mcp/conformance) keeps the real SSE stream.
	return new Response(null, {
		status: 405,
		headers: { Allow: "POST, DELETE" },
	});
}

export async function DELETE(request: NextRequest): Promise<Response> {
	return handleDeleteRequest(request, {
		enableConformanceFixtures: false,
	});
}

export async function postConformance(request: NextRequest): Promise<Response> {
	return handlePostRequest(request, {
		enableConformanceFixtures: true,
	});
}

export async function getConformance(request: NextRequest): Promise<Response> {
	return handleGetRequest(request, {
		enableConformanceFixtures: true,
	});
}

export async function deleteConformance(
	request: NextRequest,
): Promise<Response> {
	return handleDeleteRequest(request, {
		enableConformanceFixtures: true,
	});
}
