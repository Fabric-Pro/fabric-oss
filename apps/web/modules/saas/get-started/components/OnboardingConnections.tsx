"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import { ProviderIcon } from "@saas/data-connections/components/ProviderIcon";
import { useConnections } from "@saas/data-connections/hooks/useConnections";
import { mapDataConnectionProviderToActionProvider } from "@saas/data-connections/lib/action-provider-mapping";
import {
	gitlabStateFromIntegrationList,
	isSearchSourceConnected,
	providerConnectedInIntegrationList,
} from "@saas/data-connections/lib/provider-connection-state";
import {
	type DataConnectionProvider,
	getProviderMetadata,
} from "@saas/data-connections/lib/providers";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";
import {
	ArrowUpRightIcon,
	CheckIcon,
	ChevronDownIcon,
	FileTextIcon,
	GitBranchIcon,
	PlugIcon,
	SparklesIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { aiSetupPath } from "../lib/tour-steps";

type Destination = {
	name: string;
	href: string;
	status?: string;
	attention?: boolean;
	icon?: DataConnectionProvider;
};

export function SetupLink({
	name,
	href,
	status,
	attention,
	icon,
	showIcon,
}: Destination & { showIcon?: boolean }) {
	const t = useTranslations("onboarding.connections");
	return (
		<a
			className="flex items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted focus-visible:ring-2"
			href={href}
			target="_blank"
			rel="noopener noreferrer"
		>
			{showIcon && icon && <ProviderIcon provider={icon} size="sm" />}
			<span className="flex-1">{name}</span>
			{status && (
				<span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
					{!attention && (
						<CheckIcon aria-hidden className="size-3.5" />
					)}
					{status}
				</span>
			)}
			<span className="sr-only"> {t("newTab")}</span>
			<ArrowUpRightIcon
				className="size-4 text-muted-foreground"
				aria-hidden
			/>
		</a>
	);
}

// Only the first visit and an explicit return from Get Started need setup data.
// Each provider runs its own authorization in a separate tab. Recheck the
// workspace summaries when the person comes back, without probing each service.
export function OnboardingConnections({ onSetup }: { onSetup?: () => void }) {
	const t = useTranslations("onboarding.setup");
	const { organizationId, userRole, isGuest, isResolvingOrganization } =
		useOrganizationContext();
	// A guest on a route without a seeded guest flag still has no membership.
	if (
		!organizationId ||
		!userRole ||
		userRole === "viewer" ||
		isGuest ||
		isResolvingOrganization
	) {
		return null;
	}
	return (
		<>
			{onSetup && (
				<button
					type="button"
					className="mb-2 font-medium text-sm underline underline-offset-4"
					onClick={onSetup}
				>
					{t("reopen")}
				</button>
			)}
			<ConnectionOptions
				key={organizationId}
				organizationId={organizationId}
			/>
		</>
	);
}

export function useSetupConnections(
	organizationId: string,
	open: string | null,
	{ includeAI = true } = {},
) {
	const { basePath, isOrganizationAdmin } = useOrganizationContext();
	const t = useTranslations("onboarding.connections");
	const linear = useFeatureFlag("LINEAR_INTEGRATION");

	const { user } = useSession();
	// A repository account and a usable issue-comment tool are separate.
	// Only enumerate tools after the user opens the relevant group.
	const comments = useQuery({
		queryKey: ["ticket-comment-connections", user?.id, organizationId],
		queryFn: async ({ signal }) =>
			(
				await import("@saas/mcp/lib/fabric-tool-client")
			).issueCommentConnections(organizationId, signal),
		enabled: open === "work" && !!user?.id,
		refetchOnWindowFocus: "always",
		staleTime: 0,
		retry: false,
		gcTime: 0,
	});
	const showAccounts = open === "sources" || open === "work";
	const sources = useConnections({
		enabled: showAccounts,
		refreshOnReturn: true,
	});
	const actions = useQuery({
		queryKey: ["workflow-integration-status", organizationId],
		enabled: showAccounts,
		queryFn: async () =>
			(
				await orpcClient.workflows.integrations.listStatus({
					organizationId,
				})
			).integrations,
		retry: false,
		refetchOnWindowFocus: "always",
	});
	const ai = useQuery({
		queryKey: ["aiConfigStatus", organizationId],
		enabled: includeAI,
		queryFn: () =>
			orpcClient.aiConfig.resolution.getStatus({ organizationId }),
		retry: false,
		refetchOnWindowFocus: "always",
	});
	function provider(key: DataConnectionProvider): Destination {
		const rows = sources.isError
			? []
			: (sources.data ?? []).filter((c) => c.provider === key);
		const gitlab = gitlabStateFromIntegrationList(
			actions.isError ? undefined : actions.data,
		);
		const search = rows.some(
			(c) =>
				c.status !== "ERROR" &&
				c.status !== "PAUSED" &&
				isSearchSourceConnected(c, gitlab),
		);
		const recovery =
			key === "GITHUB" || search
				? undefined
				: (key === "GITLAB" && gitlab === "needs-reconnect") ||
						rows.some((c) => c.status === "EXPIRED")
					? t("reconnect")
					: rows.some((c) => c.status === "ERROR")
						? t("syncError")
						: rows.some((c) => c.status === "PENDING")
							? t("finish")
							: rows.some((c) => c.status === "PAUSED")
								? t("paused")
								: undefined;
		const linked =
			!actions.isError &&
			providerConnectedInIntegrationList(
				actions.data,
				mapDataConnectionProviderToActionProvider(key) ?? key,
			);
		return {
			name: getProviderMetadata(key).name,
			icon: key,
			href: `${basePath}/settings/integrations/providers/${key}`,
			attention: !!recovery,
			status:
				recovery ??
				(key !== "GITHUB" &&
				search &&
				rows.some((c) => c.status === "SYNCING")
					? t("syncing")
					: linked
						? t("account")
						: search && key !== "GITHUB"
							? t("source")
							: undefined),
		};
	}
	const failedLookups = [
		...(includeAI ? [ai] : []),
		...(showAccounts ? [sources, actions] : []),
		...(open === "work" && user?.id ? [comments] : []),
	].filter((query) => query.isError);
	const mcp = `${basePath}/connections?tab=mcp`;
	const options = [
		{
			key: "work",
			icon: GitBranchIcon,
			label: t("work"),
			links: [
				{
					...provider("GITHUB"),
					name: t("github"),
					href: `${basePath}/settings/integrations/actions/GITHUB`,
				},
				{
					name: t("comments"),
					href:
						!comments.isError && comments.data?.length
							? mcp
							: `${mcp}&server=github-remote`,
					status:
						!comments.isError && comments.data?.length
							? t("available")
							: undefined,
				},
				provider("GITLAB"),
				provider("JIRA"),
				...(linear ? [provider("LINEAR")] : []),
			],
		},
		{
			key: "sources",
			icon: FileTextIcon,
			label: t("sources"),
			links: [
				provider("GOOGLE_DRIVE"),
				provider("MICROSOFT_365"),
				provider("NOTION"),
				provider("CONFLUENCE"),
				provider("TEAMS"),
				provider("SLACK"),
				{
					name: t("all"),
					href: `${basePath}/connections?tab=integrations`,
				},
			],
		},
		{
			key: "tools",
			icon: PlugIcon,
			label: t("tools"),
			links: [
				{ name: t("servers"), href: mcp },
				{ name: "HappyPath Factory", href: `${mcp}&setup=happypath` },
				{
					name: "SuperPlane Cloud",
					href: `${mcp}&setup=superplane-cloud`,
				},
				{ name: t("other"), href: `${mcp}&setup=custom` },
			],
		},
	];
	return {
		basePath,
		isOrganizationAdmin,
		ai,
		failedLookups,
		options,
		comments,
		actions,
		sources,
	};
}
function ConnectionOptions({ organizationId }: { organizationId: string }) {
	const t = useTranslations("onboarding.connections");
	const [open, setOpen] = useState<string | null>(null);
	const { basePath, isOrganizationAdmin, ai, failedLookups, options } =
		useSetupConnections(organizationId, open);
	return (
		<section aria-label={t("title")} className="space-y-2">
			<p className="text-xs text-muted-foreground">{t("hint")}</p>
			{failedLookups.length > 0 && (
				<div className="flex flex-wrap items-center gap-2 text-xs">
					<output className="text-muted-foreground">
						{t("unknown")}
					</output>
					<button
						type="button"
						disabled={failedLookups.some(
							(query) => query.isFetching,
						)}
						className="underline underline-offset-2 focus-visible:ring-2"
						onClick={() => {
							for (const query of failedLookups) {
								void query.refetch();
							}
						}}
					>
						{t("retryStatus")}
					</button>
				</div>
			)}
			<div className="divide-y divide-border rounded-lg border border-border">
				<div className="flex items-center gap-1 px-3 py-1 [&>a]:flex-1">
					<SparklesIcon
						className="size-4 text-muted-foreground"
						aria-hidden
					/>
					<SetupLink
						name={t("ai")}
						href={aiSetupPath(basePath, { isOrganizationAdmin })}
						status={
							!ai.isError && ai.data?.canResolveProvider
								? t("available")
								: undefined
						}
					/>
				</div>
				{options.map(({ key, label, links, icon: Icon }) => (
					<div key={key}>
						<button
							type="button"
							aria-expanded={open === key}
							className="flex w-full items-center gap-3 rounded-md px-3 py-3 text-left text-sm hover:bg-muted focus-visible:ring-2"
							onClick={() => setOpen(open === key ? null : key)}
						>
							<Icon
								aria-hidden
								className="size-4 text-muted-foreground"
							/>
							<span className="flex-1">{label}</span>
							<ChevronDownIcon
								aria-hidden
								className={
									open === key
										? "size-4 rotate-180"
										: "size-4"
								}
							/>
						</button>
						{open === key && (
							<div className="pb-2 pl-8 pr-3">
								{key === "work" && (
									<p className="px-2 py-1 text-xs text-muted-foreground">
										{t("separate")}
									</p>
								)}
								{links.map((link) => (
									<SetupLink key={link.name} {...link} />
								))}
							</div>
						)}
					</div>
				))}
			</div>
		</section>
	);
}
