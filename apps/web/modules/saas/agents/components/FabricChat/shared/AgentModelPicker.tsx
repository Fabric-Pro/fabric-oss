"use client";

/**
 * The agent and model picker — one list, two sections, one selection array.
 *
 * Models are offered as pseudo-agents with a `model:` prefixed id, which is what
 * lets a user pick a raw model as easily as a registered agent and have both
 * flow through the same selection path. Selection is additive: clicking a row
 * toggles it and the popover stays open, so several can be picked in a row.
 *
 * Lifted out of the Nexus composer, which was the only surface offering it. The
 * unified agent interface needs it reachable from the shared chat components —
 * `ChatInput` renders it through `headerSlot`, which takes arbitrary content, so
 * no change to that component's API is required.
 *
 * The closed picker resolves the serving model. Only opening it loads agents.
 */

import { FABRIC_AGENT_ID } from "@repo/utils/page-limits";
import { useActiveOrganization } from "@saas/organizations/hooks/use-active-organization";
import { PERSONAL_AI_PROVIDERS_PATH } from "@saas/settings/lib/personal-ai-providers-path";
import { formatPlanResetTime } from "@saas/shared/lib/ai-error-message";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@ui/components/alert-dialog";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { cn } from "@ui/lib";
import {
	Box,
	CheckCircle2Icon,
	ChevronDownIcon,
	SearchIcon,
} from "lucide-react";
import {
	type Ref,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";
import { AgentAvatar, VendorLogo } from "./AgentIdentity";
import {
	buildInstanceAgentConfig,
	PLAN_MODEL_AGENT_PREFIX,
	planModelPick,
	type SelectedAgent,
} from "./agent-selection";
import {
	chatModelQueryOptions,
	useProviderPickStatus,
} from "./use-provider-pick-status";

type AvailableAgent = {
	agentId: string;
	displayName: string;
	description?: string | null;
	instructions?: string | null;
	enabledMcpConfigIds?: string[];
	workspaceIds?: string[];
	instanceId?: string;
	instanceVersion?: number;
	enabledFabricToolIds?: string[];
	boundProjectId?: string | null;
	enabledIntegrationProviders?: string[];
};

export interface AgentModelPickerProps {
	/** Only a fresh Stella thread with no saved preference can opt in. */
	onLocalDefault?: (model: SelectedAgent) => void;
	/** Called before creating a turn. False leaves the composer's draft in place. */
	sendGuard?: Ref<() => boolean>;
	/** Currently picked agents and models. */
	selectedAgents: SelectedAgent[];
	/** Toggles one entry in the selection. Omit to render the picker inert. */
	onToggleAgent?: (agent: SelectedAgent) => void;
	/** Tenant scope for the catalog queries. */
	organizationId?: string | null;
	/**
	 * Which entries the catalog offers.
	 *
	 * `"models"` drops the registered-agent and template-instance sections.
	 * The Orchestrator uses it because a registered agent carries
	 * `instructions` and no `modelOverride`: applying those instructions would
	 * replace the orchestrator's own system prompt, which its planning,
	 * delegation and clarification all depend on (#2040). Choosing the model
	 * the orchestrator reasons with is a separate, safe question from
	 * replacing what it is.
	 */
	catalog?: "all" | "models";
}

/**
 * The menu's scope note: how long a pick lasts, by kind, so it matches what
 * is saved. A ChatGPT plan pick stays in this chat (`chatOnly`); a provider
 * model or an agent is saved as the member's selection and opens their next
 * chats too. No pick changes the model behind any other surface, nor, on the
 * orchestrator, the model of the specialists it delegates to; without saying
 * so, picking a model reads as a global setting. Followed by the settings
 * page's name.
 */
function scopeNote(onPlan: boolean, modelsOnly: boolean): string {
	if (!onPlan) {
		return "Kept for your next chats. Everywhere else uses your configured defaults in ";
	}
	return modelsOnly
		? "A model picked here applies to this chat only. The organization's default comes from "
		: "A model picked here applies to this chat only; an agent is kept for your next chats. The organization's default comes from ";
}

export function AgentModelPicker({
	onLocalDefault,
	sendGuard,
	selectedAgents,
	onToggleAgent,
	organizationId,
	catalog = "all",
}: AgentModelPickerProps) {
	const modelsOnly = catalog === "models";
	const [agentPickerOpen, setAgentPickerOpen] = useState(false);
	const [agentSearch, setAgentSearch] = useState("");
	const [pending, setPending] = useState<SelectedAgent | null>(null);
	const localPick = selectedAgents.find((agent) =>
		agent.agentId.startsWith("ollama:"),
	);

	// Fetch agents and models for the inline popover
	const { data: agentsData } = useQuery({
		queryKey: ["agents-registry", organizationId, "compose-picker"],
		queryFn: () =>
			orpcClient.agents.registry.list({
				limit: 100,
				organizationId: organizationId ?? null,
			}),
		enabled: agentPickerOpen && !modelsOnly,
		refetchOnWindowFocus: false,
	});

	const { data: instanceAgentsData } = useQuery({
		queryKey: [
			"agent-template-instances",
			organizationId,
			"compose-picker",
		],
		queryFn: () =>
			orpcClient.agentTemplates.instances.list({
				organizationId: organizationId ?? null,
				status: "ACTIVE",
				latestVersionOnly: true,
				limit: 100,
				offset: 0,
			}),
		enabled: agentPickerOpen && !modelsOnly,
		refetchOnWindowFocus: false,
	});

	const {
		data: modelsData,
		isLoading: loadingModels,
		isError: modelsFailed,
		isFetching: refreshingModels,
		refetch: refreshModels,
	} = useQuery({
		...chatModelQueryOptions(organizationId),
		// Resolve the label as soon as the composer mounts. Agent and template
		// queries still wait for the menu. Reuse this catalog on the first send.
		enabled: Boolean(organizationId) || agentPickerOpen,
		refetchOnWindowFocus: (query) =>
			query.state.data &&
			!query.state.data.defaultProvider &&
			!query.state.data.chatgptPlan &&
			!query.state.data.models.length
				? "always"
				: false,
	});
	const { inactiveProviderPicks, source, getInactiveNote, canManagePlan } =
		useProviderPickStatus(organizationId, selectedAgents);
	const {
		activeOrganization,
		activeOrganizationUserRole,
		isOrganizationAdmin,
	} = useActiveOrganization();
	const planSettingsHref =
		canManagePlan &&
		activeOrganization?.slug &&
		activeOrganization.id === organizationId
			? `/app/${activeOrganization.slug}/${source === "shared" ? "settings/ai-providers#shared-chatgpt-plans" : PERSONAL_AI_PROVIDERS_PATH}`
			: undefined;

	// Guarded rather than relying on the disabled queries above: both use a
	// query key shared with every other picker instance, so a catalog="all"
	// picker elsewhere on the page populates that cache and React Query hands
	// the cached value to a disabled observer too.
	// The legacy slug still exists for older clients. Keep any saved pick removable.
	const registered = agentsData?.agents ?? [];
	const hideAlias =
		registered.some((agent) => agent.agentId === FABRIC_AGENT_ID) &&
		!selectedAgents.some((agent) => agent.agentId === "fabric-ai");
	const availableAgents: AvailableAgent[] = modelsOnly
		? []
		: [
				...registered
					.filter(
						(agent) => !hideAlias || agent.agentId !== "fabric-ai",
					)
					.map((agent) => ({
						agentId: agent.agentId,
						displayName: agent.displayName,
						description: agent.description,
					})),
				...(instanceAgentsData?.instances ?? []).map(
					(instance: any) => {
						const config = buildInstanceAgentConfig(instance);
						return {
							agentId: `template-instance:${instance.id}`,
							displayName: instance.name,
							instanceVersion: instance.version,
							description: instance.description,
							instructions: config.instructions,
							enabledMcpConfigIds: config.enabledMcpConfigIds,
							workspaceIds: config.workspaceIds,
							instanceId: config.instanceId ?? instance.id,
							enabledFabricToolIds: config.enabledFabricToolIds,
							boundProjectId: config.boundProjectId,
							enabledIntegrationProviders:
								config.enabledIntegrationProviders,
						};
					},
				),
			];
	const endpoint =
		modelsData?.defaultProvider === "CUSTOM" && !modelsData.chatgptPlan
			? modelsData.configuredProviders?.find(
					(p) => p.provider === "CUSTOM",
				)
			: undefined;
	const fixedEndpoint = endpoint?.hasFixedModel;
	const localServers = (modelsData?.ollamaServers ?? [])
		.map((server) => ({
			...server,
			models: server.models.filter((model) =>
				`${server.name} ${model.tag}`
					.toLowerCase()
					.includes(agentSearch.trim().toLowerCase()),
			),
		}))
		.filter((server) => server.models.length || !agentSearch);
	const hasLocal = Boolean(modelsData?.ollamaServers?.length);
	const searchLabel = modelsOnly
		? "Search models"
		: fixedEndpoint && !hasLocal
			? "Search agents"
			: "Search agents and models";
	const availableModels = fixedEndpoint ? [] : (modelsData?.models ?? []);
	// The ChatGPT plan that runs the member's own work here instead of any
	// provider model (Fizzy #2770). Its models replace the provider list: a
	// provider model never runs while a plan serves the chat (F13).
	const chatgptPlan = modelsData?.chatgptPlan ?? null;
	const planModels = (chatgptPlan?.models ?? []).filter(
		(model) =>
			!agentSearch ||
			model.displayName.toLowerCase().includes(agentSearch.toLowerCase()),
	);
	// A chat's plan pick is its own kind of selection (Fizzy #2770 F13): its
	// id never equals a saved provider model's, and its override carries the
	// plan marker, so it runs only on the plan and is never saved.
	const pickedPlanModel = selectedAgents.find(
		(agent) =>
			agent.chatOnly && agent.agentId.startsWith(PLAN_MODEL_AGENT_PREFIX),
	);
	const servedPick =
		pickedPlanModel &&
		chatgptPlan?.models.some(
			(model) =>
				pickedPlanModel.agentId ===
				`${PLAN_MODEL_AGENT_PREFIX}${model.canonicalName}`,
		)
			? pickedPlanModel
			: undefined;
	// A pick the serving plan no longer lists would be ignored by the
	// server; drop it, unsaved, so the chip and the menu agree. A spent plan
	// lists nothing until it resets, and the pick still applies then.
	useEffect(() => {
		if (
			chatgptPlan &&
			!chatgptPlan.spent &&
			pickedPlanModel &&
			!servedPick
		) {
			onToggleAgent?.(pickedPlanModel);
		}
	}, [chatgptPlan, pickedPlanModel, servedPick, onToggleAgent]);
	const handleTogglePlanModel = (
		model: NonNullable<typeof chatgptPlan>["models"][number],
	) => {
		choose(
			planModelPick({
				canonicalName: model.canonicalName,
				name: model.displayName,
			}),
		);
	};

	// Recommend only chat models with a live catalog mapping on the effective
	// provider. The speed tier is a catalog hint, never a measured latency.
	const provider = modelsData?.defaultProvider;
	const hosted =
		provider && provider !== "CUSTOM" && !chatgptPlan ? provider : null;
	const providerLabel =
		hosted &&
		modelsData?.modelsByGatewayAndProvider?.[hosted]?.gatewayDisplayName;
	const fast = new Set(
		availableModels
			.filter(
				(model) =>
					hosted &&
					model.speedTier === "FAST" &&
					model.capabilities?.includes("TOOL_CALLING") &&
					model.providerMappings.some(
						(mapping) =>
							mapping.provider === hosted && mapping.isAvailable,
					),
			)
			.map((model) => model.canonicalName),
	);
	const filteredModels = availableModels
		.filter((m) => {
			if (chatgptPlan) {
				return false;
			}
			if (!agentSearch) {
				return true;
			}
			const q = agentSearch.toLowerCase();
			return (
				m.displayName.toLowerCase().includes(q) ||
				m.vendor.toLowerCase().includes(q) ||
				(q.trim() === "fast" && fast.has(m.canonicalName))
			);
		})
		.sort(
			(a, b) =>
				Number(fast.has(b.canonicalName)) -
				Number(fast.has(a.canonicalName)),
		);

	const filteredAgents = availableAgents.filter((a) => {
		if (!agentSearch) {
			return true;
		}
		const q = agentSearch.toLowerCase();
		return (
			a.displayName.toLowerCase().includes(q) ||
			(a.description ?? "").toLowerCase().includes(q)
		);
	});

	const selectedAgentIds = selectedAgents.map((a) => a.agentId);

	// Leaving an explicit Ollama selection can send the existing conversation
	// to a different provider on the next turn. A model click alone shouldn't
	// do that, even if it just deselects the current server.
	function choose(agent: SelectedAgent) {
		if (!onToggleAgent) {
			return;
		}
		if (missingModel && localPick?.agentId === agent.agentId) {
			closePicker();
			return;
		}
		defaultApplied.current = true;
		if (
			localPick &&
			(agent.agentId === localPick.agentId ||
				!agent.agentId.startsWith("ollama:"))
		) {
			setPending(agent);
			return;
		}
		onToggleAgent(agent);
		if (agent.agentId.startsWith("ollama:")) {
			closePicker();
		}
	}
	function closePicker() {
		setAgentPickerOpen(false);
		setAgentSearch("");
		setPending(null);
	}

	const handleToggleModelAgent = (model: (typeof availableModels)[0]) => {
		if (!onToggleAgent) {
			return;
		}
		choose({
			agentId: `model:${model.canonicalName}`,
			name: model.displayName,
			description: model.description ?? undefined,
			modelOverride: model.canonicalName,
			vendor: model.vendor,
			// Leave `enabledMcpConfigIds` undefined — see the
			// availableModels factory above for the rationale.
		});
	};

	const handleToggleRegisteredAgent = (
		agent: (typeof availableAgents)[0],
	) => {
		if (!onToggleAgent) {
			return;
		}
		choose({
			agentId: agent.agentId,
			name: agent.displayName,
			description: agent.description ?? undefined,
			instructions: agent.instructions ?? undefined,
			enabledMcpConfigIds: agent.enabledMcpConfigIds,
			workspaceIds: agent.workspaceIds,
			instanceId: agent.instanceId,
			enabledFabricToolIds: agent.enabledFabricToolIds,
			boundProjectId: agent.boundProjectId,
			enabledIntegrationProviders: agent.enabledIntegrationProviders,
		});
	};

	// Never infer the default from the first catalog result. Routing can
	// depend on the task, provider policy and available subscription.
	const primary = selectedAgents[0];
	const choice =
		primary?.modelOverride && !inactiveProviderPicks.includes(primary)
			? primary
			: undefined;
	const emptyCatalog =
		modelsData &&
		!modelsFailed &&
		!chatgptPlan &&
		!provider &&
		!modelsData.usingPersonalFallback &&
		!availableModels.length;
	const memberHere = Boolean(
		activeOrganizationUserRole &&
			activeOrganizationUserRole !== "viewer" &&
			activeOrganization?.slug &&
			activeOrganization.id === organizationId,
	);
	// An empty organization catalog can still be served by the member's
	// own key. Use the same resolution as onboarding before offering setup.
	const resolution = useQuery({
		queryKey: ["aiConfigStatus", organizationId],
		queryFn: () =>
			orpcClient.aiConfig.resolution.getStatus({
				organizationId: organizationId ?? null,
			}),
		enabled: Boolean(emptyCatalog && memberHere),
		refetchOnWindowFocus: "always",
		retry: false,
	});
	const hasResolvedDefault =
		emptyCatalog &&
		memberHere &&
		resolution.isSuccess &&
		resolution.data.canResolveProvider;
	const missingModel =
		emptyCatalog &&
		(!memberHere || (resolution.isSuccess && !hasResolvedDefault));
	const localAvailable = modelsData?.ollamaServers?.some(
		(s) => s.online && s.models.length,
	);
	// Only consider the complete, organization-scoped catalog. Filtering the
	// menu or losing connectivity to a second server must never select a model.
	const servers = modelsData?.ollamaServers;
	const server = servers?.length === 1 ? servers[0] : undefined;
	const single =
		server?.online && server.models.length === 1
			? server.models[0]
			: undefined;
	const defaultApplied = useRef(false);
	useEffect(() => {
		if (
			!onLocalDefault ||
			defaultApplied.current ||
			primary ||
			!memberHere ||
			!missingModel ||
			!resolution.isSuccess ||
			resolution.isFetching ||
			refreshingModels ||
			modelsData?.configuredProviders?.length ||
			!server ||
			!single
		) {
			return;
		}
		const pick = planModelPick({
			canonicalName: single.id,
			name: `${server.name} · ${single.tag}`,
		});
		if (pick.vendor !== "Ollama") {
			return;
		}
		defaultApplied.current = true;
		setAgentPickerOpen(false);
		setAgentSearch("");
		onLocalDefault(pick);
	}, [
		onLocalDefault,
		primary,
		memberHere,
		missingModel,
		resolution.isSuccess,
		resolution.isFetching,
		refreshingModels,
		modelsData?.configuredProviders?.length,
		server,
		single,
	]);

	const checking =
		loadingModels || (emptyCatalog && memberHere && resolution.isPending);
	const needsModel = Boolean(sendGuard && missingModel && !localPick);
	useImperativeHandle(
		sendGuard,
		() => () => {
			if (!needsModel && !(checking && !primary)) {
				return true;
			}
			setAgentSearch("");
			setAgentPickerOpen(true);
			return false;
		},
		[needsModel, checking, primary],
	);

	const setupHref =
		missingModel &&
		memberHere &&
		activeOrganization?.slug &&
		activeOrganization.id === organizationId
			? `/app/${activeOrganization.slug}/${isOrganizationAdmin ? "settings/ai-providers" : PERSONAL_AI_PROVIDERS_PATH}`
			: undefined;
	const emptyLabel = hasResolvedDefault
		? resolution.data.resolvedProviderSource === "user"
			? "Personal model"
			: "Workspace model"
		: missingModel
			? localAvailable
				? "Choose a model"
				: hasLocal
					? "Ollama unavailable"
					: setupHref
						? "Set up AI"
						: "No model"
			: resolution.isError
				? "Check model"
				: "Checking model…";
	const label =
		chatgptPlan && localPick
			? "Ollama unavailable"
			: chatgptPlan
				? chatgptPlan.spent
					? "Plan limit reached"
					: (servedPick?.name ??
						chatgptPlan.models.find((model) => model.isDefault)
							?.displayName ??
						"ChatGPT plan")
				: modelsData && pickedPlanModel
					? "Plan unavailable"
					: (choice?.name ??
						endpoint?.fixedModelLabel ??
						(modelsData
							? fixedEndpoint
								? "Workspace model"
								: emptyCatalog
									? emptyLabel
									: "Automatic"
							: undefined));
	// On narrow screens prioritize the tag over a long server name.
	const separator =
		!chatgptPlan && choice?.agentId.startsWith("ollama:") && label
			? label.lastIndexOf(" · ")
			: -1;
	const pickerName = modelsOnly ? "Model" : "Model & agents";
	return (
		<Popover
			open={agentPickerOpen}
			onOpenChange={(open) =>
				open ? setAgentPickerOpen(true) : closePicker()
			}
		>
			<PopoverTrigger asChild>
				<button
					type="button"
					aria-label={label ? `${pickerName}, ${label}` : pickerName}
					title={label}
					className="stella-control inline-flex min-w-0 max-w-36 items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground sm:max-w-64"
				>
					<Box
						aria-hidden
						className="hidden size-3.5 shrink-0 sm:block"
					/>
					<span
						className={cn("truncate", label && "text-foreground")}
					>
						{label && separator >= 0 ? (
							<>
								<span className="hidden sm:inline">
									{label.slice(0, separator + 3)}
								</span>
								{label.slice(separator + 3)}
							</>
						) : (
							(label ?? "Model")
						)}
					</span>
					<ChevronDownIcon
						aria-hidden
						className="size-3 shrink-0 opacity-60"
					/>
				</button>
			</PopoverTrigger>
			<PopoverContent
				data-stella-menu=""
				align="start"
				sideOffset={8}
				collisionPadding={12}
				className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto p-0"
			>
				{needsModel && (
					<div className="border-b border-border/60 px-3 py-2.5 text-xs leading-5">
						<p className="font-medium">
							{localAvailable
								? "Choose a model for this chat"
								: "Stella needs a model"}
						</p>
						{!localAvailable && (
							<p className="text-muted-foreground">
								{hasLocal
									? "No local chat model is available."
									: setupHref
										? "Connect a provider to use Stella here."
										: "Ask a workspace admin to connect a provider."}{" "}
								<button
									type="button"
									className="mt-1 block rounded-md px-2 py-1 text-xs font-medium text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
									disabled={
										refreshingModels ||
										resolution.isFetching
									}
									onClick={() => {
										void refreshModels();
										if (memberHere) {
											void resolution.refetch();
										}
									}}
								>
									{refreshingModels || resolution.isFetching
										? "Checking…"
										: "Check again"}
								</button>
							</p>
						)}
					</div>
				)}
				{!(modelsOnly && fixedEndpoint && !hasLocal) &&
					!(needsModel && !localAvailable) && (
						<div className="p-2 border-b border-border/60">
							<div className="relative">
								<SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3 text-muted-foreground/50 pointer-events-none" />
								<input
									type="search"
									autoComplete="off"
									aria-label={
										needsModel
											? "Search models"
											: searchLabel
									}
									placeholder={
										needsModel
											? "Search models"
											: searchLabel
									}
									value={agentSearch}
									onChange={(e) =>
										setAgentSearch(e.target.value)
									}
									className="w-full pl-7 pr-3 py-1.5 text-xs bg-card rounded-sm border border-input outline-hidden focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring text-foreground placeholder:text-muted-foreground transition-colors"
								/>
							</div>
						</div>
					)}
				{pending && localPick && (
					<AlertDialog
						open
						onOpenChange={(open) => {
							if (!open) {
								setPending(null);
							}
						}}
					>
						<AlertDialogContent>
							<AlertDialogHeader>
								<AlertDialogTitle>
									Switch from Ollama?
								</AlertDialogTitle>
								<AlertDialogDescription>
									{pending.agentId === localPick.agentId
										? "The default model"
										: pending.name}{" "}
									may use a hosted provider. Your next message
									can send chat history, attached content and
									search results to that provider.
									{!pending.chatOnly &&
										" This choice also applies to new chats."}
								</AlertDialogDescription>
							</AlertDialogHeader>
							<AlertDialogFooter>
								<AlertDialogCancel>
									Keep Ollama
								</AlertDialogCancel>
								<AlertDialogAction
									onClick={() => {
										onToggleAgent?.(pending);
										closePicker();
									}}
								>
									Switch model
								</AlertDialogAction>
							</AlertDialogFooter>
						</AlertDialogContent>
					</AlertDialog>
				)}
				{/* Scrollable list */}
				<div className="max-h-72 overflow-y-auto py-1">
					{choice &&
						!missingModel &&
						selectedAgents.length === 1 &&
						onToggleAgent && (
							<button
								type="button"
								className="flex w-full items-center px-3 py-2 text-left text-xs hover:bg-portal-hover"
								onClick={() => {
									choose(choice);
									if (!localPick) {
										closePicker();
									}
								}}
							>
								Use default model
							</button>
						)}
					{inactiveProviderPicks.map((agent) => (
						<div
							key={agent.agentId}
							data-testid="inactive-provider-pick"
							className="px-3 py-2 text-xs text-muted-foreground"
						>
							<span>
								{agent.name}{" "}
								<span className="text-highlight-ink">
									· not applied
								</span>
							</span>
							<p>{getInactiveNote(agent)}</p>
							{planSettingsHref && (
								<a
									href={planSettingsHref}
									target="_blank"
									rel="noopener noreferrer"
									className="underline underline-offset-4 focus-visible:ring-ring focus-visible:ring-2 rounded-sm"
								>
									Plan settings
								</a>
							)}
						</div>
					))}
					{chatgptPlan && (
						<div data-testid="agent-picker-chatgpt-plan">
							<p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
								Runs on your{" "}
								{chatgptPlan.source === "shared"
									? "organization's shared ChatGPT plan"
									: "ChatGPT plan"}
							</p>

							{chatgptPlan.spent && (
								<p
									className="px-3 py-1.5 text-xs text-highlight-ink"
									data-testid="agent-picker-chatgpt-plan-spent"
								>
									{chatgptPlan.spent.until
										? `Spent until ${formatPlanResetTime(new Date(chatgptPlan.spent.until))}`
										: "Spent until its usage resets"}
								</p>
							)}
							{planModels.map((model) => {
								const isSelected = servedPick
									? servedPick.agentId ===
										`${PLAN_MODEL_AGENT_PREFIX}${model.canonicalName}`
									: !localPick && model.isDefault;
								return (
									<button
										aria-pressed={isSelected}
										className={cn(
											"w-full flex items-center gap-2.5 px-3 py-1.5 text-left hover:bg-muted/50 transition-colors",
											isSelected && "bg-primary/5",
										)}
										key={model.canonicalName}
										onClick={() => {
											// The default needs no override: picking it
											// clears this chat's choice.
											if (model.isDefault) {
												const override =
													localPick ?? servedPick;
												if (override) {
													choose(override);
												}
												return;
											}
											handleTogglePlanModel(model);
										}}
										type="button"
									>
										<VendorLogo size={18} vendor="OpenAI" />
										<span className="flex-1 min-w-0 truncate text-foreground text-xs">
											{model.displayName}
										</span>
										{model.isDefault && (
											<span className="shrink-0 text-[10px] text-muted-foreground">
												Default
											</span>
										)}
										{model.newest && (
											<span className="shrink-0 font-mono text-[10px] text-success">
												Newest
											</span>
										)}
										{isSelected && (
											<CheckCircle2Icon className="size-3.5 shrink-0 text-primary" />
										)}
									</button>
								);
							})}
						</div>
					)}
					{localServers.map((server) => (
						<section
							key={server.name}
							aria-label={server.name}
							className="py-1"
						>
							<div className="flex items-center justify-between gap-2 px-3 py-1 text-xs text-muted-foreground">
								<span className="truncate font-medium">
									{server.name}
								</span>
								<span className="shrink-0">
									{!server.online
										? "Unavailable"
										: server.models.length
											? "Ollama · This chat"
											: "No chat models"}
								</span>
							</div>
							{server.models.map((model) => {
								const selected = selectedAgentIds.includes(
									model.id,
								);
								return (
									<button
										key={model.id}
										type="button"
										aria-label={`${server.name} · ${model.tag}`}
										aria-pressed={selected}
										className="flex min-h-8 w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs hover:bg-portal-hover aria-pressed:bg-muted"
										onClick={() => {
											choose(
												planModelPick({
													canonicalName: model.id,
													name: `${server.name} · ${model.tag}`,
												}),
											);
										}}
									>
										<span className="break-all">
											{model.tag}
										</span>
										{selected && (
											<CheckCircle2Icon
												aria-hidden
												className="size-3.5 shrink-0"
											/>
										)}
									</button>
								);
							})}
						</section>
					))}
					{endpoint &&
						(!fixedEndpoint || !agentSearch || modelsOnly) && (
							<div className="px-3 py-2 text-xs">
								<p className="font-medium">
									{endpoint.fixedModelLabel ||
										endpoint.displayName ||
										"OpenAI-compatible endpoint"}
								</p>
								<p className="mt-1 leading-relaxed text-muted-foreground">
									{endpoint.fixedModelLabel
										? "Default model for this workspace"
										: fixedEndpoint
											? "This endpoint uses one fixed model. An administrator can change it in AI Providers."
											: "These are catalog IDs. Check which ones your server supports."}
								</p>
								{fixedEndpoint &&
									activeOrganization?.slug &&
									activeOrganization.id ===
										organizationId && (
										<a
											className="mt-2 inline-block text-portal-focus underline underline-offset-4"
											href={`/app/${activeOrganization.slug}/settings/ai-providers`}
											target="_blank"
											rel="noopener noreferrer"
										>
											Open AI Providers
										</a>
									)}
							</div>
						)}
					{/* Models section */}
					{filteredModels.length > 0 && (
						<div>
							{hosted ? (
								<p className="px-3 py-1.5 text-xs text-muted-foreground">
									<span className="block font-medium text-foreground">
										{providerLabel || "Hosted models"}
									</span>
									Your provider can receive chat history,
									attachments and search results.
								</p>
							) : (
								!modelsOnly && (
									<p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
										Models
									</p>
								)
							)}
							{filteredModels.map((model) => {
								const modelAgentId = `model:${model.canonicalName}`;
								const isSelected =
									selectedAgentIds.includes(modelAgentId);
								return (
									<button
										key={modelAgentId}
										aria-pressed={isSelected}
										type="button"
										onClick={() =>
											handleToggleModelAgent(model)
										}
										className={cn(
											"w-full flex items-center gap-2.5 px-3 py-1.5 text-left hover:bg-muted/50 transition-colors",
											isSelected && "bg-primary/5",
										)}
									>
										<VendorLogo
											vendor={model.vendor}
											size={18}
										/>
										<span className="flex-1 min-w-0 text-xs text-foreground truncate">
											{model.displayName}
										</span>
										{fast.has(model.canonicalName) && (
											<span className="text-xs text-muted-foreground">
												Fast
											</span>
										)}
										{isSelected && (
											<CheckCircle2Icon className="size-3.5 text-primary shrink-0" />
										)}
									</button>
								);
							})}
						</div>
					)}

					{/* Agents section */}
					{!needsModel && filteredAgents.length > 0 && (
						<div>
							<p className="px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
								Agents
							</p>
							{filteredAgents.map((agent) => {
								const isSelected = selectedAgentIds.includes(
									agent.agentId,
								);
								return (
									<button
										key={agent.agentId}
										type="button"
										onClick={() =>
											handleToggleRegisteredAgent(agent)
										}
										className={cn(
											"w-full flex items-center gap-2.5 px-3 py-1.5 text-left hover:bg-muted/50 transition-colors",
											isSelected && "bg-primary/5",
										)}
									>
										<AgentAvatar
											name={agent.displayName}
											size="sm"
										/>
										<span className="flex-1 min-w-0 text-xs text-foreground truncate">
											{agent.displayName}
											{agent.instanceVersion != null
												? ` · v${agent.instanceVersion}`
												: ""}
										</span>
										{isSelected && (
											<CheckCircle2Icon className="size-3.5 text-primary shrink-0" />
										)}
									</button>
								);
							})}
						</div>
					)}

					{/* Empty state */}
					{(!needsModel || Boolean(agentSearch)) &&
						localServers.length === 0 &&
						!hasResolvedDefault &&
						filteredModels.length === 0 &&
						(needsModel || filteredAgents.length === 0) &&
						!chatgptPlan &&
						(!fixedEndpoint ||
							(agentSearch && (!modelsOnly || hasLocal))) && (
							<p className="px-3 py-4 text-xs text-muted-foreground text-center">
								{loadingModels
									? "Loading models…"
									: modelsFailed
										? "Couldn’t load models. Reopen to retry."
										: emptyCatalog &&
												memberHere &&
												!resolution.isSuccess
											? emptyLabel
											: agentSearch
												? "No matches found"
												: modelsOnly
													? "No models configured"
													: "No agents or models configured"}
							</p>
						)}
				</div>

				{/* Plan settings above open in a new tab to preserve the chat. */}
				{setupHref ? (
					<a
						href={setupHref}
						className="block border-t border-border px-3 py-2.5 text-xs font-medium text-foreground hover:bg-muted focus-visible:underline"
						target="_blank"
						rel="noopener noreferrer"
					>
						Connect an AI provider
						<span className="sr-only"> (opens in a new tab)</span>
					</a>
				) : (
					!fixedEndpoint &&
					!missingModel && (
						<div className="border-t border-border/60 px-3 py-2">
							<p className="text-[11px] leading-relaxed text-muted-foreground">
								{hasLocal && !chatgptPlan
									? "Ollama applies to this chat. Other picks carry over to new chats. Manage defaults in "
									: scopeNote(
											Boolean(chatgptPlan),
											modelsOnly,
										)}
								<span className="text-foreground">
									Settings → AI Models
								</span>
								.
							</p>
						</div>
					)
				)}
			</PopoverContent>
		</Popover>
	);
}
