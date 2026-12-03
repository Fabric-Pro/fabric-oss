"use client";

/**
 * Instance-admin feature-flag console — the DEPLOYMENT-WIDE value.
 *
 * A flag the registry marks `orgScopable` can additionally carry a
 * per-organization override that outranks whatever is set here; those are
 * edited by `OrgFeatureFlagsPanel` on the admin organization page. So a value
 * shown here is what an organization resolves only in the absence of its own
 * row — turning a flag off here does not guarantee it is off for everyone.
 *
 * `source` is shown per row because "off" means something different depending
 * on whether it came from an explicit override, an env var, or the registry
 * default.
 */
import type { ApiRouterClient } from "@repo/api/orpc/router";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@ui/components/alert-dialog";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import { Input } from "@ui/components/input";
import { Switch } from "@ui/components/switch";
import { Textarea } from "@ui/components/textarea";
import { useState } from "react";
import { toast } from "sonner";
import {
	CleanupProposalLink,
	CleanupProposalProjectSetting,
} from "./CleanupProposalProject";
import { FlagEnrolmentDisclosure } from "./FlagEnrolmentDisclosure";
import { filterFlags } from "./flag-search";
import {
	featureFlagRowId,
	NewDisabledFlagsSection,
} from "./NewDisabledFlagsSection";

const SOURCE_LABEL: Record<string, string> = {
	override: "Set here",
	env: "From environment",
	default: "Default",
};

type FeatureFlagListResult = Awaited<
	ReturnType<ApiRouterClient["admin"]["featureFlags"]["list"]>
>;

