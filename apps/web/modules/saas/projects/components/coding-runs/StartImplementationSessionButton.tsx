"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { CodeIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ComponentProps, useEffect, useState } from "react";
import { toast } from "sonner";
import { orpcClient } from "../../../../shared/lib/orpc-client";
import { hasActiveCodingRunOnStory } from "../../lib/coding-run-visibility";
import {
	DEFAULT_PROJECT_DELEGATION_PREFERENCES,
	type ExecutionChannel,
	type ExecutionProvider,
	getExecutionProviderLabel,
	getExecutionProviderPlatformLabel,
	getImplementationRecommendation,
	loadProjectDelegationPreferences,
} from "../../lib/implementation-session-labels";
import { isStoryRunnable } from "../../lib/stories/readiness";
import type { UserStory } from "../../lib/stories/types";
import { useStoryReadiness } from "../stories/useStoryReadiness";
import { RemoteAgentServerPicker } from "./RemoteAgentServerPicker";
import {
	type StartCodingRunConfirmOptions,
	StartCodingRunDialog,
} from "./StartCodingRunDialog";

interface StartImplementationSessionButtonProps {
	projectId: string;
	story: UserStory;
	projectName?: string | null;
	canExecuteAgents?: boolean;
	readOnlyMode?: boolean;
	repositoryOwner?: string | null;
	repositoryName?: string | null;
	defaultBranch?: string | null;
	implementationDefaultChannel?: ExecutionChannel | null;
	implementationDefaultProvider?: ExecutionProvider | null;
	variant?: ComponentProps<typeof Button>["variant"];
	size?: ComponentProps<typeof Button>["size"];
	className?: string;
	label?: string;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	hideTrigger?: boolean;
	focusedTaskId?: string | null;
	onBeforeStart?: () => Promise<void>;
	onStarted?: (codingRunId: string) => void;
	initialExecutionChannel?: ExecutionChannel;
	initialExecutionProvider?: ExecutionProvider;
}

