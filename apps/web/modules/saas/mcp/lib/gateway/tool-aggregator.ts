/**
 * Fabric MCP Gateway - Tool Aggregator
 *
 * Dynamically aggregates tools from:
 * 1. Fabric platform tools (projects, docs, workspaces, workflows, etc.)
 * 2. User's connected MCP server tools (from MCPConfig entries)
 *
 * Connected server tools are namespaced with a server prefix to avoid
 * collisions (e.g., "linear__list_issues", "github__list_repos").
 *
 * Uses MCPConfig.cachedTools for fast listing without connecting to
 * every upstream server. Falls back to live tool discovery if cache is stale.
 */

import { readMcpToolAnnotations } from "@repo/utils/mcp-tool-annotations";
import {
	boundProjectId,
	pinnedProjectId,
	pinnedSessionTools,
	projectBoundTools,
	serviceSessionHasTool,
} from "./project-binding";
import {
	PLATFORM_SERVER_NAME,
	selectionAllowsTool,
	selectionIncludesServer,
	selectionRefusalMessage,
	unknownServerNames,
	unknownServerNamesMessage,
	unknownToolNamesMessage,
} from "./server-selection";
import {
	SERVICE_GRANT_MAX_SCOPES,
	scopeSatisfied,
	serviceSessionScopes,
} from "./tool-scope";
import {
	crossProjectDraftGenerateTool,
	crossProjectDraftListTool,
	crossProjectDraftToolVisible,
} from "./tools/cross-project-draft-policy";
import {
	dashboardPilotToolVisible,
	dashboardStatusTool,
} from "./tools/dashboard-pilot-policy";
import type {
	ConnectedServerInfo,
	GatewaySession,
	GatewayToolDefinition,
	ServerSelection,
	ToolAnnotations,
	ToolCallResult,
} from "./types";

/** Who a tool list is for: the person and the organization it is cached under. */
type ToolListOwner = Pick<GatewaySession, "userId" | "organizationId">;

/**
 * Cache TTL for tool aggregation (5 minutes): how long an aggregated list is
 * reused. A rebuild reads each connection's stored tool schemas, which have
 * their own longer lifetime, so this does not bound how old a schema can be.
 * Which prefix reaches which connection is checked on every read instead
 * (`routingFingerprint` in `getFullToolList`).
 */
const TOOL_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * In-memory cache for aggregated tool lists per user+org.
 *
 * It holds the full list only. A session's server selection is applied to what
 * is read from it (`applyServerSelection` in `getAggregatedTools`), never before
 * it is written, so two clients of the same person with different selections
 * share one entry and cannot be served each other's narrowed list.
 *
 * `routingFingerprint` is the prefix-to-connection mapping of the connection
 * rows the entry was built from. `getFullToolList` compares it with the
 * current rows on every read and rebuilds on a difference, so a rename, add,
 * removal, enable or disable that changes which prefix names which connection
 * shows up on the next request rather than after the TTL. A change that leaves
 * every prefix the same, such as a rename that differs only in letter case,
 * keeps the old display names and descriptions until the TTL.
 */
const toolListCache = new Map<
	string,
	{
		tools: GatewayToolDefinition[];
		servers: ConnectedServerInfo[];
		routingFingerprint: string;
		cachedAt: number;
	}
>();

interface DraftToolViews {
	listOnly?: GatewayToolDefinition[];
	noDraftTools?: GatewayToolDefinition[];
}

// The visibility variants expire with the full list they were built from.
const draftToolViews = new WeakMap<GatewayToolDefinition[], DraftToolViews>();
const dashboardToolViews = new WeakMap<
	GatewayToolDefinition[],
	GatewayToolDefinition[]
>();

function dashboardToolsVisibleToSession(
	tools: GatewayToolDefinition[],
	session: GatewaySession,
): GatewayToolDefinition[] {
	if (dashboardPilotToolVisible(dashboardStatusTool, session)) return tools;
	const cached = dashboardToolViews.get(tools);
	if (cached) return cached;
	const visible = tools.filter((tool) =>
		dashboardPilotToolVisible(tool.name, session),
	);
	const result = visible.length === tools.length ? tools : visible;
	dashboardToolViews.set(tools, result);
	return result;
}