function errorMessage(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

/**
 * Input for the list query. Declared once so the read below and the two cache
 * patches derive their key from the same value and cannot drift apart.
 */
const LIST_INPUT = {};

function AdoptInheritedFlag({
	flag,
	disabled,
	onAdopt,
}: {
	flag: FeatureFlagListResult["flags"][number];
	disabled: boolean;
	onAdopt: (verifiedWorkerEnabled: boolean) => void;
}) {
	const [verified, setVerified] = useState(false);
	return (
		<AlertDialog onOpenChange={() => setVerified(false)}>
			<AlertDialogTrigger asChild>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={disabled}
				>
					Adopt current value
				</Button>
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>
						Adopt this flag's current value?
					</AlertDialogTitle>
					<AlertDialogDescription>
						The web app resolves {flag.label}{" "}
						{flag.enabled ? "On" : "Off"}. The database will own
						future changes and observation starts now. Your
						confirmation records your worker check as an operator
						attestation.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<label className="flex items-start gap-2 text-sm">
					<Checkbox
						checked={verified}
						onCheckedChange={(checked) =>
							setVerified(checked === true)
						}
					/>
					<span>
						I checked the web app and every serving worker. Each
						resolves this flag {flag.enabled ? "On" : "Off"}.
					</span>
				</label>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					<AlertDialogAction
						disabled={!verified || disabled}
						onClick={() => onAdopt(flag.enabled)}
					>
						Adopt current value
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}

function CleanupTicket({ flagKey, draft }: { flagKey: string; draft: string }) {
	return (
		<details className="rounded-md border p-3">
			<summary className="cursor-pointer font-medium text-sm">
				Prepare cleanup ticket
			</summary>
			<p className="mt-2 text-muted-foreground text-sm">
				Copy this draft into a new ticket in your team’s tracker.
			</p>
			<Textarea
				aria-label={"Cleanup ticket for " + flagKey}
				className="mt-2"
				value={draft}
				readOnly
				rows={5}
			/>
			<Button
				type="button"
				variant="outline"
				size="sm"
				className="mt-2"
				onClick={async () => {
					try {
						await navigator.clipboard.writeText(draft);
						toast.success("Cleanup ticket draft copied");
					} catch {
						toast.error("Select and copy the text above");
					}
				}}
			>
				Copy draft
			</Button>
		</details>
	);
}

export function FeatureFlagsPanel() {
	const queryClient = useQueryClient();
	const { confirm } = useConfirmationAlert();
	const [searchTerm, setSearchTerm] = useState("");
	const { data, isLoading, isError } = useQuery(
		orpc.admin.featureFlags.list.queryOptions({ input: LIST_INPUT }),
	);

	// MUST be `queryKey()`, never `key()`. oRPC exposes both, and they are not
	// interchangeable:
	//
	//   queryKey({ input }) → [path, { input, type: "query" }]   (full/exact)
	//   key()               → [path, {}]                         (partial)
	//
	// The partial form is built for `invalidateQueries`, which matches by
	// prefix. `setQueryData` hashes the key EXACTLY, so patching with `key()`
	// lands on a cache entry no component subscribes to — the updater is handed
	// `undefined`, returns `undefined`, and the write vanishes with no error and
	// no re-render. Since the handlers below deliberately do not refetch, there
	// is nothing left to correct it: the switch snaps straight back to its old
	// value and the change only appears after a full page reload. #2138.
	const listQueryKey = orpc.admin.featureFlags.list.queryKey({
		input: LIST_INPUT,
	});
	const refreshNewDisabled = () =>
		queryClient.invalidateQueries({
			queryKey: orpc.admin.featureFlags.newDisabled.key(),
		});

	const setFlag = useMutation({
		...orpc.admin.featureFlags.set.mutationOptions(),
		// Patch the cache from the mutation's own authoritative response
		// rather than invalidating + refetching. `values-prod.yaml` runs the
		// web service at `replicas: 2`, and each replica holds an independent
		// 10s DB-backed flag cache (see TTL_MS in
		// packages/database/prisma/queries/feature-flags.ts). A refetch
		// issued right after this write is load-balanced across replicas, so
		// it can land on one whose cache hasn't caught up yet — the switch
		// would visibly snap back to the stale value, with no further
		// refetch scheduled to correct it. `setFeatureFlagProcedure` already
		// returns the value it just wrote, so trust that instead of racing
		// the cache. Do NOT "simplify" this back to `invalidateQueries`.
		onSuccess: (result, variables) => {
			if (!result.success) {
				return;
			}
			queryClient.setQueryData(
				listQueryKey,
				(prev: FeatureFlagListResult | undefined) =>
					prev && {
						...prev,
						flags: prev.flags.map((flag) =>
							flag.key === variables.key
								? {
										...flag,
										enabled: result.enabled,
										source: "override" as const,
										lifecycle: flag.lifecycle && {
											...flag.lifecycle,
											cleanupDraft: result.enabled
												? flag.lifecycle.cleanupDraft
												: null,
										},
									}
								: flag,
						),
					},
			);
			void refreshNewDisabled();
			if (variables.key === "FEATURE_FLAG_RETENTION") {
				void queryClient.invalidateQueries({ queryKey: listQueryKey });
			}
		},
		onError: (error: Error) => {
			toast.error("Failed to update feature flag", {
				description: errorMessage(error),
			});
		},
	});

	const resetFlag = useMutation({
		...orpc.admin.featureFlags.reset.mutationOptions(),
		// Patch from the reset's authoritative post-clear value/source for the
		// same reason `set` does (no refetch → no multi-replica flap). Unlike
		// `set`, the resulting source is not always "override": after clearing
		// the row the flag resolves to "env" or "default", which only the
		// server can determine — so we trust `result.source` here rather than
		// hardcoding it.
		onSuccess: (result, variables) => {
			if (!result.success) {
				return;
			}
			queryClient.setQueryData(
				listQueryKey,
				(prev: FeatureFlagListResult | undefined) =>
					prev && {
						...prev,
						flags: prev.flags.map((flag) =>
							flag.key === variables.key
								? {
										...flag,
										enabled: result.enabled,
										source: result.source,
										lifecycle: flag.lifecycle && {
											...flag.lifecycle,
											cleanupDraft: null,
										},
									}
								: flag,
						),
					},
			);
			void refreshNewDisabled();
			if (variables.key === "FEATURE_FLAG_RETENTION") {
				void queryClient.invalidateQueries({ queryKey: listQueryKey });
			}
		},
		onError: (error: Error) => {
			toast.error("Failed to reset feature flag", {
				description: errorMessage(error),
			});
		},
	});

	const setCleanupExemption = useMutation({
		...orpc.admin.featureFlags.setCleanupExemption.mutationOptions(),
		onSuccess: ({ doNotAutoRemove }, { key }) => {
			queryClient.setQueryData(
				listQueryKey,
				(prev: FeatureFlagListResult | undefined) =>
					prev && {
						...prev,
						flags: prev.flags.map((flag) =>
							flag.key === key && flag.lifecycle
								? {
										...flag,
										lifecycle: {
											...flag.lifecycle,
											doNotAutoRemove,
											cleanupDraft: null,
										},
									}
								: flag,
						),
					},
			);
		},
		onError: (error: Error) => {
			toast.error("Failed to update cleanup exemption", {
				description: errorMessage(error),
			});
		},
	});

	const setRetentionPolicy = useMutation({
		...orpc.admin.featureFlags.setRetentionPolicy.mutationOptions(),
		onSuccess: (retentionPolicy) => {
			queryClient.setQueryData(
				listQueryKey,
				(previous: FeatureFlagListResult | undefined) =>
					previous && { ...previous, retentionPolicy },
			);
			void queryClient.invalidateQueries({ queryKey: listQueryKey });
		},
		onError: (error: Error) => {
			toast.error("Failed to update retention period", {
				description: errorMessage(error),
			});
		},
	});

	function confirmDisable(onConfirm: () => void, retentionDays: number) {
		confirm({
			title: "Turn off this feature flag?",
			message: `This flag has been on for at least ${retentionDays} days. Its off state has not been tested recently. Turning it off may cause regressions.`,
			confirmLabel: "Turn off flag",
			onConfirm,
		});
	}

	function changeValue(
		key: string,
		enabled: boolean,
		confirmedSince?: string,
		confirmedPolicyRevision?: number,
	) {
		setFlag.mutate(
			{
				key,
				enabled,
				...(confirmedSince
					? { confirmedSince, confirmedPolicyRevision }
					: {}),
			},
			{
				onSuccess: ({
					confirmDisableSince,
					retentionDays = 60,
					policyRevision,
				}) => {
					if (confirmDisableSince) {
						confirmDisable(
							() =>
								changeValue(
									key,
									enabled,
									confirmDisableSince,
									policyRevision,
								),
							retentionDays,
						);
					}
				},
			},
		);
	}

	function resetValue(
		key: string,
		confirmedSince?: string,
		confirmedPolicyRevision?: number,
	) {
		resetFlag.mutate(
			{
				key,
				...(confirmedSince
					? { confirmedSince, confirmedPolicyRevision }
					: {}),
			},
			{
				onSuccess: ({
					confirmDisableSince,
					retentionDays = 60,
					policyRevision,
				}) => {
					if (confirmDisableSince) {
						confirmDisable(
							() =>
								resetValue(
									key,
									confirmDisableSince,
									policyRevision,
								),
							retentionDays,
						);
					}
				},
			},
		);
	}

	if (isLoading) {
		return <p className="text-muted-foreground text-sm">Loading…</p>;
	}

	if (isError) {
		return (
			<div className="rounded-lg border border-destructive/40 bg-destructive/5 p-6 text-sm text-destructive">
				Failed to load feature flags.
			</div>
		);
	}

	if (!data?.flags.length) {
		return (
			<div className="rounded-lg border border-border/60 bg-card p-6 text-sm text-muted-foreground">
				No feature flags registered.
			</div>
		);
	}

	const visibleFlags = filterFlags(data.flags, searchTerm);
	const showLifecycle = data.flags.some(
		(flag) => flag.key === "FEATURE_FLAG_RETENTION" && flag.enabled,
	);

	return (
		<div className="space-y-3">
			<NewDisabledFlagsSection onGoToControl={() => setSearchTerm("")} />
			<form
				key={data.retentionPolicy?.revision ?? 0}
				className="flex flex-wrap items-end gap-3 rounded-lg border p-4"
				onSubmit={(event) => {
					event.preventDefault();
					const form = new FormData(event.currentTarget);
					setRetentionPolicy.mutate({
						retentionDays: Number(form.get("retentionDays")),
					});
				}}
			>
				<label
					className="space-y-1"
					htmlFor="feature-flag-retention-days"
				>
					<span className="block font-medium text-sm">
						Retention period in days
					</span>
					<Input
						id="feature-flag-retention-days"
						name="retentionDays"
						type="number"
						min={1}
						max={3650}
						step={1}
						required
						defaultValue={data.retentionPolicy?.retentionDays ?? 60}
					/>
				</label>
				<Button type="submit" disabled={setRetentionPolicy.isPending}>
					Save retention period
				</Button>
				{setRetentionPolicy.isSuccess && (
					<p role="status" className="text-sm">
						Retention period saved
					</p>
				)}
				<p className="w-full text-muted-foreground text-sm">
					Applies to cleanup prompts and disable warnings across this
					deployment. Existing prompts stay available.
				</p>
			</form>
			{showLifecycle && (
				<CleanupProposalProjectSetting
					project={data.cleanupProposalProject}
					onSaved={(cleanupProposalProject) =>
						queryClient.setQueryData(
							listQueryKey,
							(prev: FeatureFlagListResult | undefined) =>
								prev && { ...prev, cleanupProposalProject },
						)
					}
				/>
			)}
			<p className="text-muted-foreground text-sm">
				Takes effect server-side within ~10 seconds. Open tabs pick up
				the change on their next page load.
			</p>
			<Input
				type="search"
				placeholder="Search by name, description, key or environment variable"
				aria-label="Search feature flags"
				value={searchTerm}
				onChange={(e) => setSearchTerm(e.target.value)}
			/>
			{visibleFlags.length === 0 && (
				<div className="rounded-lg border border-border/60 bg-card p-6 text-sm text-muted-foreground">
					No feature flags match “{searchTerm.trim()}”.
				</div>
			)}
			{visibleFlags.map((flag) => (
				<div
					key={flag.key}
					id={featureFlagRowId(flag.key)}
					tabIndex={-1}
					className="flex scroll-mt-24 flex-row items-center justify-between rounded-lg border p-4 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
				>
					<div className="flex-1 space-y-0.5">
						<span className="font-medium text-base">
							{flag.label}
						</span>
						<p className="text-muted-foreground text-sm">
							{flag.description}
						</p>
						<p className="text-muted-foreground text-xs">
							{SOURCE_LABEL[flag.source] ?? flag.source} ·{" "}
							{flag.envVar === null ? (
								<span>No environment fallback</span>
							) : (
								<code>{flag.envVar}</code>
							)}
						</p>
						{flag.note && (
							<p className="text-highlight text-xs">
								{flag.note}
							</p>
						)}
						{flag.enabled &&
							flag.source !== "override" &&
							flag.canAdoptInherited && (
								<AdoptInheritedFlag
									flag={flag}
									disabled={setFlag.isPending}
									onAdopt={(verifiedWorkerEnabled) =>
										setFlag.mutate({
											key: flag.key,
											enabled: flag.enabled,
											adoptInherited: true,
											verifiedWorkerEnabled,
										})
									}
								/>
							)}
						{/* Only for a flag the resolver actually honours per
						    organization. Rendering it for the others would
						    imply an override level that does not exist for
						    them — the same reason the registry marks them. */}
						{flag.orgScopable && (
							<FlagEnrolmentDisclosure flagKey={flag.key} />
						)}
						{showLifecycle && flag.lifecycle?.exemptByDesign && (
							<p className="text-muted-foreground text-xs">
								Exempt from automatic cleanup prompts
							</p>
						)}
						{showLifecycle &&
							flag.lifecycle &&
							!flag.lifecycle.exemptByDesign && (
								<label className="flex w-fit items-center gap-2 text-sm">
									<Switch
										aria-label={
											"Do Not Auto-Remove " + flag.label
										}
										checked={flag.lifecycle.doNotAutoRemove}
										disabled={setCleanupExemption.isPending}
										onCheckedChange={(exempt) =>
											setCleanupExemption.mutate({
												key: flag.key,
												exempt,
											})
										}
									/>
									Do Not Auto-Remove
								</label>
							)}
						{showLifecycle &&
							flag.lifecycle?.cleanupProposalId &&
							data.cleanupProposalProject && (
								<CleanupProposalLink
									project={data.cleanupProposalProject}
									proposalId={
										flag.lifecycle.cleanupProposalId
									}
									flagLabel={flag.label}
								/>
							)}
						{showLifecycle && flag.lifecycle?.cleanupDraft && (
							<CleanupTicket
								flagKey={flag.key}
								draft={flag.lifecycle.cleanupDraft}
							/>
						)}
					</div>
					<div className="flex items-center gap-3">
						{/* Only an override can be reset — an "env"/"default"
						    flag has no row to clear. This is the one control
						    that moves a flag's source back off "override"; `set`
						    always writes a row, so without it a toggled flag
						    could never return to its inherited value from the
						    UI. */}
						{flag.source === "override" && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => resetValue(flag.key)}
								disabled={resetFlag.isPending}
							>
								Reset to default
							</Button>
						)}
						<Switch
							checked={flag.enabled}
							onCheckedChange={(checked) =>
								changeValue(flag.key, checked)
							}
							disabled={setFlag.isPending}
							aria-label={flag.label}
						/>
					</div>
				</div>
			))}
		</div>
	);
}