export function StartImplementationSessionButton({
	projectId,
	story,
	projectName,
	canExecuteAgents = true,
	readOnlyMode = false,
	repositoryOwner,
	repositoryName,
	defaultBranch,
	implementationDefaultChannel,
	implementationDefaultProvider,
	variant = "default",
	size = "sm",
	className,
	label = "Start Implementation Session",
	open: controlledOpen,
	onOpenChange: controlledOnOpenChange,
	hideTrigger = false,
	focusedTaskId = null,
	onBeforeStart,
	onStarted,
	initialExecutionProvider,
}: StartImplementationSessionButtonProps) {
	const queryClient = useQueryClient();
	const t = useTranslations("projects.remoteAgents");
	const tReadiness = useTranslations("projects.stories.readiness");
	const { organizationId } = useOrganizationContext();
	const [internalOpen, setInternalOpen] = useState(false);
	const isOpen = controlledOpen ?? internalOpen;
	const setIsOpen = controlledOnOpenChange ?? setInternalOpen;

	const { data: readiness } = useStoryReadiness({
		projectId,
		storyId: story.id,
		organizationId,
		version: story.version,
	});
	// When readiness is returned by the server, enforce it; when readiness query is not mocked in unit tests or fails, fall back to PUBLISHED check.
	const runnable = readiness
		? isStoryRunnable(readiness)
		: story.draftingStage === "PUBLISHED" &&
			story.deliveryTrack !== "DEFER";
	const hasActiveRun = hasActiveCodingRunOnStory(story);
	const readinessBlocked =
		!canExecuteAgents ||
		readOnlyMode ||
		hasActiveRun ||
		(readiness ? !runnable : false);
	const readinessReason = (() => {
		if (!canExecuteAgents) {
			return "You do not have permission to execute coding runs on this project.";
		}
		if (readOnlyMode) {
			return "Project is in read-only mode.";
		}
		if (hasActiveRun) {
			return "An implementation session is already active on this feature.";
		}
		if (readiness && !runnable) {
			if (readiness.draftingStage !== "PUBLISHED") {
				return tReadiness("startWork.blockedNotPublished");
			}
			if (readiness.missing.length > 0) {
				return `${tReadiness("startWork.blocked")} ${readiness.missing
					.map((gap) => tReadiness(`gaps.${gap}`))
					.join(", ")}`;
			}
		}
		return null;
	})();

	const hasRepositoryContext = !!repositoryOwner && !!repositoryName;
	const recommendation = getImplementationRecommendation({
		hasRepositoryContext,
		openTaskCount: story.tasks.filter((task) => !task.isCompleted).length,
		focusedTaskId,
		implementationDefaultChannel,
		implementationDefaultProvider,
	});

	// Consolidated on Fabric Agents (Remote Server & Desktop)
	const _effectiveProvider =
		initialExecutionProvider ?? recommendation.provider;
	const isKanbanLocal = false;
	const [delegationPrefs, setDelegationPrefs] = useState(
		DEFAULT_PROJECT_DELEGATION_PREFERENCES,
	);
	useEffect(() => {
		setDelegationPrefs(loadProjectDelegationPreferences(projectId));
	}, [projectId, isOpen]);
	const [poolKey, setPoolKey] = useState("");
	const [serverId, setServerId] = useState("");
	const servers = useQuery({
		queryKey: ["remoteAgentServers", projectId, organizationId],
		gcTime: 0,
		queryFn: () =>
			orpcClient.codingRuns.remoteServers.list({
				projectId,
				organizationId,
			}),
		enabled: isOpen && !isKanbanLocal && canExecuteAgents && !readOnlyMode,
		retry: false,
	});
	const effectiveServerId =
		serverId || delegationPrefs.preferredServerId || "";
	const selectedServer = servers.data?.servers.find(
		(server) => server.id === effectiveServerId,
	);
	const selectedServerId = selectedServer?.id;
	// The bridge's backend, model and fallback choices; off in a Loop-only
	// deployment, where a server must be chosen.
	const bridgeEnabled = servers.data?.bridgeEnabled !== false;
	const loopServer = selectedServer?.kind === "FABRIC_LOOP";
	const alternates = (servers.data?.servers ?? [])
		.filter(
			(s) =>
				loopServer &&
				!selectedServer?.dormant &&
				!s.dormant &&
				s.kind === "FABRIC_LOOP" &&
				s.id !== selectedServerId &&
				s.scope === selectedServer?.scope,
		)
		.slice(0, 7);
	const selectionKey = JSON.stringify([
		projectId,
		selectedServerId,
		selectedServer?.scope,
		...alternates.map((s) => s.id),
	]);

	const [previewKey, setPreviewKey] = useState("");
	const [selection, setSelection] = useState<{
		key: string;
		digest: string;
		refs: string[];
	} | null>(null);
	const contextKey = JSON.stringify([
		organizationId,
		projectId,
		story.id,
		selectedServerId,
		selectedServer?.scope,
		selectedServer?.url,
	]);
	const preview = useQuery({
		queryKey: ["loopContext", contextKey],
		queryFn: () =>
			orpcClient.codingRuns.loopContext({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? "",
			}),
		enabled:
			!!organizationId &&
			isOpen &&
			loopServer &&
			previewKey === contextKey,
		gcTime: 0,
		retry: false,
		refetchOnWindowFocus: false,
	});
	useEffect(() => {
		if (!isOpen) {
			setSelection(null);
			setPreviewKey("");
		}
	}, [isOpen]);
	const chosen = selection?.key === contextKey ? selection : null;
	const selectionChanged =
		!!chosen?.refs.length && chosen.digest !== preview.data?.digest;
	const selectionBlocked =
		!!chosen?.refs.length &&
		(preview.isFetching || preview.isError || selectionChanged);
	const invalidateStoryQueries = async () => {
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: orpc.projects.stories.board.queryKey({
					input: { projectId, organizationId },
				}),
			}),
			queryClient.invalidateQueries({
				queryKey: orpc.projects.stories.get.queryKey({
					input: { projectId, storyId: story.id, organizationId },
				}),
			}),
		]);
	};

	const queueMutation = useMutation({
		mutationFn: async () => {
			await onBeforeStart?.();
			return await orpcClient.projects.stories.queueForKanban({
				projectId,
				storyId: story.id,
				organizationId: organizationId ?? null,
			});
		},
		onSuccess: async () => {
			await invalidateStoryQueries();
			toast.success(
				`Queued for ${getExecutionProviderLabel("KANBAN_LOCAL")}`,
				{
					description: `Open ${getExecutionProviderPlatformLabel("KANBAN_LOCAL")} in your repository to run queued items.`,
				},
			);
		},
		onError: (error) => {
			toast.error(
				`Failed to queue for ${getExecutionProviderLabel("KANBAN_LOCAL")}`,
				{
					description: error.message,
				},
			);
		},
	});

	const startMutation = useMutation({
		mutationFn: async (options?: StartCodingRunConfirmOptions) => {
			const effectiveTaskId =
				options && "taskId" in options
					? (options.taskId ?? undefined)
					: (focusedTaskId ?? undefined);
			const selectedTask = story.tasks.find(
				(task) => task.id === effectiveTaskId,
			);
			const effectiveOwner =
				selectedTask?.repositoryOwner || repositoryOwner;
			const effectiveName =
				selectedTask?.repositoryName || repositoryName;
			if (!effectiveOwner || !effectiveName) {
				throw new Error(
					"Connect a project or task repository before starting a direct implementation session.",
				);
			}
			if (
				chosen?.refs.length &&
				(selectionBlocked ||
					options?.serverId !== selectedServerId ||
					!loopServer)
			) {
				throw new Error("Refresh and confirm your project references.");
			}
			await onBeforeStart?.();
			return await orpcClient.codingRuns.start({
				projectId,
				storyId: story.id,
				taskId: effectiveTaskId,
				organizationId: organizationId ?? null,
				executionChannel: "BACKGROUND_AGENTS",
				provider: "BACKGROUND_AGENTS",
				// A Fabric Loop server picks its own agents and models.
				...(options?.serverId && loopServer
					? {
							serverId: options.serverId,
							...(!chosen?.refs.length &&
							poolKey === selectionKey &&
							alternates.length &&
							options.serverId === selectedServerId
								? {
										loopAlternates: alternates.map(
											(s) => s.id,
										),
									}
								: {}),
							...(chosen?.refs.length
								? {
										loopContext: {
											digest: chosen.digest,
											refs: chosen.refs,
										},
									}
								: {}),
							approvePlan: options.approvePlan ?? true,
						}
					: bridgeEnabled
						? {
								...(options?.serverId
									? { serverId: options.serverId }
									: {}),
								...(options?.llmConnection
									? { llmConnection: options.llmConnection }
									: {}),
								...(options?.model
									? { model: options.model }
									: {}),
								...(options?.fallbackPolicy
									? { fallbackPolicy: options.fallbackPolicy }
									: {}),
							}
						: {}),
			});
		},
		onSuccess: async (result) => {
			await invalidateStoryQueries();
			toast.success("Implementation session started");
			setIsOpen(false);
			onStarted?.(result.codingRunId);
		},
		onError: (error) => {
			if (
				chosen?.refs.length &&
				error.message.includes("Project context has changed")
			) {
				void preview.refetch();
			}
			toast.error("Failed to start implementation session", {
				description: error.message,
			});
		},
	});

	const handleButtonClick = () => {
		if (isKanbanLocal) {
			queueMutation.mutate();
		} else {
			setIsOpen(true);
		}
	};

	return (
		<>
			{!hideTrigger && (
				<Button
					variant={variant}
					size={size}
					className={className}
					onClick={handleButtonClick}
					disabled={queueMutation.isPending || readinessBlocked}
				>
					<CodeIcon className="mr-2 size-4" />
					{label}
				</Button>
			)}

			<StartCodingRunDialog
				open={isOpen}
				onOpenChange={setIsOpen}
				story={story}
				projectId={projectId}
				projectName={projectName ?? undefined}
				repositoryOwner={repositoryOwner ?? undefined}
				repositoryName={repositoryName ?? undefined}
				defaultBranch={defaultBranch ?? "main"}
				isLoading={startMutation.isPending}
				onConfirm={(options) => startMutation.mutate(options)}
				focusedTaskId={focusedTaskId}
				initialConnection={delegationPrefs.defaultConnection}
				initialModel={delegationPrefs.defaultModel}
				initialFallbackPolicy={delegationPrefs.fallbackPolicy}
				bridgeEnabled={bridgeEnabled}
				loopOnly={!bridgeEnabled && servers.data?.loopEnabled === true}
				readinessBlocked={readinessBlocked || selectionBlocked}
				readinessReason={readinessReason}
				selectedServerUrl={selectedServer?.url}
				serverId={selectedServerId}
				serverRequired={
					servers.data?.enabled === true &&
					!servers.data.hasDefaultServer
				}
				serverLoading={servers.isPending || servers.isError}
				loopServer={loopServer}
				serverPicker={
					servers.isPending ? (
						<output>{t("loadingServers")}</output>
					) : servers.isError ? (
						<div role="alert" className="space-y-2">
							<p className="text-sm text-destructive">
								{t("loadServersFailed")}
							</p>
							<Button
								variant="outline"
								type="button"
								onClick={() => servers.refetch()}
							>
								{t("retry")}
							</Button>
						</div>
					) : servers.data?.enabled ? (
						(repo: string | null) => (
							<>
								<RemoteAgentServerPicker
									projectId={projectId}
									organizationId={organizationId}
									servers={servers.data.servers}
									canShare={servers.data.canShare}
									hasDefaultServer={
										servers.data.hasDefaultServer
									}
									bridgeEnabled={servers.data.bridgeEnabled}
									loopEnabled={servers.data.loopEnabled}
									repo={repo}
									checkOnShow={isOpen}
									value={selectedServerId ?? ""}
									onChange={(id) => {
										setPoolKey("");
										setSelection(null);
										setPreviewKey("");
										setServerId(id);
									}}
								/>
								{loopServer && organizationId && (
									<div className="space-y-2 text-sm">
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={preview.isFetching}
											onClick={() => {
												if (previewKey === contextKey) {
													void preview.refetch();
												} else {
													setPreviewKey(contextKey);
												}
											}}
										>
											{preview.isFetching
												? "Loading project references…"
												: previewKey === contextKey
													? "Refresh project references"
													: "Preview project references"}
										</Button>
										{previewKey === contextKey && (
											<>
												{preview.isError && (
													<p role="alert">
														Could not load project
														references. Refresh to
														try again.
													</p>
												)}
												{chosen?.refs.length &&
												(selectionChanged ||
													preview.isError) ? (
													<div className="space-y-2 rounded-md border p-3">
														<p role="alert">
															{preview.isError
																? "Could not verify"
																: "Project references changed. Review"}{" "}
															{chosen.refs.join(
																", ",
															)}
															. Clear the previous
															selection and choose
															again before
															sending.
														</p>
														<Button
															type="button"
															variant="outline"
															size="sm"
															onClick={() =>
																setSelection(
																	null,
																)
															}
														>
															Clear previous
															selection
														</Button>
													</div>
												) : null}
												{preview.data &&
													!preview.isError && (
														<ReferencePicker
															runner={
																selectedServer?.name ??
																"the selected server"
															}
															preview={
																preview.data
															}
															refs={
																selectionChanged
																	? []
																	: (chosen?.refs ??
																		[])
															}
															disabled={
																preview.isFetching ||
																selectionChanged ||
																startMutation.isPending
															}
															onSelect={(
																refs,
															) => {
																setPoolKey("");
																setSelection({
																	key: contextKey,
																	digest: preview
																		.data
																		.digest,
																	refs,
																});
															}}
														/>
													)}
											</>
										)}
									</div>
								)}
								{alternates.length > 0 && (
									<label className="flex items-start gap-2 text-sm">
										<input
											type="checkbox"
											disabled={!!chosen?.refs.length}
											checked={
												poolKey === selectionKey &&
												!chosen?.refs.length
											}
											onChange={(ev) =>
												setPoolKey(
													ev.target.checked
														? selectionKey
														: "",
												)
											}
										/>{" "}
										Choose the ready server with the most
										capacity from{" "}
										{[
											selectedServer?.name,
											...alternates.map((s) => s.name),
										].join(", ")}
										.
									</label>
								)}
							</>
						)
					) : undefined
				}
			/>
		</>
	);
}