function toolsVisibleToSession(
	tools: GatewayToolDefinition[],
	session: GatewaySession,
): GatewayToolDefinition[] {
	if (crossProjectDraftToolVisible(crossProjectDraftGenerateTool, session)) {
		return tools;
	}
	const view = crossProjectDraftToolVisible(
		crossProjectDraftListTool,
		session,
	)
		? "listOnly"
		: "noDraftTools";
	const views: DraftToolViews = draftToolViews.get(tools) ?? {};
	const cached = views[view];
	if (cached) {
		return cached;
	}
	const visible = tools.filter((tool) =>
		crossProjectDraftToolVisible(tool.name, session),
	);
	const result = visible.length === tools.length ? tools : visible;
	views[view] = result;
	draftToolViews.set(tools, views);
	return result;
}

function getCacheKey(userId: string, organizationId: string | null): string {
	return `${userId}:${organizationId ?? "personal"}`;
}

/**
 * Sanitize a server name into a valid tool name prefix.
 * Converts to lowercase, replaces non-alphanumeric chars with underscores.
 */
function sanitizePrefix(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "_")
		.replace(/_+/g, "_")
		.replace(/^_|_$/g, "")
		.slice(0, 30);
}

/**
 * Get the aggregated tools for a user session: the platform tools and the
 * connected servers' tools, narrowed to the session's server selection
 * (`GatewaySession.serverSelection`) by `selectionAllowsTool`. The returned
 * `servers` keep only the servers the selection names, so a deselected
 * server's prefix resolves to nothing for a caller that executes through them.
 */
export async function getAggregatedTools(
	session: GatewaySession,
): Promise<{ tools: GatewayToolDefinition[]; servers: ConnectedServerInfo[] }> {
	// A session bound to one project is offered that project's platform tools
	// and no connected server's: those belong to the person and the
	// organization, with no tie to a project. It never reaches the discovery
	// below, and so never reads or fills the shared cache.
	if (boundProjectId(session) !== null) {
		const { PLATFORM_TOOL_DEFINITIONS } = await import("./platform-tools");
		return {
			tools: dashboardToolsVisibleToSession(
				projectBoundTools(PLATFORM_TOOL_DEFINITIONS),
				session,
			),
			servers: [],
		};
	}

	// Fabric's own agent runtime is offered the platform tools its scopes reach
	// and no connected server's: the agent already has the person's servers
	// through its own connections, and discovering them here would connect to
	// every one on each turn.
	if (session.credential === "service") {
		const { PLATFORM_TOOL_DEFINITIONS, platformToolScope } = await import(
			"./platform-tools"
		);
		// A meeting's live turn holds reads only, yet proposes the changes it
		// is asked for, so a session pinned to a project lists what the
		// ceiling reaches there. A call is still held to the grant's scopes.
		const pinned = pinnedProjectId(session);
		const listed =
			pinned === null
				? session.scopes
				: serviceSessionScopes({
						projectId: pinned,
						scopes: SERVICE_GRANT_MAX_SCOPES,
					});
		const reachable = PLATFORM_TOOL_DEFINITIONS.filter(
			(tool) =>
				serviceSessionHasTool(session, tool.name) &&
				scopeSatisfied(
					listed,
					platformToolScope(tool.name),
					session.credential,
				),
		);
		return {
			// A session limited to a meeting's project is offered its portal
			// and runtime-family tools and no other, whatever its scopes reach.
			tools: pinned === null ? reachable : pinnedSessionTools(reachable),
			servers: [],
		};
	}

	const full = await getFullToolList(session);
	return applyServerSelection(
		{
			...full,
			tools: dashboardToolsVisibleToSession(
				toolsVisibleToSession(full.tools, session),
				session,
			),
		},
		session,
	);
}

/**
 * The connected servers this person has in this organization, with the tools
 * each offers, before any server selection. For a caller that is itself the
 * check on what a tool may do (a page's declared connected read) and that runs
 * the tool it found here through `executeConnectedServerTool`, which holds the
 * call to the session's selection.
 */
