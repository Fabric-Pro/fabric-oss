"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";

import { CpuIcon, SparklesIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
	DEFAULT_PROJECT_DELEGATION_PREFERENCES,
	FABRIC_AGENT_CONNECTIONS,
	getFabricAgentConnectionModels,
	loadProjectDelegationPreferences,
	type ProjectDelegationPreferences,
	saveProjectDelegationPreferences,
} from "../lib/implementation-session-labels";
import {
	LoopReadinessPanel,
	useMachineReadiness,
} from "./coding-runs/LoopReadinessPanel";
import {
	LOOP_RELAY_ORIGIN,
	RemoteAgentServerPicker,
} from "./coding-runs/RemoteAgentServerPicker";

interface ProjectImplementationDefaultsSettingsProps {
	onRepository?: () => void;
	project: {
		id: string;
		organizationId?: string | null;
		repositoryOwner?: string | null;
		repositoryName?: string | null;
		defaultBranch?: string | null;
	};
}

export function ProjectImplementationDefaultsSettings(
	props: ProjectImplementationDefaultsSettingsProps,
) {
	return <MachineDefaults key={props.project.id} {...props} />;
}

function MachineDefaults({
	project,
	onRepository,
}: ProjectImplementationDefaultsSettingsProps) {
	const hasRepositoryContext =
		!!project.repositoryOwner && !!project.repositoryName;

	const [prefs, setPrefs] = useState<ProjectDelegationPreferences>(
		DEFAULT_PROJECT_DELEGATION_PREFERENCES,
	);
	const [details, setDetails] = useState<{
		id: string;
		open: boolean;
	} | null>(null);
	const [editing, setEditing] = useState(false);
	const [selectedServerId, setSelectedServerId] = useState("");

	useEffect(() => {
		const loaded = loadProjectDelegationPreferences(project.id);
		setPrefs(loaded);
		setSelectedServerId("");
		setEditing(false);
	}, [project.id]);

	const serversQuery = useQuery({
		queryKey: ["remoteAgentServers", project.id, project.organizationId],
		queryFn: () =>
			orpcClient.codingRuns.remoteServers.list({
				projectId: project.id,
				organizationId: project.organizationId,
			}),
		retry: false,
	});

	const activeConnection =
		FABRIC_AGENT_CONNECTIONS.find(
			(item) => item.value === prefs.defaultConnection,
		) ?? FABRIC_AGENT_CONNECTIONS[0];
	const availableModels = getFabricAgentConnectionModels(
		prefs.defaultConnection,
	);

	const updatePrefs = (next: Partial<ProjectDelegationPreferences>) =>
		setPrefs((prev) => ({ ...prev, ...next }));
	const data = serversQuery.data;
	const preferred = data?.preferredServerId ?? prefs.preferredServerId;
	const unavailable = data?.preferredServerUnavailable === true;
	const saved = unavailable
		? undefined
		: data?.servers.find((s) => s.id === preferred);
	const queryClient = useQueryClient();
	const preference = useMutation({
		mutationFn: (serverId: string | null) =>
			orpcClient.codingRuns.remoteServers.savePreference({
				projectId: project.id,
				organizationId: project.organizationId,
				serverId,
			}),
		onSuccess: async (_result, serverId) => {
			const key = [
				"remoteAgentServers",
				project.id,
				project.organizationId,
			];
			await queryClient.cancelQueries({ queryKey: key });
			queryClient.setQueryData(key, (cached: typeof data) =>
				cached
					? {
							...cached,
							preferredServerId: serverId ?? "",
							preferredServerUnavailable: false,
						}
					: cached,
			);
			setSelectedServerId(serverId ?? "");
			setEditing(false);
			toast.success(
				serverId
					? "Machine saved across your devices"
					: "Saved machine cleared",
			);
			await queryClient.invalidateQueries({
				queryKey: ["remoteAgentServers", project.id],
			});
		},
		onError: () => {
			toast.error(
				"Could not save this choice. Check your connection and machine access.",
			);
		},
	});
	const repo = hasRepositoryContext
		? `${project.repositoryOwner}/${project.repositoryName}`
		: null;
	const readiness = useMachineReadiness(
		{
			projectId: project.id,
			organizationId: project.organizationId,
			serverId: saved?.id ?? "",
			repo,
		},
		!!saved && !editing && !saved.dormant && saved.kind === "FABRIC_LOOP",
	);
	const ready =
		!!repo &&
		!saved?.dormant &&
		!readiness.isError &&
		!readiness.isFetching &&
		readiness.data?.available &&
		readiness.data.canDispatch;

	if (serversQuery.isPending) {
		return <output>Loading machines…</output>;
	}
	if (serversQuery.isError || !data) {
		return (
			<div role="alert">
				Could not load machines.{" "}
				<Button
					type="button"
					variant="outline"
					onClick={() => void serversQuery.refetch()}
				>
					Try again
				</Button>
			</div>
		);
	}
	if (!data.enabled) {
		return <p>Machine delegation is disabled on this deployment.</p>;
	}
	const selected = data.servers.find(
		(server) => server.id === selectedServerId,
	);
	const configuring = editing || !saved;

	return (
		<div className="@container max-w-3xl divide-y text-sm">
			<div className="flex flex-wrap items-center justify-between gap-3 py-4">
				<div className="min-w-0 space-y-1.5">
					<div className="flex flex-wrap items-center gap-3">
						<h4 className="break-words text-base font-semibold">
							{saved?.name ??
								(preferred || unavailable
									? "Machine unavailable"
									: "Choose a machine")}
						</h4>
						{saved?.kind === "FABRIC_LOOP" && !editing && (
							<span
								className={
									ready
										? "rounded bg-emerald-600/10 px-2 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-400"
										: "rounded bg-muted px-2 py-1 text-xs font-medium"
								}
							>
								{ready
									? "Ready"
									: saved.dormant
										? "Unavailable"
										: readiness.isFetching
											? "Checking…"
											: "Check connection"}
							</span>
						)}
					</div>
					<p className="text-muted-foreground">
						{saved
							? (saved.scope === "TEAM"
									? "Team machine"
									: "Personal · Only you") +
								(data.preferredServerId
									? " · Your default on all devices"
									: " · Saved in this browser")
							: "Choose where this project sends work. Each run still needs confirmation."}
					</p>
				</div>
				{saved?.kind === "FABRIC_LOOP" &&
					!editing &&
					!saved.dormant &&
					repo && (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="sm:ml-auto"
							disabled={readiness.isFetching}
							onClick={() => void readiness.refetch()}
						>
							Check now
						</Button>
					)}
				{saved && (
					<Button
						type="button"
						size="sm"
						variant="outline"
						aria-expanded={editing}
						disabled={preference.isPending}
						onClick={() => {
							setSelectedServerId(saved.id);
							setEditing(!editing);
						}}
					>
						{editing ? "Cancel" : "Change machine"}
					</Button>
				)}
			</div>
			{configuring && (
				<div className="space-y-4 py-5">
					{!data.servers.length && (
						<p className="text-sm text-muted-foreground">
							Connect your own machine or ask an administrator to
							share one.
						</p>
					)}
					<fieldset
						disabled={preference.isPending}
						className="min-w-0"
					>
						<RemoteAgentServerPicker
							projectId={project.id}
							organizationId={project.organizationId}
							servers={data.servers}
							canShare={data.canShare}
							bridgeEnabled={data.bridgeEnabled}
							loopEnabled={data.loopEnabled}
							guidedPairing={data.guidedPairing}
							repo={repo}
							checkOnShow
							value={selectedServerId}
							onChange={setSelectedServerId}
						/>
					</fieldset>
					{(preferred || unavailable) && (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							disabled={preference.isPending}
							onClick={() => preference.mutate(null)}
						>
							Clear saved machine
						</Button>
					)}
					{selected && (
						<Button
							type="button"
							size="sm"
							disabled={
								!!selected.dormant || preference.isPending
							}
							onClick={() => preference.mutate(selected.id)}
						>
							{preference.isPending
								? "Saving…"
								: `Use ${selected.name} on all devices`}
						</Button>
					)}
				</div>
			)}
			<dl className="divide-y [&_div]:grid [&_div]:gap-1 [&_div]:py-4 @min-[30rem]:[&_div]:grid-cols-[10rem_minmax(0,1fr)] [&_dt]:font-medium [&_dd]:text-muted-foreground">
				<div>
					<dt>Repository</dt>
					<dd className="flex flex-wrap justify-between gap-2 break-all">
						{repo
							? `${repo} · ${project.defaultBranch || "Repository default"}`
							: !onRepository
								? "Connect a repository in Development"
								: null}
						{onRepository && (
							<button
								type="button"
								className="text-primary-active hover:underline"
								onClick={onRepository}
							>
								{repo
									? "Manage repository"
									: "Connect repository"}
							</button>
						)}
					</dd>
				</div>
				<div>
					<dt>Models and credentials</dt>
					<dd>
						{saved?.kind === "FABRIC_LOOP"
							? "Managed by this machine."
							: saved
								? activeConnection.shortLabel
								: "Choose a machine first"}
					</dd>
				</div>
				{saved?.kind === "FABRIC_LOOP" && (
					<div>
						<dt>Plan approval</dt>
						<dd>Required by default before the agent builds.</dd>
					</div>
				)}
			</dl>
			{saved?.kind === "FABRIC_LOOP" && !configuring && (
				<details
					className="space-y-3 py-4"
					onToggle={(event) =>
						setDetails({
							id: saved.id,
							open: event.currentTarget.open,
						})
					}
					open={
						details?.id === saved.id
							? details.open
							: readiness.isError ||
								(readiness.isSuccess &&
									!ready &&
									!readiness.isFetching)
					}
				>
					<summary className="cursor-pointer font-medium marker:text-muted-foreground">
						Connection details
					</summary>
					<p className="text-muted-foreground">
						{saved.url !== LOOP_RELAY_ORIGIN
							? "Direct connection"
							: saved.lastContactAt
								? `Last relay contact · ${new Date(saved.lastContactAt).toLocaleString()}`
								: "No relay contact recorded"}
					</p>
					<LoopReadinessPanel
						projectId={project.id}
						organizationId={project.organizationId}
						repo={repo}
						serverId={saved.id}
						auto={!saved.dormant}
					/>
				</details>
			)}
			{data.bridgeEnabled &&
				(configuring ? selected : saved)?.kind ===
					"SESSIONS_BRIDGE" && (
					<details className="space-y-3 p-5">
						<summary className="cursor-pointer text-sm font-medium">
							Session defaults in this browser
						</summary>
						{/* Step 2: Subscription Harness & Pre-Configured Models */}
						<div className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-4">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex items-center gap-2">
									<CpuIcon className="size-4 text-primary" />
									<p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
										Default subscription harness &amp; model
									</p>
								</div>
								<Badge
									variant="outline"
									className="rounded-full px-2.5 py-0.5 text-[11px]"
								>
									{activeConnection.subscriptionBadge}
								</Badge>
							</div>

							<div className="flex flex-wrap gap-1.5">
								{FABRIC_AGENT_CONNECTIONS.map((option) => {
									const isSelected =
										prefs.defaultConnection ===
										option.value;
									return (
										<button
											key={option.value}
											aria-pressed={isSelected}
											type="button"
											onClick={() =>
												updatePrefs({
													defaultConnection:
														option.value,
													defaultModel: "default",
												})
											}
											className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
												isSelected
													? "border-primary bg-primary/10 text-primary-active"
													: "border-border/70 bg-background text-foreground/80 hover:border-border hover:bg-muted/40"
											}`}
										>
											<span>{option.label}</span>
										</button>
									);
								})}
							</div>

							<div className="grid gap-3 sm:grid-cols-2">
								<div>
									<label
										htmlFor="project-default-harness-select"
										className="text-xs font-medium text-muted-foreground"
									>
										Primary subscription harness
									</label>
									<select
										id="project-default-harness-select"
										aria-label="Primary subscription harness"
										value={prefs.defaultConnection}
										onChange={(event) =>
											updatePrefs({
												defaultConnection:
													event.target.value,
												defaultModel: "default",
											})
										}
										className="mt-1 flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm text-foreground shadow-2xs"
									>
										{FABRIC_AGENT_CONNECTIONS.map(
											(option) => (
												<option
													key={option.value}
													value={option.value}
												>
													{option.label} (
													{option.subscriptionBadge})
												</option>
											),
										)}
									</select>
								</div>

								<div>
									<label
										htmlFor="project-default-model-select"
										className="flex items-center justify-between text-xs font-medium text-muted-foreground"
									>
										<span>
											Default model (pre-configured tiers)
										</span>
										<SparklesIcon className="size-3.5 text-primary" />
									</label>
									<select
										id="project-default-model-select"
										aria-label="Default model"
										value={prefs.defaultModel}
										onChange={(event) =>
											updatePrefs({
												defaultModel:
													event.target.value,
											})
										}
										className="mt-1 flex h-9 w-full rounded-lg border border-input bg-background px-3 py-1 text-sm text-foreground shadow-2xs"
									>
										<option value="default">
											{prefs.defaultConnection ===
											"default"
												? "Server default model (Auto)"
												: `Harness default (${activeConnection.defaultModel})`}
										</option>
										{prefs.defaultConnection !==
											"default" &&
											availableModels.map(
												(modelOption) => (
													<option
														key={modelOption.id}
														value={modelOption.id}
													>
														{modelOption.label} —{" "}
														{modelOption.tierLabel}
													</option>
												),
											)}
									</select>
								</div>
							</div>
						</div>

						<Button
							type="button"
							size="sm"
							onClick={() => {
								if (
									saveProjectDelegationPreferences(
										project.id,
										prefs,
									)
								) {
									toast.success(
										"Session defaults saved in this browser",
									);
								} else {
									toast.error(
										"Could not save session defaults in this browser.",
									);
								}
							}}
						>
							Save session defaults
						</Button>
					</details>
				)}
		</div>
	);
}
