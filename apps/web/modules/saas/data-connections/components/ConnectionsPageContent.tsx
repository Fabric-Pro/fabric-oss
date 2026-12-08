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
import { cn } from "@ui/lib";
import { ChevronDown, Search } from "lucide-react";
import Link from "next/link";
import { Fragment, type ReactNode, useMemo, useRef, useState } from "react";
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

function _mapDataConnectionProviderToActionProvider(
	provider: DataConnectionProvider,
): string | null {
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
		case "GMAIL":
			return "GMAIL";
		case "GITLAB":
			return "GITLAB";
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
		case "SALESFORCE":
			return "SALESFORCE";
		case "TEAMS":
			return "MICROSOFT_GRAPH";
		case "NOTION":
			return "NOTION";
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
	/** Kept for callers; the add menu now lives on the page itself. */
	addHref?: string;
	/** Which tiles to show: everything, integrations only, or MCP servers only. */
	view?: "all" | "integrations" | "mcp";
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
	/**
	 * Rendered at the start of the toolbar row, opposite the Add connection
	 * menu — the page's type tabs, so the two controls that decide what is on
	 * screen share one line.
	 */
	toolbarStart?: ReactNode;
	/** Rendered under the toolbar, above the catalogue: the MCP tab's own servers. */
	beforeCatalog?: ReactNode;
	requestConnectionEnabled?: boolean;
}