export async function getConnectedServers(
	owner: ToolListOwner,
): Promise<ConnectedServerInfo[]> {
	return (await getFullToolList(owner)).servers;
}

/**
 * Every platform tool and every discoverable connected server's tools for this
 * person and organization, from the shared cache or freshly discovered. The
 * cache is read and written only here, with the full list, never a selection's.
 */
async function getFullToolList(
	owner: ToolListOwner,
): Promise<{ tools: GatewayToolDefinition[]; servers: ConnectedServerInfo[] }> {
	const cacheKey = getCacheKey(owner.userId, owner.organizationId);
	const cached = toolListCache.get(cacheKey);

	if (cached && Date.now() - cached.cachedAt < TOOL_CACHE_TTL_MS) {
		// Within the TTL the entry is used only while the connections still
		// map the same prefixes to the same ids. A failure of this query
		// propagates; it does not fall back to the entry.
		const { listMcpConfigRoutingForTenant } = await import(
			"@repo/database"
		);
		const current = await listMcpConfigRoutingForTenant({
			userId: owner.userId,
			organizationId: owner.organizationId,
		});
		if (
			fingerprintServerPrefixes(assignServerPrefixes(current)) ===
			cached.routingFingerprint
		) {
			return { tools: cached.tools, servers: cached.servers };
		}
	}

	// Build fresh tool list
	const { PLATFORM_TOOL_DEFINITIONS } = await import("./platform-tools");
	const { servers: connectedServers, routingFingerprint } =
		await discoverConnectedServerTools(owner);

	// Build namespaced tools from connected servers
	const connectedTools: GatewayToolDefinition[] = [];
	for (const server of connectedServers) {
		for (const tool of server.tools) {
			const annotations = readMcpToolAnnotations(tool.annotations);
			connectedTools.push({
				name: `${server.toolPrefix}__${tool.name}`,
				description: `[${server.displayName}] ${tool.description || tool.name}`,
				inputSchema: tool.inputSchema || {
					type: "object",
					properties: {},
				},
				...(tool.outputSchema
					? { outputSchema: tool.outputSchema }
					: {}),
				_gateway_source: server.displayName,
				_gateway_config_id: server.configId,
				...(annotations ? { annotations } : {}),
			});
		}
	}

	const allTools = [...PLATFORM_TOOL_DEFINITIONS, ...connectedTools];

	// Cache the full result; a selection is applied after, on the way out.
	toolListCache.set(cacheKey, {
		tools: allTools,
		servers: connectedServers,
		routingFingerprint,
		cachedAt: Date.now(),
	});

	return { tools: allTools, servers: connectedServers };
}

/**
 * Narrow a full tool list to the session's server selection. A session without
 * one gets the list as it is; otherwise the result is new arrays built with
 * `filter`, which leaves the ones passed in, which may be the cache's,
 * untouched.
 */
function applyServerSelection(
	full: { tools: GatewayToolDefinition[]; servers: ConnectedServerInfo[] },
	session: GatewaySession,
): { tools: GatewayToolDefinition[]; servers: ConnectedServerInfo[] } {
	if ((session.serverSelection ?? null) === null) {
		return full;
	}
	return {
		tools: full.tools.filter((tool) =>
			selectionAllowsTool(session, tool.name),
		),
		servers: full.servers.filter((server) =>
			selectionIncludesServer(session, server.toolPrefix),
		),
	};
}

/**
 * The tool prefix of each of the caller's enabled connected servers, as
 * `getAggregatedTools` names their tools — the names a server selection may
 * use besides `fabric`. Read from the connection records only: a server whose
 * tools cannot be discovered right now still has its name.
 */
async function listConnectedServerPrefixes(
	owner: ToolListOwner,
): Promise<string[]> {
	const { listMcpConfigRoutingForTenant } = await import("@repo/database");
	const configs = await listMcpConfigRoutingForTenant({
		userId: owner.userId,
		organizationId: owner.organizationId,
	});
	return assignServerPrefixes(configs).map(({ prefix }) => prefix);
}

