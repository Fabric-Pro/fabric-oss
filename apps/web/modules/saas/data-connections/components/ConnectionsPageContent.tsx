"use client";

import { isGitLabPersonalMcpServerKey } from "@repo/database/prisma/queries/lib/gitlab-personal-keys";
import { McpServerIcon } from "@saas/mcp/components/McpServerIcon";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { useMonitoringFeatureFlag } from "@saas/shared/lib/use-monitoring-feature-flag";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@ui/components/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Input } from "@ui/components/input";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { cn } from "@ui/lib";
import { ChevronDown, Plus, Search, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { useConnections } from "../hooks/useConnections";
import { useDropboxAvailability } from "../hooks/useDropboxAvailability";
import { useProviderHealth } from "../hooks/useProviderHealth";
import {
	ACTION_ONLY_PROVIDERS,
	getActionOnlyProviderPlugin,
} from "../lib/action-only-providers";
import {
	gitlabStateFromIntegrationList,
	isSearchSourceConnected,
	providerConnectedInIntegrationList,
	rowShowsProviderConnected,
} from "../lib/provider-connection-state";
import {
	matchesStatusFilter,
	resolveProviderHealth,
	type StatusFilterValue,
} from "../lib/provider-health-filter";
import {
	type DataConnectionProvider,
	getProviderMetadata,
	isHiddenIntegrationProvider,
	PROVIDER_CATEGORIES,
} from "../lib/providers";
import { ActionOnlyProviderCard } from "./ActionOnlyProviderCard";
import { IntegrationTile, ProviderCard } from "./ProviderCard";
import { RequestConnectionDialog } from "./RequestConnectionDialog";

// Start with the tools teams use for code, issues and meeting context.
const directoryGroups = [...PROVIDER_CATEGORIES].sort((a, b) => {
	const priority = (id: string) =>
		id === "development" ? 0 : id === "communication" ? 1 : 2;
	return priority(a.id) - priority(b.id);
});

type McpRegistryServer = {
	id: string;
	key?: string | null;
	name?: string | null;
	description?: string | null;
	category?: string | null;
	iconUrl?: string | null;
	docsUrl?: string | null;
	repositoryUrl?: string | null;
	defaultUrl?: string | null;
};

function mapActionProviderToDataConnectionProvider(
	provider: string,
): DataConnectionProvider | null {
	switch (provider) {
		case "ASANA":
			return "ASANA";
		case "BITBUCKET":
			return "BITBUCKET";
		case "CLICKUP":
			return "CLICKUP";
		case "CONFLUENCE":
			return "CONFLUENCE";
		case "GITHUB":
			return "GITHUB";
		case "GITLAB":
			return "GITLAB";
		case "GMAIL":
			return "GMAIL";
		case "GOOGLE_DRIVE":
			return "GOOGLE_DRIVE";
		case "HUBSPOT":
			return "HUBSPOT";
		case "INTERCOM":
			return "INTERCOM";
		case "JIRA":
			return "JIRA";
		case "LINEAR":
			return "LINEAR";
		case "MICROSOFT_GRAPH":
			return "TEAMS";
		case "NOTION":
			return "NOTION";
		case "SALESFORCE":
			return "SALESFORCE";
		case "SLACK":
			return "SLACK";
		case "ZENDESK":
			return "ZENDESK";
		default:
			return null;
	}
}

type CapabilityFilter = "all" | "search" | "actions" | "hybrid";

const STATUS_FILTER_OPTIONS: ReadonlyArray<{
	value: StatusFilterValue;
	label: string;
}> = [
	{ value: "all", label: "Any status" },
	{ value: "operational", label: "Operational" },
	{ value: "degraded", label: "Degraded" },
	{ value: "outage", label: "Outage" },
	{ value: "unknown", label: "Unknown" },
];

interface ConnectionsPageContentProps {
	organizationId?: string | null;
	view?: "all" | "integrations";
	/**
	 * Where provider and action detail pages live. They stay under Settings;
	 * only the catalogue itself moved to its own page.
	 */
	settingsBasePath: string;
	/**
	 * The catalogue page's own path, for links that change its tab. Defaults
	 * to `settingsBasePath` for callers that still render it there.
	 */
	basePath?: string;
	apiKeysHref: string;
	requestConnectionEnabled?: boolean;
}

export function ConnectionsPageContent({
	settingsBasePath,
	basePath = settingsBasePath,
	apiKeysHref,
	view = "all",
	organizationId: routeOrg,
	requestConnectionEnabled = false,
}: ConnectionsPageContentProps) {
	const context = useOrganizationContext();
	const organizationId =
		routeOrg === undefined ? context.organizationId : routeOrg;
	const {
		data: connections,
		isLoading,
		error,
		refetch,
	} = useConnections({ organizationId, refreshOnReturn: true });
	const [query, setQuery] = useState("");
	const [capabilityFilter, setCapabilityFilter] =
		useState<CapabilityFilter>("all");
	const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("all");
	const browseRequested = useRef(false);
	const searchRef = useRef<HTMLInputElement>(null);

	const healthBadgesEnabled = useMonitoringFeatureFlag(
		"feature-integration-health-badges",
	);
	const { byProviderKey: healthByProviderKey } = useProviderHealth({
		enabled: healthBadgesEnabled,
	});

	const {
		data: actionIntegrations,
		error: actionError,
		refetch: retryActions,
	} = useQuery({
		enabled: Boolean(organizationId),
		refetchOnWindowFocus: "always",
		queryKey: ["workflow-integration-status", organizationId],
		queryFn: async () => {
			const result = await orpcClient.workflows.integrations.listStatus({
				organizationId: organizationId ?? null,
			});
			return result.integrations;
		},
	});

	// GitLab's provider-level state is the person's own connection, the one
	// every GitLab screen reports; a workflow-scoped GitLab credential, the
	// OAuth app row or another member's row never makes it connected
	// (`../lib/provider-connection-state`).
	const gitlabState = useMemo(
		() => gitlabStateFromIntegrationList(actionIntegrations),
		[actionIntegrations],
	);

	// The search sources that work now, by the one rule the tiles and the
	// header count share: not EXPIRED or PENDING, and for GitLab only while
	// the person's GitLab is connected. A disconnect keeps its source,
	// EXPIRED; that source stays listed on the provider's own page.
	const connectedSearchSources = useMemo(
		() =>
			(connections ?? []).filter((connection) =>
				isSearchSourceConnected(connection, gitlabState),
			),
		[connections, gitlabState],
	);

	const searchConnectedProviders = useMemo(
		() =>
			new Set<DataConnectionProvider>(
				connectedSearchSources.map((connection) => connection.provider),
			),
		[connectedSearchSources],
	);

	const dropboxAvailable = useDropboxAvailability(organizationId).available;

	const actionConnectedProviders = useMemo(() => {
		const providers = new Set<DataConnectionProvider>();
		for (const integration of actionIntegrations ?? []) {
			if (!rowShowsProviderConnected(integration)) {
				continue;
			}
			const mappedProvider = mapActionProviderToDataConnectionProvider(
				integration.provider,
			);
			if (mappedProvider) {
				providers.add(mappedProvider);
			}
		}
		if (gitlabState === "connected") {
			providers.add("GITLAB");
		}
		return providers;
	}, [actionIntegrations, gitlabState]);

	// Dropbox is not an actions connector: the person's own Dropbox row
	// (Fizzy #2808) lights only its tile, never the actions count or filter,
	// and only while the tile is shown.
	const dropboxConnected = useMemo(
		() =>
			dropboxAvailable &&
			providerConnectedInIntegrationList(actionIntegrations, "DROPBOX"),
		[actionIntegrations, dropboxAvailable],
	);

	// A stored action connection whose grant died (GitLab reports
	// `connectionState: "needs-reconnect"`): shown as needing a reconnect,
	// not as connected and not as absent.
	const actionReconnectProviders = useMemo(() => {
		const providers = new Set<DataConnectionProvider>();
		if (gitlabState === "needs-reconnect") {
			providers.add("GITLAB");
		}
		return providers;
	}, [gitlabState]);

	const connectedActionOnlyTypes = useMemo(() => {
		const types = new Set<(typeof ACTION_ONLY_PROVIDERS)[number]["type"]>();
		for (const integration of actionIntegrations ?? []) {
			if (!rowShowsProviderConnected(integration)) {
				continue;
			}
			const entry = ACTION_ONLY_PROVIDERS.find(
				(candidate) => candidate.type === integration.provider,
			);
			if (entry) {
				types.add(entry.type);
			}
		}
		return types;
	}, [actionIntegrations]);

	const linearIntegrationEnabled = useFeatureFlag("LINEAR_INTEGRATION");

	const allProviders = useMemo(
		() =>
			PROVIDER_CATEGORIES.flatMap((c) => c.providers).filter(
				(p) =>
					(linearIntegrationEnabled || p !== "LINEAR") &&
					// Before the hidden-provider override below: a stored
					// Dropbox connection never brings the tile back while
					// document folders are off or Dropbox is not set up.
					(dropboxAvailable || p !== "DROPBOX") &&
					(!isHiddenIntegrationProvider(p) ||
						searchConnectedProviders.has(p) ||
						actionConnectedProviders.has(p)),
			),
		[
			linearIntegrationEnabled,
			dropboxAvailable,
			searchConnectedProviders,
			actionConnectedProviders,
		],
	);

	/*
	 * The status filter only earns its row once the registry knows
	 * something. On a fresh workspace every provider is "unknown", and a
	 * filter whose only populated bucket is Unknown is noise.
	 */
	const hasKnownHealth = useMemo(
		() =>
			healthBadgesEnabled &&
			allProviders.some((provider) => {
				const health = resolveProviderHealth(
					provider,
					healthByProviderKey,
				);
				return health !== "UNKNOWN" && health !== "NOT_CONFIGURED";
			}),
		[healthBadgesEnabled, allProviders, healthByProviderKey],
	);

	const filteredProviders = useMemo(() => {
		const normalizedQuery = query.trim().toLowerCase();

		return allProviders.filter((provider) => {
			const metadata = getProviderMetadata(provider);
			const matchesQuery =
				!normalizedQuery ||
				metadata.name.toLowerCase().includes(normalizedQuery) ||
				metadata.description.toLowerCase().includes(normalizedQuery) ||
				metadata.dataTypes.some((type) =>
					type.toLowerCase().includes(normalizedQuery),
				);

			if (!matchesQuery) {
				return false;
			}

			const hasSearch = searchConnectedProviders.has(provider);
			const hasAction = actionConnectedProviders.has(provider);

			if (capabilityFilter === "search" && !hasSearch) {
				return false;
			}
			if (capabilityFilter === "actions" && !hasAction) {
				return false;
			}
			if (capabilityFilter === "hybrid" && !(hasSearch && hasAction)) {
				return false;
			}

			// Status filter -- only applies when the badges feature is on
			// AND the user has narrowed past "all". With the flag off, the
			// filter chips are never rendered, so this branch only runs
			// when the user actively picked a non-`all` status.
			if (
				healthBadgesEnabled &&
				hasKnownHealth &&
				!matchesStatusFilter(
					provider,
					statusFilter,
					healthByProviderKey,
				)
			) {
				return false;
			}

			return true;
		});
	}, [
		allProviders,
		capabilityFilter,
		query,
		searchConnectedProviders,
		actionConnectedProviders,
		statusFilter,
		hasKnownHealth,
		healthBadgesEnabled,
		healthByProviderKey,
	]);

	const {
		data: mcpServers = [],
		error: registryError,
		refetch: retryRegistry,
	} = useQuery({
		queryKey: ["connections", "mcp-registry", organizationId ?? "user"],
		queryFn: () =>
			orpcClient.mcp.registry.list({ organizationId, includeAll: true }),
		enabled: Boolean(organizationId) && view !== "integrations",
		staleTime: 5 * 60 * 1000,
	});
	const showStatus = healthBadgesEnabled && hasKnownHealth;
	const filtered =
		capabilityFilter !== "all" || (showStatus && statusFilter !== "all");
	const filteredMcpServers = useMemo(() => {
		if (view === "integrations" || filtered) {
			return [];
		}
		const normalizedQuery = query.trim().toLowerCase();
		return (mcpServers as McpRegistryServer[]).filter(
			(server) =>
				(!normalizedQuery ||
					(server.name ?? "")
						.toLowerCase()
						.includes(normalizedQuery) ||
					(server.description ?? "")
						.toLowerCase()
						.includes(normalizedQuery)) &&
				(linearIntegrationEnabled || server.key !== "linear-remote"),
		);
	}, [linearIntegrationEnabled, mcpServers, query, filtered, view]);

	const mcpGroups = useMemo(() => {
		const groups = new Map<string, McpRegistryServer[]>();
		for (const server of filteredMcpServers) {
			const category = server.category?.trim() || "Other MCP servers";
			groups.set(category, [...(groups.get(category) ?? []), server]);
		}
		return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
	}, [filteredMcpServers]);

	const filteredActionOnly = useMemo(() => {
		const normalizedQuery = query.trim().toLowerCase();

		return ACTION_ONLY_PROVIDERS.filter((entry) => {
			const plugin = getActionOnlyProviderPlugin(entry.type);
			if (!plugin) {
				return false;
			}

			const matchesQuery =
				!normalizedQuery ||
				plugin.label.toLowerCase().includes(normalizedQuery) ||
				plugin.description.toLowerCase().includes(normalizedQuery) ||
				entry.keywords.some((keyword) =>
					keyword.toLowerCase().includes(normalizedQuery),
				);

			if (!matchesQuery) {
				return false;
			}

			const isConnected = connectedActionOnlyTypes.has(entry.type);

			// Action-only providers have no search/sync capability and no
			// health-registry row: "search"/"hybrid" never match, and any
			// non-"all" status filter hides them (they only surface under
			// "Any status").
			if (
				capabilityFilter === "search" ||
				capabilityFilter === "hybrid"
			) {
				return false;
			}
			if (capabilityFilter === "actions" && !isConnected) {
				return false;
			}
			if (
				healthBadgesEnabled &&
				hasKnownHealth &&
				statusFilter !== "all"
			) {
				return false;
			}

			return true;
		});
	}, [
		query,
		capabilityFilter,
		connectedActionOnlyTypes,
		healthBadgesEnabled,
		hasKnownHealth,
		statusFilter,
	]);

	const total =
		filteredProviders.length +
		filteredActionOnly.length +
		filteredMcpServers.length;
	const actions =
		actionConnectedProviders.size + connectedActionOnlyTypes.size;
	const clear = () => {
		setQuery("");
		setCapabilityFilter("all");
		setStatusFilter("all");
		searchRef.current?.focus();
	};
	const filters = (
		<Popover>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-onboarding-target="integrations-capability-filter"
					aria-label={filtered ? "Filters applied" : "Filters"}
					className={cn(
						"h-9 shrink-0 gap-1.5 rounded-lg border-border px-3 text-[13px] font-normal shadow-none",
						filtered && "bg-muted",
					)}
				>
					<SlidersHorizontal className="size-4" aria-hidden />
					<span className="hidden sm:inline">Filters</span>
					{filtered && (
						<span className="size-1.5 rounded-full bg-foreground" />
					)}
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label="Filter integrations"
				className="w-60 rounded-xl p-2"
			>
				<fieldset className="grid gap-0.5">
					<legend className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
						Connected integrations
					</legend>
					{(["all", "search", "actions", "hybrid"] as const).map(
						(filter) => (
							<button
								key={filter}
								type="button"
								aria-pressed={capabilityFilter === filter}
								onClick={() => setCapabilityFilter(filter)}
								className="rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted aria-pressed:bg-muted aria-pressed:font-medium"
							>
								{filter === "all"
									? "All connections"
									: filter === "search"
										? "Search"
										: filter === "actions"
											? "Actions"
											: "Search and actions"}
							</button>
						),
					)}
				</fieldset>
				{showStatus && (
					<fieldset
						data-testid="provider-status-filter"
						className="mt-2 grid gap-0.5"
					>
						<legend className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
							Provider status
						</legend>
						{STATUS_FILTER_OPTIONS.map((option) => (
							<button
								key={option.value}
								type="button"
								aria-pressed={statusFilter === option.value}
								onClick={() => setStatusFilter(option.value)}
								className="rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted aria-pressed:bg-muted aria-pressed:font-medium"
							>
								{option.label}
							</button>
						))}
					</fieldset>
				)}
			</PopoverContent>
		</Popover>
	);
	return (
		<div className="min-w-0 space-y-4">
			{!organizationId || isLoading ? (
				<output className="py-6 text-sm text-muted-foreground">
					Loading connections…
				</output>
			) : error || actionError ? (
				<div
					role="alert"
					className="flex items-center gap-3 py-6 text-sm"
				>
					<span>
						{error
							? "Failed to load connections."
							: "Could not check action connections."}
					</span>
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							if (error) {
								void refetch();
							}
							if (actionError) {
								void retryActions();
							}
						}}
					>
						Try again
					</Button>
				</div>
			) : (
				<>
					{view === "all" && registryError && (
						<div
							role="alert"
							className="flex items-center gap-2 text-sm"
						>
							MCP server catalog unavailable.
							<Button
								size="sm"
								variant="outline"
								onClick={() => void retryRegistry()}
							>
								Try again
							</Button>
						</div>
					)}
					<div className="flex min-w-0 flex-wrap items-center gap-2">
						<div
							data-onboarding-target="integrations-search"
							className="relative min-w-[min(100%,11rem)] flex-1 sm:max-w-sm"
						>
							<Search
								aria-hidden
								className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
							/>
							<Input
								ref={searchRef}
								type="search"
								value={query}
								onChange={(event) =>
									setQuery(event.target.value)
								}
								placeholder="Search connections"
								aria-label="Search connections"
								className="h-9 rounded-lg border-border bg-background pl-9 text-[13px] shadow-none focus-visible:border-foreground/60 focus-visible:ring-2 focus-visible:ring-foreground/10"
							/>
						</div>
						{filters}
						<div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
							{requestConnectionEnabled ? (
								<RequestConnectionDialog />
							) : null}
							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<Button
										variant="ghost"
										aria-label="Add connection"
										className="size-9 gap-1.5 rounded-lg bg-foreground p-0 text-[13px] font-medium text-background hover:bg-foreground/85 hover:text-background sm:w-auto sm:px-3"
										data-onboarding-target="integrations-add"
									>
										<Plus aria-hidden className="size-4" />
										<span className="hidden sm:inline">
											Add connection
										</span>
									</Button>
								</DropdownMenuTrigger>
								<DropdownMenuContent
									align="end"
									onCloseAutoFocus={(event) => {
										if (browseRequested.current) {
											event.preventDefault();
											browseRequested.current = false;
											clear();
										}
									}}
								>
									<DropdownMenuItem
										onSelect={() => {
											browseRequested.current = true;
										}}
									>
										Browse integrations
									</DropdownMenuItem>
									<DropdownMenuItem asChild>
										<Link href={`${basePath}?tab=mcp`}>
											Add MCP server
										</Link>
									</DropdownMenuItem>
									<DropdownMenuItem asChild>
										<Link href={apiKeysHref}>
											Create API key
										</Link>
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</div>
					<p
						className={cn(
							"flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground",
							!connectedSearchSources.length &&
								!actions &&
								!filtered &&
								!query &&
								"sr-only",
						)}
					>
						<span>{total} shown</span>
						<span aria-hidden>·</span>
						<span>
							{connectedSearchSources.length} search connected
						</span>
						<span aria-hidden>·</span>
						<span>{actions} actions connected</span>
						{filtered && (
							<button
								type="button"
								className="underline underline-offset-2"
								onClick={() => {
									setCapabilityFilter("all");
									setStatusFilter("all");
								}}
							>
								Clear filters
							</button>
						)}
					</p>
					{total > 0 ? (
						<div className="space-y-4">
							{directoryGroups.map((category) => {
								const providers = category.providers.filter(
									(provider) =>
										filteredProviders.includes(provider),
								);
								const actionOnly = filteredActionOnly.filter(
									(entry) => entry.category === category.id,
								);
								if (
									providers.length + actionOnly.length ===
									0
								) {
									return null;
								}
								return (
									<IntegrationGroup
										key={category.id}
										title={category.name}
									>
										{providers.map((provider) => {
											const hasSearchConnection =
												searchConnectedProviders.has(
													provider,
												);
											const hasActionConnection =
												actionConnectedProviders.has(
													provider,
												);
											const href = `${settingsBasePath}/providers/${provider}`;
											const health = healthBadgesEnabled
												? resolveProviderHealth(
														provider,
														healthByProviderKey,
													)
												: null;
											return (
												<ProviderCard
													key={provider}
													provider={provider}
													href={href}
													hasSearchConnection={
														hasSearchConnection
													}
													hasActionConnection={
														provider === "DROPBOX"
															? dropboxConnected
															: hasActionConnection
													}
													actionNeedsReconnect={actionReconnectProviders.has(
														provider,
													)}
													health={health}
												/>
											);
										})}
										{actionOnly.map((entry) => (
											<ActionOnlyProviderCard
												key={entry.type}
												type={entry.type}
												href={`${settingsBasePath}/actions/${entry.type}`}
												hasConnection={connectedActionOnlyTypes.has(
													entry.type,
												)}
											/>
										))}
									</IntegrationGroup>
								);
							})}
							{mcpGroups.map(([category, servers]) => (
								<IntegrationGroup
									key={`mcp-${category}`}
									title={category}
								>
									{servers.map((server) => (
										<IntegrationTile
											key={server.id}
											scroll={false}
											href={`${basePath}?tab=mcp&server=${encodeURIComponent(server.name ?? server.key ?? server.id)}`}
											icon={
												<McpServerIcon
													name={server.name}
													iconUrl={server.iconUrl}
													docsUrl={server.docsUrl}
													repositoryUrl={
														server.repositoryUrl
													}
													defaultUrl={
														server.defaultUrl
													}
													size={28}
													imageClassName="rounded-[6px] border-0 bg-transparent p-0 shadow-none"
													fallbackClassName="rounded-[6px] border-0 shadow-none"
												/>
											}
											name={
												server.name ??
												server.key ??
												"MCP server"
											}
											description={
												server.description ??
												"Model Context Protocol server"
											}
											// The GitLab personal servers (`gitlab`,
											// `gitlab-official`) hold no credential of
											// their own: they show the person's GitLab
											// connection, as the GitLab provider tile
											// beside them does. Other servers' tiles
											// carry no status here.
											connected={
												isGitLabPersonalMcpServerKey(
													server.key,
												) && gitlabState === "connected"
											}
											needsReconnect={
												isGitLabPersonalMcpServerKey(
													server.key,
												) &&
												gitlabState ===
													"needs-reconnect"
											}
										/>
									))}
								</IntegrationGroup>
							))}
						</div>
					) : (
						<div className="py-10 text-center text-[13px] text-muted-foreground">
							<output>
								No connections match your current filters.
							</output>
							{(query || filtered) && (
								<Button
									variant="ghost"
									size="sm"
									className="mt-2 text-foreground"
									onClick={clear}
								>
									Clear search and filters
								</Button>
							)}
						</div>
					)}
				</>
			)}
		</div>
	);
}

function IntegrationGroup({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<Collapsible defaultOpen>
			<CollapsibleTrigger className="group/heading mb-1 inline-flex items-center gap-1.5 rounded px-1 py-1 text-[13px] font-medium text-muted-foreground hover:text-foreground">
				{title}
				<ChevronDown
					aria-hidden="true"
					className="size-3.5 text-muted-foreground motion-safe:transition-transform group-data-[state=closed]/heading:-rotate-90"
				/>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<div className="grid min-w-0 gap-x-5 gap-y-0.5 md:grid-cols-2">
					{children}
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}
