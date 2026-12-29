"use client";

import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { CollectionViewSwitch } from "@saas/shared/components/CollectionViewSwitch";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { Spinner } from "@shared/components/Spinner";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, AlertDescription, AlertTitle } from "@ui/components/alert";
import { Button } from "@ui/components/button";
import { SearchInput } from "@ui/components/search-input";

import {
	AlertCircle,
	BadgeCheck,
	BrainIcon,
	CodeIcon,
	FileTextIcon,
	Flame,
	ListChecksIcon,
	Network,
	Plus,
	Search,
	Star,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AgentCard } from "./AgentCard";
import { AgentsHero } from "./AgentsHero";
import { FeaturedAgentCard } from "./FeaturedAgentCard";
import { InstanceAgentCard } from "./InstanceAgentCard";
import { UnifiedAgentListView } from "./UnifiedAgentListView";

/** Registry ids that the Fabric Loom row already represents. */
const LOOM_AGENT_IDS = new Set([FABRIC_AGENT_ID, "fabric-ai"]);

type ViewMode = "grid" | "list";
type AgentScope = "ALL" | "SYSTEM" | "ORGANIZATION";

export function UnifiedAgentView() {
	const {
		organizationId,
		basePath: contextBasePath,
		isOrgContext,
	} = useOrganizationContext();
	const queryClient = useQueryClient();
	const params = useSearchParams();

	const pathname = usePathname();
	const requestedScope = params.get("scope");
	const hasRequestedScope =
		requestedScope === "ALL" ||
		requestedScope === "SYSTEM" ||
		requestedScope === "ORGANIZATION";
	const [searchQuery, setSearchQuery] = useState(params.get("q") ?? "");
	const [scopeFilter, setScopeFilter] = useState<AgentScope>(
		hasRequestedScope
			? requestedScope
			: isOrgContext
				? "ORGANIZATION"
				: "ALL",
	);
	const hasOrgContextResolved = useRef(isOrgContext || hasRequestedScope);

	// Recompute default scope when org context finishes loading.
	// useOrganizationContext() initially returns isOrgContext === false until the
	// ActiveOrganizationProvider resolves the org from the slug, so the useState
	// initializer captures the transient value. This effect corrects it once.
	useEffect(() => {
		if (isOrgContext && !hasOrgContextResolved.current) {
			hasOrgContextResolved.current = true;
			setScopeFilter("ORGANIZATION");
		}
	}, [isOrgContext]);

	const [viewMode, setViewMode] = useState<ViewMode>(
		params.get("view") === "grid" ? "grid" : "list",
	);
	const directoryParams = new URLSearchParams(params.toString());
	directoryParams.set("q", searchQuery);
	directoryParams.set("scope", scopeFilter);
	directoryParams.set("view", viewMode);
	const directoryQuery = directoryParams.toString();

	const queryText = params.get("q");
	const requestedView = params.get("view");
	useEffect(() => {
		setSearchQuery(queryText ?? "");
		if (
			requestedScope === "ALL" ||
			requestedScope === "SYSTEM" ||
			requestedScope === "ORGANIZATION"
		) {
			setScopeFilter(requestedScope);
		} else {
			setScopeFilter(isOrgContext ? "ORGANIZATION" : "ALL");
		}
		setViewMode(requestedView === "grid" ? "grid" : "list");
	}, [queryText, requestedScope, requestedView, isOrgContext]);
	const updateDirectory = (patch: {
		q?: string;
		scope?: AgentScope;
		view?: ViewMode;
	}) => {
		if (patch.q !== undefined) {
			setSearchQuery(patch.q);
		}
		if (patch.scope) {
			setScopeFilter(patch.scope);
		}
		if (patch.view) {
			setViewMode(patch.view);
		}
		const next = new URLSearchParams(window.location.search);
		for (const [key, value] of Object.entries(patch)) {
			next.set(key, value);
		}
		window.history.replaceState(
			window.history.state,
			"",
			`${pathname}?${next}`,
		);
	};

	const [certifiedOnly, setCertifiedOnly] = useState(false);
	const [popularOnly, setPopularOnly] = useState(false);
	const [favoritedOnly, setFavoritedOnly] = useState(false);

	const basePath = `${contextBasePath}/agents`;

	// Fetch system agents from database-backed registry
	const { data: registryData, isLoading: loadingAvailable } = useQuery({
		...orpc.agents.registry.list.queryOptions({
			input: {
				organizationId: organizationId ?? null,
				limit: 100,
				offset: 0,
			},
		}),
		enabled: !!organizationId,
	});

	// Fetch agent template instances (staleTime: 0 ensures fresh data after create/delete)
	const { data: instancesData, isLoading: loadingInstances } = useQuery({
		...orpc.agentTemplates.instances.list.queryOptions({
			input: {
				organizationId: organizationId ?? null,
				status: "ACTIVE",
				latestVersionOnly: true,
				limit: 100,
				offset: 0,
			},
		}),
		staleTime: 0,
		enabled: !!organizationId,
	});

	// Delete mutation for instances
	const deleteMutation = useMutation(
		orpc.agentTemplates.instances.delete.mutationOptions({
			onSuccess: () => {
				toast.success("Agent deleted");
				queryClient.invalidateQueries({
					queryKey: orpc.agentTemplates.instances.key(),
				});
			},
			onError: () => {
				toast.error("Failed to delete agent");
			},
		}),
	);

	const handleDeleteInstance = (id: string) => {
		if (window.confirm("Are you sure you want to delete this agent?")) {
			const instance = instancesData?.instances.find(
				(item) => item.id === id,
			);
			deleteMutation.mutate({
				id,
				organizationId:
					(instance ? instance.organizationId : organizationId) ??
					undefined,
			});
		}
	};

	// Tag system agents and instances with scope
	const systemAgents = useMemo(() => {
		if (!registryData?.agents) {
			return [];
		}
		return (
			registryData.agents
				.filter((agent) => agent.scope === "SYSTEM")
				// The workspace assistant is the Fabric Loom row above the grid,
				// and `fabric-ai` is its compatibility alias; a tile for either
				// would be a second Fabric with nowhere useful to go.
				.filter((agent) => !LOOM_AGENT_IDS.has(agent.agentId))
				.map((agent) => ({
					...agent,
					scope: "SYSTEM" as const,
					_type: "system" as const,
					href: `${basePath}/${agent.id}/try`,
				}))
		);
	}, [registryData, basePath]);

	const instances = useMemo(() => {
		if (!instancesData?.instances) {
			return [];
		}
		return instancesData.instances
			.filter(
				(instance) =>
					!!organizationId &&
					instance.organizationId === organizationId,
			)
			.map((instance: any) => ({
				...instance,
				scope: "ORGANIZATION",
				_type: "instance" as const,
			}));
	}, [instancesData, organizationId]);

	// Combined and filtered agents
	const filteredItems = useMemo(() => {
		const all = [...systemAgents, ...instances];
		let filtered = all;

		// Apply scope filter
		if (scopeFilter !== "ALL") {
			filtered = filtered.filter((item) => item.scope === scopeFilter);
		}

		if (favoritedOnly) {
			filtered = filtered.filter(isFavoritedAgent);
		}

		if (certifiedOnly) {
			filtered = filtered.filter((item) => item._type === "system");
		}

		if (popularOnly) {
			filtered = [...filtered].sort(
				(a, b) => (b.runCount || 0) - (a.runCount || 0),
			);
		}

		// Apply search filter
		if (searchQuery.trim()) {
			const query = searchQuery.toLowerCase();
			filtered = filtered.filter((item) => {
				if (item._type === "system") {
					return (
						item.displayName?.toLowerCase().includes(query) ||
						item.description?.toLowerCase().includes(query) ||
						item.name?.toLowerCase().includes(query)
					);
				}
				return (
					item.name?.toLowerCase().includes(query) ||
					item.description?.toLowerCase().includes(query) ||
					item.template?.displayName?.toLowerCase().includes(query)
				);
			});
		}

		return filtered;
	}, [
		systemAgents,
		instances,
		scopeFilter,
		searchQuery,
		favoritedOnly,
		certifiedOnly,
		popularOnly,
	]);

	const isLoading = loadingAvailable || loadingInstances;

	if (isLoading) {
		return (
			<div className="flex items-center justify-center p-8">
				<Spinner className="mr-2 size-4 text-primary" />
				<span className="text-sm text-muted-foreground">
					Loading agents...
				</span>
			</div>
		);
	}

	// Counts for chips
	const totalCount = systemAgents.length + instances.length;
	const systemCount = systemAgents.length;
	const orgCount = instances.filter((i) => i.scope === "ORGANIZATION").length;
	const chips: { value: AgentScope; label: string; count: number }[] = [
		{ value: "ALL", label: "All", count: totalCount },
		{ value: "SYSTEM", label: "System", count: systemCount },
		{ value: "ORGANIZATION", label: "Organization", count: orgCount },
	];

	return (
		<div className="space-y-4">
			<AgentsHero
				className="border-b-0 pb-1"
				actions={
					<div className="flex items-center gap-2">
						<Button asChild variant="outline" size="sm">
							<Link href={`${basePath}/register`}>
								<Network className="size-3.5" />
								Register External
							</Link>
						</Button>

						<Button
							asChild
							size="sm"
							data-onboarding-target="agents-new"
						>
							<Link href={`${contextBasePath}/agents/create`}>
								<Plus className="mr-1.5 h-4 w-4" />
								New
							</Link>
						</Button>
					</div>
				}
			/>

			{/* Agent search */}
			<div className="relative w-full max-w-sm">
				<Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
				<SearchInput
					placeholder="Search agents..."
					value={searchQuery}
					onChange={(e) => updateDirectory({ q: e.target.value })}
					className="w-full pl-10 pr-4"
				/>
			</div>

			{/* Agent scope and discovery filters */}
			<div
				data-onboarding-target="agents-scope-filter"
				className="flex flex-wrap items-center gap-2"
			>
				{chips.map(({ value, label, count }) => (
					<button
						key={value}
						type="button"
						onClick={() => updateDirectory({ scope: value })}
						aria-pressed={scopeFilter === value}
						className="portal-filter"
					>
						<span>{label}</span>
						<span className="tabular-nums text-xs text-muted-foreground">
							{count}
						</span>
					</button>
				))}

				<button
					type="button"
					onClick={() => setFavoritedOnly((v) => !v)}
					aria-pressed={favoritedOnly}
					className="portal-filter"
				>
					<Star className="h-3.5 w-3.5 text-muted-foreground" />
					<span>Favorited</span>
				</button>

				<button
					type="button"
					onClick={() => setCertifiedOnly((v) => !v)}
					aria-pressed={certifiedOnly}
					className="portal-filter"
				>
					<BadgeCheck className="h-3.5 w-3.5 text-muted-foreground" />
					<span>Certified</span>
				</button>

				<button
					type="button"
					onClick={() => setPopularOnly((v) => !v)}
					aria-pressed={popularOnly}
					className="portal-filter"
				>
					<Flame className="h-3.5 w-3.5 text-muted-foreground" />
					<span>Popular</span>
				</button>
			</div>

			{/* Keep the workspace assistant above the registered agents. */}
			<div data-onboarding-target="agents-featured">
				<FeaturedAgentCard
					name="Stella"
					description="Ask about your project, draft a document, or plan a feature with your workspace context."
					href={`${basePath}/fabric-ai`}
					icon={<SparklesIcon className="h-6 w-6" />}
					badge="Orchestrator"
					badgeVariant="outline"
					capabilities={[
						{
							icon: <BrainIcon className="h-4 w-4" />,
							label: "Task Planning",
							description: "Break down complex tasks",
						},
						{
							icon: <CodeIcon className="h-4 w-4" />,
							label: "Code Execution",
							description: "Write and run code",
						},
						{
							icon: <FileTextIcon className="h-4 w-4" />,
							label: "Documentation",
							description: "Generate docs & specs",
						},
						{
							icon: <ListChecksIcon className="h-4 w-4" />,
							label: "Feature Breakdown",
							description: "Create features",
						},
					]}
					statusItems={[
						"Automatically selects the best agent for your task",
						"Supports Fast, Balanced & Thorough reasoning modes",
					]}
					isPrimary
					ctaLabel="Open Stella"
				/>
			</div>

			{/* Section header bar: All Agents + View Switcher */}
			<div className="flex items-center justify-between pt-2">
				<h2 className="text-[14px] font-semibold text-foreground">
					All Agents
				</h2>

				<CollectionViewSwitch
					value={viewMode}
					onChange={(view) => updateDirectory({ view })}
				/>
			</div>

			{/* No Results */}
			{filteredItems.length === 0 && (
				<Alert>
					<AlertCircle className="h-4 w-4" />
					<AlertTitle>
						{scopeFilter === "ORGANIZATION" &&
						orgCount === 0 &&
						!searchQuery.trim()
							? "No organization agents yet"
							: "No results"}
					</AlertTitle>
					<AlertDescription>
						{scopeFilter === "ORGANIZATION" &&
						orgCount === 0 &&
						!searchQuery.trim()
							? "Choose New to create an agent with a purpose, project knowledge and expected output, or select System to explore available agents."
							: "No agents match your current filters. Try adjusting your search or filter selection."}
					</AlertDescription>
				</Alert>
			)}

			{/* Agent Grid / List */}
			{filteredItems.length > 0 &&
				(viewMode === "grid" ? (
					<div className="portal-collection">
						{filteredItems.map((item: any) =>
							item._type === "instance" ? (
								<InstanceAgentCard
									key={item.id}
									instance={item}
									basePath={contextBasePath}
									directoryQuery={directoryQuery}
									onDelete={handleDeleteInstance}
								/>
							) : (
								<AgentCard key={item.id} agent={item} />
							),
						)}
					</div>
				) : (
					<UnifiedAgentListView
						items={filteredItems}
						basePath={contextBasePath}
						directoryQuery={directoryQuery}
						onDeleteInstance={handleDeleteInstance}
					/>
				))}
		</div>
	);
}

export function isFavoritedAgent(item: {
	isFavorited?: boolean;
	isPinned?: boolean;
	isFeatured?: boolean;
}): boolean {
	return Boolean(item.isFavorited || item.isPinned || item.isFeatured);
}