/**
 * Whether a parsed selection names only servers and tools this person has in
 * this organization; asked when a session is created with one.
 *
 * - A server must be `fabric` or the prefix of an enabled connection. Checked
 *   against the connection records, so a server that cannot be reached still
 *   counts.
 * - A `fabric` tool must be a platform tool definition.
 * - A connected server's tool is checked against that server's tools when they
 *   can be discovered (the same full list `tools/list` is built from). When the
 *   server is missing from that list — unreachable, timed out, or offering no
 *   tools right now — its tool entries are accepted, so an outage does not fail
 *   the connection; a tool it turns out not to have is then simply not listed.
 *   The list is the same cached mapping from prefix to connection that
 *   `tools/list` and `tools/call` route through, so a `server:tool` entry is
 *   judged by exactly what a later call would reach. `getFullToolList` reuses
 *   a cached list only after its stored prefix-to-connection fingerprint
 *   equals one computed from the connections as they are at that read (Fizzy
 *   #3024), so a rename, add or removal that changes which prefix names which
 *   connection is seen on the next call. A change
 *   made after that check, while the request is still running, is not
 *   covered. The selection narrows what the client sees and grants nothing,
 *   so a stale verdict cannot widen anyone's access.
 *
 * Every problem found is reported together, with the valid names.
 */
export async function validateServerSelection(
	owner: ToolListOwner,
	selection: ServerSelection,
): Promise<{ ok: true } | { ok: false; message: string }> {
	const prefixes = await listConnectedServerPrefixes(owner);
	const unknownServers = unknownServerNames(selection, prefixes);
	if (unknownServers.length > 0) {
		return {
			ok: false,
			message: unknownServerNamesMessage(unknownServers, prefixes),
		};
	}

	const problems: string[] = [];
	const platform = selection.find(
		(entry) => entry.server === PLATFORM_SERVER_NAME,
	);
	if (platform && platform.tools !== "*") {
		const { PLATFORM_TOOL_DEFINITIONS } = await import("./platform-tools");
		const valid = PLATFORM_TOOL_DEFINITIONS.map((tool) => tool.name);
		const unknown = platform.tools.filter((tool) => !valid.includes(tool));
		if (unknown.length > 0) {
			problems.push(
				unknownToolNamesMessage(PLATFORM_SERVER_NAME, unknown, valid),
			);
		}
	}

	const connected = selection.filter(
		(entry) => entry.server !== PLATFORM_SERVER_NAME && entry.tools !== "*",
	);
	if (connected.length > 0) {
		const { servers } = await getFullToolList(owner);
		for (const entry of connected) {
			const server = servers.find((s) => s.toolPrefix === entry.server);
			if (!server || entry.tools === "*") {
				continue;
			}
			const valid = server.tools.map((tool) => tool.name);
			const unknown = entry.tools.filter((tool) => !valid.includes(tool));
			if (unknown.length > 0) {
				problems.push(
					unknownToolNamesMessage(entry.server, unknown, valid),
				);
			}
		}
	}

	return problems.length > 0
		? { ok: false, message: problems.join(" ") }
		: { ok: true };
}

/**
 * Name each enabled connection's tool prefix, in the order given, appending a
 * counter to a prefix already taken (`github`, `github_2`). The one place
 * prefixes are assigned, so the names a selection is checked against and the
 * names the tools are listed under cannot drift apart.
 *
 * `fabric` starts out taken: it is the platform tools' name in a server
 * selection, so a connection named "Fabric" gets `fabric_2`.
 */
function assignServerPrefixes<
	Config extends {
		enabled: boolean;
		displayName?: string | null;
		mcpServer?: { name?: string | null } | null;
	},
