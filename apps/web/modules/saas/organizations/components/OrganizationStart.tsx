"use client";

import { config } from "@repo/config";
import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { buildFabricAgentHref } from "@saas/agents/lib/fabric-agent-links";
import { ProjectInviteWelcomeWidget } from "@saas/dashboard/components/ProjectInviteWelcomeWidget";
import { WorkspaceHome } from "@saas/dashboard/components/WorkspaceHome";
import { useIsGuestInOrg } from "@saas/organizations/hooks/use-is-guest-in-org";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { GlobalSearchTrigger } from "@saas/shared/components/global-search/GlobalSearch";
import { IncidentChip } from "@saas/shared/components/IncidentChip";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { PendingInvitationsBanner } from "@saas/shared/components/PendingInvitationsBanner";
import { Button } from "@ui/components/button";
import { Skeleton } from "@ui/components/skeleton";
import { cn } from "@ui/lib";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

const Activity = dynamic(
	() =>
		import("@saas/dashboard/components/OrganizationDashboard").then(
			(m) => m.OrganizationDashboard,
		),
	{ loading: () => <Skeleton className="h-64" aria-busy="true" /> },
);

interface OrganizationStartProps {
	organizationId: string;
	organizationName: string;
	organizationSlug: string;
	brandColor?: string;
}

export default function OrganizationStart(props: OrganizationStartProps) {
	const { organizationId, organizationName, organizationSlug } = props;
	const t = useTranslations("workspaceHome");
	const basePath = `/app/${organizationSlug}`;
	const activity = useSearchParams().get("view") === "activity";
	const unified = useFeatureFlag("UNIFIED_AGENT_INTERFACE");
	const guest = useIsGuestInOrg();
	const launcher = useOptionalFabricAgentLauncher();
	if (guest) {
		return (
			<div className="mx-auto w-full max-w-2xl space-y-4 py-8">
				<PendingInvitationsBanner />
				<h1 className="text-xl font-semibold">{t("guestTitle")}</h1>
				<p className="text-sm text-muted-foreground">
					{t("guestHint")}
				</p>
			</div>
		);
	}
	return (
		<div className="-mx-6 flex flex-1 flex-col bg-muted/40">
			<header
				className={cn(
					"flex min-h-14 flex-wrap items-center gap-2 border-b bg-card px-4 py-2 md:px-6",
					!activity &&
						config.ui.saas.useSidebarLayout &&
						launcher?.sidebarShortcut &&
						"max-md:hidden",
				)}
			>
				{activity ? (
					<Link
						href={basePath}
						className="flex items-center gap-2 rounded-md text-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring"
					>
						<ArrowLeftIcon className="size-4" aria-hidden />
						{t("home")}
					</Link>
				) : (
					<span className="text-sm font-medium">{t("home")}</span>
				)}
				<div className="ml-auto flex items-center gap-2">
					{!activity && <IncidentChip />}
					<GlobalSearchTrigger
						compact
						className="hidden size-8 border-transparent bg-transparent shadow-none md:inline-flex"
					/>
					{unified && launcher?.sidebarShortcut ? (
						<Button
							variant="light"
							size="sm"
							className="rounded-full bg-card shadow-sm"
							title={launcher.sidebarShortcut}
							onClick={() => launcher.openLauncher()}
						>
							<SparklesIcon className="size-4" />
							{t("ask")}
						</Button>
					) : (
						<Button
							asChild
							variant="light"
							size="sm"
							className="rounded-full bg-card shadow-sm"
						>
							<Link
								prefetch={false}
								href={
									unified
										? buildFabricAgentHref({ basePath })
										: `${basePath}/nexus`
								}
							>
								<SparklesIcon className="size-4" />
								{unified ? t("ask") : t("chat")}
							</Link>
						</Button>
					)}
				</div>
			</header>
			<div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 md:px-9 md:py-8">
				{config.dashboard.inviteWelcomeWidget.enabled ? (
					<ProjectInviteWelcomeWidget
						organizationId={organizationId}
						organizationSlug={organizationSlug}
					/>
				) : (
					<PendingInvitationsBanner />
				)}
				{activity ? (
					<Activity {...props} />
				) : (
					<>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<h1 className="min-w-0 text-xl font-semibold tracking-tight [overflow-wrap:anywhere] sm:text-2xl">
								{organizationName}
							</h1>
							<Button
								asChild
								size="sm"
								className="rounded-full bg-foreground text-background shadow-sm hover:bg-foreground/85"
							>
								<Link
									prefetch={false}
									href={`${basePath}/projects/new`}
								>
									<PlusIcon aria-hidden className="size-4" />
									{t("new")}
								</Link>
							</Button>
						</div>
						<WorkspaceHome
							key={organizationId}
							organizationId={organizationId}
							basePath={basePath}
						/>
					</>
				)}
			</div>
		</div>
	);
}