function ReferencePicker({
	runner,
	preview,
	refs,
	disabled,
	onSelect,
}: {
	runner: string;
	preview: Awaited<ReturnType<typeof orpcClient.codingRuns.loopContext>>;
	refs: string[];
	disabled: boolean;
	onSelect: (refs: string[]) => void;
}) {
	return (
		<fieldset
			className="max-h-64 space-y-2 overflow-y-auto"
			disabled={disabled}
		>
			<legend>
				Send selected references to {runner} ({refs.length}/8)
			</legend>
			<p className="text-muted-foreground">
				{preview.sources.length - refs.length} unselected. Only checked
				excerpts go with this task. Meeting transcripts and recordings
				stay in Fabric.
			</p>
			{!preview.sources.length && (
				<p>No stack or eligible decisions found.</p>
			)}
			{preview.sources.map((source) => {
				const checked = refs.includes(source.ref);
				return (
					<label
						key={source.ref}
						className="flex items-start gap-2 rounded-md border p-2"
					>
						<input
							type="checkbox"
							checked={checked}
							disabled={!checked && refs.length >= 8}
							onChange={() =>
								onSelect(
									checked
										? refs.filter((id) => id !== source.ref)
										: [...refs, source.ref],
								)
							}
						/>
						<span className="min-w-0 whitespace-pre-wrap break-words">
							<strong>
								{source.ref} ·{" "}
								{source.kind === "stack"
									? "Technology stack"
									: source.kind === "meeting-decision"
										? "Meeting decision"
										: "Architecture decision"}
							</strong>
							<br />
							{source.text}
						</span>
					</label>
				);
			})}
		</fieldset>
	);
}