>(
	configs: Config[],
): Array<{ config: Config; serverName: string; prefix: string }> {
	const assigned: Array<{
		config: Config;
		serverName: string;
		prefix: string;
	}> = [];
	// Track used prefixes to avoid collisions
	const usedPrefixes = new Set<string>([PLATFORM_SERVER_NAME]);

	for (const config of configs) {
		if (!config.enabled) {
			continue;
		}

		const serverName =
			config.displayName || config.mcpServer?.name || "unknown";
		let prefix = sanitizePrefix(serverName);

		// Handle duplicate prefixes by appending a counter
		if (usedPrefixes.has(prefix)) {
			let counter = 2;
			while (usedPrefixes.has(`${prefix}_${counter}`)) {
				counter++;
			}
			prefix = `${prefix}_${counter}`;
		}
		usedPrefixes.add(prefix);
		assigned.push({ config, serverName, prefix });
	}

	return assigned;
}

/**
 * The prefix-to-connection mapping as a string that is equal for two sets of
 * connection rows exactly when they assign the same prefix to the same
 * connection id. Built from `assignServerPrefixes` output, so it follows the
 * same enabled filter, naming and collision rules as the tool list.
 */
function fingerprintServerPrefixes(
	assigned: Array<{ config: { id: string }; prefix: string }>,
): string {
	return assigned
		.map(({ config, prefix }) => `${prefix}=${config.id}`)
		.join("|");
}

/**
 * Discover tools from all connected MCP servers for this tenant.
 * Uses cached tool schemas from MCPConfig for performance.
 *
 * Also returns the fingerprint of the connection rows loaded here, which is
 * the one the cache entry is stored with, so a rename that lands while this
 * runs differs from it on the next read.
 */
async function discoverConnectedServerTools(
	session: ToolListOwner,
): Promise<{ servers: ConnectedServerInfo[]; routingFingerprint: string }> {
	const { listMcpConfigsForTenant } = await import("@repo/database");

	const configs = await listMcpConfigsForTenant({
		userId: session.userId,
		organizationId: session.organizationId,
	});

	const servers: ConnectedServerInfo[] = [];
	const assigned = assignServerPrefixes(configs);
	const CACHE_STALE_MS = 24 * 60 * 60 * 1000; // 24 hours

	// Discover tools across all connected servers in parallel (bounded by Promise.allSettled)
	// so N uncached servers take max(latency) instead of sum(latency).
	const discoveredEntries = await Promise.allSettled(
		assigned.map(async ({ config, serverName, prefix }) => {
			// Use cached tools if available and not stale (24 hour TTL for cache)
			const cachedTools = config.cachedTools as Array<{
				name: string;
				description?: string;
				inputSchema?: Record<string, unknown>;
				outputSchema?: Record<string, unknown>;
				annotations?: ToolAnnotations;
			}> | null;

			const cacheAge = config.toolsCachedAt
				? Date.now() - new Date(config.toolsCachedAt).getTime()
				: Number.POSITIVE_INFINITY;

			if (
				cachedTools &&
				Array.isArray(cachedTools) &&
				cachedTools.length > 0 &&
				cacheAge < CACHE_STALE_MS
			) {
				return {
					configId: config.id,
					displayName: serverName,
					toolPrefix: prefix,
					tools: cachedTools,
				} satisfies ConnectedServerInfo;
			}

			// Try live tool discovery (with timeout to avoid blocking)
			try {
				const liveTools = await discoverToolsLive(config.id, session);
				if (liveTools.length > 0) {
					return {
						configId: config.id,
						displayName: serverName,
						toolPrefix: prefix,
						tools: liveTools,
					} satisfies ConnectedServerInfo;
				}
				return null;
			} catch (error) {
				// If live discovery fails, use whatever cached tools exist (even if stale)
				console.warn("[MCP Gateway] Failed to discover tools:", {
					serverName,
					error: error instanceof Error ? error.message : error,
					stack: error instanceof Error ? error.stack : undefined,
				});
				if (
					cachedTools &&
					Array.isArray(cachedTools) &&
					cachedTools.length > 0
				) {
					return {
						configId: config.id,
						displayName: serverName,
						toolPrefix: prefix,
						tools: cachedTools,
					} satisfies ConnectedServerInfo;
				}
				return null;
			}
		}),
	);

	for (const entry of discoveredEntries) {
		if (entry.status === "fulfilled" && entry.value !== null) {
			servers.push(entry.value);
		}
	}

	return {
		servers,
		routingFingerprint: fingerprintServerPrefixes(assigned),
	};
}