export function ConnectionsPageContent({
	settingsBasePath,
	basePath = settingsBasePath,
	apiKeysHref,
	toolbarStart,
	beforeCatalog,
	view = "all",
	requestConnectionEnabled = false,
}: ConnectionsPageContentProps) {
	const { organizationId } = useOrganizationContext();
	const { data: connections, isLoading, error } = useConnections();
	const [query, setQuery] = useState("");
	const [capabilityFilter, setCapabilityFilter] =
		useState<CapabilityFilter>("all");
	const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("all");
	const searchRef = useRef<HTMLInputElement>(null);

	const healthBadgesEnabled = useMonitoringFeatureFlag(
		"feature-integration-health-badges",
	);
	const { byProviderKey: healthByProviderKey } = useProviderHealth({
		enabled: healthBadgesEnabled,
	});

	const { data: actionIntegrations } = useQuery({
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
		healthBadgesEnabled,
		healthByProviderKey,
	]);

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

	/*
	 * MCP servers from the registry, as tiles beside the integrations, so
	 * the page is one catalogue the way cosmos.augmentcode.com/connector is.
	 * A tile links to the MCP tab to open that server's setup dialog directly.
	 */
	const { data: mcpServers = [] } = useQuery({
		queryKey: ["connections", "mcp-registry", organizationId ?? "user"],
		queryFn: () =>
			orpcClient.mcp.registry.list({ organizationId, includeAll: true }),
		enabled: view !== "integrations",
		staleTime: 5 * 60 * 1000,
	});
	const filteredMcpServers = useMemo(() => {
		if (view === "integrations") {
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
	}, [linearIntegrationEnabled, mcpServers, query, view]);

	/* MCP servers under their registry category, as Cosmos groups its connectors. */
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
			if (healthBadgesEnabled && statusFilter !== "all") {
				return false;
			}

			return true;
		});
	}, [
		query,
		capabilityFilter,
		connectedActionOnlyTypes,
		healthBadgesEnabled,
		statusFilter,
	]);

	// Same key in every branch, so the slot isn't remounted when loading
	// finishes (that would close its dialogs and drop `?server=`).
	const catalogSlot = (
		<Fragment key="before-catalog">{beforeCatalog}</Fragment>
	);

	if (isLoading) {
		return (
			<div className="space-y-5">
				{catalogSlot}
				<div className="py-12 text-sm text-muted-foreground">
					Loading connections…
				</div>
			</div>
		);
	}

	if (error) {
		return (
			<div className="space-y-5">
				{catalogSlot}
				<div className="py-12 text-sm text-destructive">
					Failed to load connections.
				</div>
			</div>
		);
	}

	return (
		<div className="space-y-5">
			{/* Toolbar: what to show on the left, how to add more on the right. */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				{toolbarStart ?? <span aria-hidden="true" />}
				<div className="flex flex-wrap items-center gap-2">
					{requestConnectionEnabled ? (
						<RequestConnectionDialog />
					) : null}
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button data-onboarding-target="integrations-add">
								Add connection
								<ChevronDown
									className="ml-1 size-4"
									aria-hidden="true"
								/>
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuItem
								onSelect={() => {
									searchRef.current?.focus();
									searchRef.current?.scrollIntoView({
										block: "center",
										behavior: "smooth",
									});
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
								<Link href={apiKeysHref}>Create API key</Link>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</div>

			{catalogSlot}

			{/* Filters: one row. Search grows; the capability and status
			    switches sit beside it and wrap under it on narrow screens. */}
			<div className="flex flex-wrap items-center gap-3">
				<div
					data-onboarding-target="integrations-search"
					className="relative w-full min-w-[220px] max-w-sm flex-1"
				>
					<Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						ref={searchRef}
						type="search"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						placeholder="Search connections"
						className="pl-10"
					/>
				</div>
				<fieldset
					data-onboarding-target="integrations-capability-filter"
					className="inline-flex rounded-[8px] border border-border bg-background p-0.5"
				>
					<legend className="sr-only">Capability</legend>
					{(["all", "search", "actions", "hybrid"] as const).map(
						(filter) => (
							<button
								key={filter}
								type="button"
								aria-pressed={capabilityFilter === filter}
								onClick={() => setCapabilityFilter(filter)}
								className={cn(
									"rounded-[6px] px-3 py-1 text-sm transition-colors",
									capabilityFilter === filter
										? "bg-accent text-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{filter === "all"
									? "All"
									: filter === "search"
										? "Search"
										: filter === "actions"
											? "Actions"
											: "Hybrid"}
							</button>
						),
					)}
				</fieldset>
				{healthBadgesEnabled && hasKnownHealth ? (
					<fieldset
						className="inline-flex rounded-[8px] border border-border bg-background p-0.5"
						data-testid="provider-status-filter"
					>
						<legend className="sr-only">Provider status</legend>
						{STATUS_FILTER_OPTIONS.map((option) => (
							<button
								key={option.value}
								type="button"
								onClick={() => setStatusFilter(option.value)}
								aria-pressed={statusFilter === option.value}
								className={cn(
									"rounded-[6px] px-3 py-1 text-sm transition-colors",
									statusFilter === option.value
										? "bg-accent text-foreground"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								{option.label}
							</button>
						))}
					</fieldset>
				) : null}
			</div>

			{/* Counts as one quiet line, not three badges. */}
			<p className="fab-label flex flex-wrap items-center gap-x-2">
				<span>
					{filteredProviders.length + filteredActionOnly.length} shown
				</span>
				<span aria-hidden="true">·</span>
				<span>{connectedSearchSources.length} search connected</span>
				<span aria-hidden="true">·</span>
				<span>
					{actionConnectedProviders.size +
						connectedActionOnlyTypes.size}{" "}
					actions connected
				</span>
			</p>

			{filteredProviders.length +
				filteredActionOnly.length +
				filteredMcpServers.length >
			0 ? (
				<div className="space-y-8">
					{PROVIDER_CATEGORIES.map((category) => {
						if (view === "mcp") {
							return null;
						}
						const providers = category.providers.filter(
							(provider) => filteredProviders.includes(provider),
						);
						const actionOnly = filteredActionOnly.filter(
							(entry) => entry.category === category.id,
						);
						if (providers.length + actionOnly.length === 0) {
							return null;
						}
						return (
							<IntegrationGroup
								key={category.id}
								title={category.name}
							>
								{providers.map((provider) => {
									const hasSearchConnection =
										searchConnectedProviders.has(provider);
									const hasActionConnection =
										actionConnectedProviders.has(provider);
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
											repositoryUrl={server.repositoryUrl}
											defaultUrl={server.defaultUrl}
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
										) && gitlabState === "needs-reconnect"
									}
								/>
							))}
						</IntegrationGroup>
					))}
				</div>
			) : (
				<div className="rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">
					No connections match your current filters.
				</div>
			)}
		</div>
	);
}

/**
 * A category of tiles under a collapsible heading, as on
 * cosmos.augmentcode.com/connector: the name, a chevron, a two-column grid.
 */
function IntegrationGroup({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<Collapsible defaultOpen>
			<CollapsibleTrigger className="group/heading mb-3.5 inline-flex items-center gap-2 text-[14px] font-semibold text-foreground">
				<svg
					viewBox="0 0 24 24"
					fill="none"
					aria-hidden="true"
					className="size-4 shrink-0 text-[#FF3621] dark:text-[#FF6B5B]"
				>
					<path
						d="M12 2.75 3.75 7.35 12 11.95 20.25 7.35 16.5 5.25"
						stroke="currentColor"
						strokeWidth="2.1"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M3.75 10.65v2.7L12 17.95l8.25-4.6v-2.7L12 15.25 3.75 10.65Z"
						stroke="currentColor"
						strokeWidth="1.9"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M3.75 16.55 12 21.25l8.25-4.7v-2.4"
						stroke="currentColor"
						strokeWidth="2.1"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
				{title}
				<ChevronDown
					aria-hidden="true"
					className="size-4 text-muted-foreground transition-transform group-data-[state=closed]/heading:-rotate-90"
				/>
			</CollapsibleTrigger>
			<CollapsibleContent>
				<div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
					{children}
				</div>
			</CollapsibleContent>
		</Collapsible>
	);
}