/**
 * Live tool discovery from an MCP server.
 * Uses getCachedMcpClientForConfig for connection reuse.
 * Has a 10-second timeout to avoid blocking the tools/list response.
 */
async function discoverToolsLive(
	configId: string,
	session: ToolListOwner,
): Promise<
	Array<{
		name: string;
		description?: string;
		inputSchema?: Record<string, unknown>;
		outputSchema?: Record<string, unknown>;
		annotations?: ToolAnnotations;
	}>
> {
	const { getCachedMcpClientForConfig } = await import("@repo/mcp");
	const { updateMcpConfigToolCache } = await import("@repo/database");

	const DISCOVERY_TIMEOUT_MS = 10_000;

	const discoveryPromise = async () => {
		const siteUrl =
			process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3001";
		const { client } = await getCachedMcpClientForConfig({
			configId,
			userId: session.userId,
			organizationId: session.organizationId || undefined,
			redirectUri: `${siteUrl}/api/mcp/oauth/callback`,
			// Only lists the server's tools.
			access: "read",
		});

		const toolsMap = await client.tools();
		const tools: Array<{
			name: string;
			description?: string;
			inputSchema?: Record<string, unknown>;
			outputSchema?: Record<string, unknown>;
			annotations?: ToolAnnotations;
		}> = [];

		for (const [name, tool] of Object.entries(toolsMap)) {
			const t = tool as {
				description?: string;
				inputSchema?: unknown;
				outputSchema?: unknown;
				metadata?: { annotations?: unknown; outputSchema?: unknown };
			};
			const rawOutputSchema = t.outputSchema ?? t.metadata?.outputSchema;
			const outputSchema =
				rawOutputSchema &&
				typeof rawOutputSchema === "object" &&
				!Array.isArray(rawOutputSchema)
					? normalizeInputSchema(rawOutputSchema)
					: undefined;
			tools.push({
				name,
				description: t.description,
				inputSchema: normalizeInputSchema(t.inputSchema),
				...(outputSchema ? { outputSchema } : {}),
				annotations: readMcpToolAnnotations(t.metadata?.annotations),
			});
		}

		// Update cache in the background
		updateMcpConfigToolCache({
			configId,
			tools: tools.map((t) => ({
				name: t.name,
				description: t.description ?? null,
				inputSchema: t.inputSchema ?? null,
				...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
				annotations: t.annotations ?? null,
			})),
		}).catch(() => {});

		return tools;
	};

	const timeoutPromise = new Promise<never>((_, reject) => {
		setTimeout(
			() => reject(new Error("Tool discovery timeout")),
			DISCOVERY_TIMEOUT_MS,
		);
	});

	return Promise.race([discoveryPromise(), timeoutPromise]);
}

export type AuthorizedConnectedServerToolCall = {
	namespacedToolName: string;
	originalToolName: string;
	projectId?: string | null;
	args: Record<string, unknown>;
	configId: string;
	displayName: string;
	execute: (args: unknown, ctx: unknown) => Promise<unknown>;
};

export type ConnectedServerToolAuthorization =
	| { ok: true; context: AuthorizedConnectedServerToolCall }
	| { ok: false; result: ToolCallResult };

function connectedToolError(
	error: string,
	details: Record<string, unknown> = {},
): ToolCallResult {
	return {
		content: [
			{ type: "text", text: JSON.stringify({ error, ...details }) },
		],
		isError: true,
	};
}

/**
 * Resolve and authorize a connected-server call through the same client/config
 * path execution uses. This checks the live config permission and tool list but
 * does not invoke the upstream tool.
 */
export async function authorizeConnectedServerTool(
	namespacedToolName: string,
	args: Record<string, unknown>,
	session: GatewaySession,
	servers: ConnectedServerInfo[],
): Promise<ConnectedServerToolAuthorization> {
	// Never on a session bound to one project, whatever reached this far: a
	// connected server is the person's and the organization's, and has no
	// project to be held to.
	if (boundProjectId(session) !== null) {
		return {
			ok: false,
			result: connectedToolError(
				"Connected server tools are not available on a connection to one project.",
			),
		};
	}

	// Nor a tool the session's selection leaves out, checked here as well as
	// in the gateway's tools/call routing so no caller of this function can
	// reach a deselected tool's upstream.
	if (!selectionAllowsTool(session, namespacedToolName)) {
		return {
			ok: false,
			result: connectedToolError(
				selectionRefusalMessage(namespacedToolName),
			),
		};
	}

	// Parse prefix__toolName
	const separatorIndex = namespacedToolName.indexOf("__");
	if (separatorIndex === -1) {
		return {
			ok: false,
			result: connectedToolError(
				`Invalid tool name: ${namespacedToolName}`,
			),
		};
	}

	const prefix = namespacedToolName.slice(0, separatorIndex);
	const originalToolName = namespacedToolName.slice(separatorIndex + 2);

	// Find the server by prefix
	const server = servers.find((s) => s.toolPrefix === prefix);
	if (!server) {
		return {
			ok: false,
			result: connectedToolError(
				`No connected server found for prefix "${prefix}"`,
			),
		};
	}

	// Execute via MCP client
	try {
		const { getCachedMcpClientForConfig, invalidateMcpClientCache } =
			await import("@repo/mcp");

		const siteUrl =
			process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3001";
		const clientOpts = {
			configId: server.configId,
			userId: session.userId,
			organizationId: session.organizationId || undefined,
			redirectUri: `${siteUrl}/api/mcp/oauth/callback`,
			// Executes a tool.
			access: "connect" as const,
		};

		let client: Awaited<
			ReturnType<typeof getCachedMcpClientForConfig>
		>["client"];
		let tools: Record<string, unknown>;

		try {
			const result = await getCachedMcpClientForConfig(clientOpts);
			client = result.client;
			tools = await client.tools();
		} catch {
			// Retry with fresh connection
			await invalidateMcpClientCache(
				server.configId,
				session.userId,
				session.organizationId || undefined,
			).catch(() => {});

			const retry = await getCachedMcpClientForConfig({
				...clientOpts,
				forceNew: true,
			});
			client = retry.client;
			tools = await retry.client.tools();
		}

		const tool = (
			tools as Record<
				string,
				{ execute?: (args: unknown, ctx: unknown) => Promise<unknown> }
			>
		)[originalToolName];
		if (!tool?.execute) {
			return {
				ok: false,
				result: connectedToolError(
					`Tool "${originalToolName}" not found on ${server.displayName}`,
					{ availableTools: Object.keys(tools) },
				),
			};
		}

		return {
			ok: true,
			context: {
				namespacedToolName,
				originalToolName,
				projectId: session.projectId,
				args,
				configId: server.configId,
				displayName: server.displayName,
				execute: tool.execute.bind(tool),
			},
		};
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Tool execution failed";
		console.error("[MCP Gateway] Connected tool error:", {
			namespacedToolName,
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
		return {
			ok: false,
			result: connectedToolError(message),
		};
	}
}

/** Invoke a connected tool after {@link authorizeConnectedServerTool}. */
export async function executeAuthorizedConnectedServerTool({
	namespacedToolName,
	originalToolName,
	projectId,
	args,
	execute,
}: AuthorizedConnectedServerToolCall): Promise<ToolCallResult> {
	try {
		const executeFn = () =>
			execute(args, {
				toolCallId: `${namespacedToolName}-${Date.now()}`,
				messages: [],
			});
		const mcpModule = await import("@repo/mcp");
		const callMcpToolFn =
			projectId && "callMcpTool" in mcpModule
				? mcpModule.callMcpTool
				: undefined;
		const result =
			typeof callMcpToolFn === "function"
				? await callMcpToolFn({
						toolName: originalToolName,
						projectId,
						execute: executeFn,
					})
				: await executeFn();
		return parseMcpToolResult(result);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Tool execution failed";
		console.error("[MCP Gateway] Connected tool error:", {
			namespacedToolName,
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
		return connectedToolError(message);
	}
}

/** Authorize and execute one connected-server tool call. */
export async function executeConnectedServerTool(
	namespacedToolName: string,
	args: Record<string, unknown>,
	session: GatewaySession,
	servers: ConnectedServerInfo[],
): Promise<ToolCallResult> {
	const authorization = await authorizeConnectedServerTool(
		namespacedToolName,
		args,
		session,
		servers,
	);
	return authorization.ok
		? executeAuthorizedConnectedServerTool(authorization.context)
		: authorization.result;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Normalize MCP input schema - handles wrapped { jsonSchema: {...} } format.
 */
function normalizeInputSchema(schema: unknown): Record<string, unknown> {
	if (!schema || typeof schema !== "object") {
		return { type: "object", properties: {} };
	}

	const s = schema as Record<string, unknown>;
	if ("jsonSchema" in s && s.jsonSchema && typeof s.jsonSchema === "object") {
		return s.jsonSchema as Record<string, unknown>;
	}

	return s as Record<string, unknown>;
}

const MAX_TOOL_TEXT_CHARS = 100_000;

function truncateToolText(text: string): string {
	if (text.length <= MAX_TOOL_TEXT_CHARS) {
		return text;
	}
	return `${text.slice(0, MAX_TOOL_TEXT_CHARS)}\n\n[Truncated ${text.length - MAX_TOOL_TEXT_CHARS} characters to protect context window]`;
}

function normalizeContentBlock(
	block: unknown,
): ToolCallResult["content"][number] | null {
	if (!block || typeof block !== "object" || Array.isArray(block)) {
		return null;
	}
	const item = block as Record<string, unknown>;
	if (item.type === "text" && typeof item.text === "string") {
		return {
			type: "text",
			text: truncateToolText(item.text),
		};
	}
	if (
		item.type === "image" ||
		item.type === "audio" ||
		item.type === "resource" ||
		item.type === "resource_link"
	) {
		return {
			...item,
			type: item.type,
			text: typeof item.text === "string" ? item.text : "",
		} as ToolCallResult["content"][number];
	}
	return null;
}

/**
 * Parse MCP tool result into gateway format, preserving multi-block content,
 * non-text blocks (image, audio, resource, resource_link), structuredContent,
 * and _meta, while truncating oversized text payloads (>100 KB).
 */
export function parseMcpToolResult(result: unknown): ToolCallResult {
	if (result && typeof result === "object" && !Array.isArray(result)) {
		const obj = result as Record<string, unknown>;
		const extraFields: Pick<ToolCallResult, "structuredContent" | "_meta"> =
			{
				...(obj.structuredContent !== undefined
					? { structuredContent: obj.structuredContent }
					: {}),
				...(obj._meta &&
				typeof obj._meta === "object" &&
				!Array.isArray(obj._meta)
					? { _meta: obj._meta as Record<string, unknown> }
					: {}),
			};

		if (obj.isError === true) {
			const blocks = Array.isArray(obj.content)
				? obj.content
						.map(normalizeContentBlock)
						.filter(
							(b): b is ToolCallResult["content"][number] =>
								b !== null,
						)
				: [];
			return {
				content:
					blocks.length > 0
						? blocks
						: [
								{
									type: "text",
									text: "MCP tool returned an error",
								},
							],
				isError: true,
				...extraFields,
			};
		}

		if (Array.isArray(obj.content)) {
			const blocks = obj.content
				.map(normalizeContentBlock)
				.filter(
					(b): b is ToolCallResult["content"][number] => b !== null,
				);
			if (blocks.length > 0) {
				return {
					content: blocks,
					...extraFields,
				};
			}
		}
	}

	if (Array.isArray(result)) {
		const blocks = result
			.map(normalizeContentBlock)
			.filter((b): b is ToolCallResult["content"][number] => b !== null);
		if (blocks.length > 0) {
			return { content: blocks };
		}
	}

	// Fallback: stringify the result
	return {
		content: [
			{
				type: "text",
				text: truncateToolText(
					typeof result === "string"
						? result
						: (JSON.stringify(result, null, 2) ?? "null"),
				),
			},
		],
	};
}
