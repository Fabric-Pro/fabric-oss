"use client";

import { config } from "@repo/config";
import { FabricAgentLauncherProvider } from "@saas/agents/components/FabricAgentLauncher";
import { FunctionTagsRequiredGate } from "@saas/get-started/components/FunctionTagsRequiredGate";
import { GetStartedController } from "@saas/get-started/components/GetStartedController";
import { AiUsageLimitBanner } from "@saas/payments/components/AiUsageLimitBanner";
import { TiptapEditorRegistryProvider } from "@saas/projects/components/excalidraw-auto-insert/TiptapEditorRegistry";
import { ChatgptPlanReconnectDockNotice } from "@saas/settings/components/chatgpt-plan/ChatgptPlanReconnectActions";
import { ChatgptPlanSharedFallbackDockNotice } from "@saas/settings/components/chatgpt-plan/ChatgptPlanSharedFallbackNotice";
import { AiGatewayWarningBanner } from "@saas/shared/components/AiGatewayWarningBanner";
import { AnthropicCapabilityBanner } from "@saas/shared/components/AnthropicCapabilityBanner";
import { NavBar } from "@saas/shared/components/NavBar";
import { PersonalKeyNotice } from "@saas/shared/components/PersonalKeyNotice";
import { ShellNoticeRegion } from "@saas/shared/components/ShellNoticeRegion";
import { FocusModeProvider } from "@saas/shared/contexts/FocusModeContext";
import {
	SidebarCollapseProvider,
	useSidebarCollapse,
} from "@saas/shared/contexts/SidebarCollapseContext";
import {
	isAgentBuilderPath,
	isFullHeightPath,
} from "@saas/shared/lib/full-height-routes";
import {
	SHELL_DOCK_GUTTER_CLASS,
	SHELL_DOCK_LAYER_CLASS,
	SHELL_LAUNCHER_CLEARANCE_CLASS,
	shellContentOffsetClass,
	shellDockOffsetClass,
} from "@saas/shared/lib/shell-layout";
import { LogTimeDialog } from "@saas/time-tracking/components/SearchTimeActions";
import { TimerWidget } from "@saas/time-tracking/components/TimerWidget";
import { BuildVersionWatcher } from "@shared/components/BuildVersionWatcher";
import { cn } from "@ui/lib";
import { usePathname } from "next/navigation";
import { type PropsWithChildren, useState } from "react";
import {
	FullscreenProvider,
	useFullscreen,
} from "../contexts/FullscreenContext";
import {
	GlobalSearchProvider,
	GlobalSearchTrigger,
} from "./global-search/GlobalSearch";
import type { SearchDestination } from "./global-search/search-destination";

type AppWrapperProps = PropsWithChildren<{
	searchSettings?: readonly SearchDestination[];
}>;

function AppWrapperContent({ children, searchSettings }: AppWrapperProps) {
	const { isFullscreen } = useFullscreen();
	const { isCollapsed } = useSidebarCollapse();
	const pathname = usePathname();
	const isFullHeightRoute = isFullHeightPath(pathname ?? "");
	const isAgentBuilder = isAgentBuilderPath(pathname ?? "");
	const showNavigation = config.ui.saas.useSidebarLayout && !isAgentBuilder;
	const [timerDock, setTimerDock] = useState<HTMLDivElement | null>(null);

	// All routes use full-width layout — no card wrapper or outer padding
	const mainPaddingClasses = isFullHeightRoute
		? "p-0"
		: SHELL_LAUNCHER_CLEARANCE_CLASS;
	const mainSurfaceClasses = cn(
		"flex min-h-0 flex-col w-full flex-1",
		isFullHeightRoute ? "h-full overflow-hidden" : "",
	);
	const innerSpacingClasses = "flex-1";
	const showCompactRail =
		config.ui.saas.useSidebarLayout &&
		(isFullscreen || !!pathname?.endsWith("/agents/fabric-ai"));
	const baseHeightClasses = (() => {
		if (isAgentBuilder) {
			return "min-h-0 flex-1";
		}
		if (config.ui.saas.useSidebarLayout && !showCompactRail) {
			const sidebarOffset = shellContentOffsetClass(isCollapsed);
			return isFullHeightRoute
				? cn("flex-1 h-[calc(100vh-4rem)]", sidebarOffset)
				: cn("flex-1 min-h-[calc(100vh-4rem)]", sidebarOffset);
		}
		if (showCompactRail) {
			// The compact rail IS the collapsed sidebar, so it takes the
			// collapsed offset whatever the user's own preference is.
			const railOffset = shellContentOffsetClass(true);
			return isFullHeightRoute
				? cn("flex-1 h-[calc(100vh-4rem)]", railOffset)
				: cn("flex-1 min-h-[calc(100vh-4rem)]", railOffset);
		}
		return isFullHeightRoute
			? "flex-1 h-[calc(100vh-4rem)]"
			: "flex-1 min-h-[calc(100vh-4rem)]";
	})();

	return (
		<div
			className={cn(
				"flex flex-col min-w-0 bg-background",
				isAgentBuilder
					? "h-dvh overflow-hidden"
					: isFullHeightRoute
						? "h-screen overflow-hidden"
						: "min-h-screen overflow-x-clip",
				[config.ui.saas.useSidebarLayout ? "" : ""],
			)}
		>
			{/* Skip to main content — visible on focus for keyboard users */}
			<a
				href="#main-content"
				className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:outline-none focus:ring-2 focus:ring-primary focus:shadow-lg"
			>
				Skip to main content
			</a>
			<NavBar
				forceCollapsed={showCompactRail}
				showNavigation={showNavigation}
				searchSettings={searchSettings}
			/>
			{!showNavigation && (
				<div className="flex shrink-0 justify-end border-b border-border px-4 py-1">
					<GlobalSearchTrigger onboardingTarget="nav-global-search" />
				</div>
			)}
			<div
				className={cn(
					"flex min-h-0 flex-col transition-[margin] duration-200 ease-in-out",
					innerSpacingClasses,
					baseHeightClasses,
				)}
			>
				<main
					id="main-content"
					// Focusable only from script: the skip link and controls
					// that remove themselves hand focus here.
					tabIndex={-1}
					className={cn(
						mainSurfaceClasses,
						mainPaddingClasses,
						"outline-hidden",
						[config.ui.saas.useSidebarLayout ? "" : ""],
					)}
				>
					<div
						className={cn(
							"min-h-0 min-w-0 max-w-full flex flex-col flex-1 w-full",
							isFullHeightRoute
								? "h-full overflow-hidden"
								: "px-6",
						)}
					>
						{/* Four advisory banners share this column, and their
						 * order is fixed here by the urgency of the block each
						 * describes — never by whichever component happens to
						 * sit higher in the markup. With no provider
						 * configured no user-facing AI runs at all, so that
						 * notice leads; a whole capability class being
						 * unavailable — document search, retrieval, the
						 * context step — outranks a usage limit that bites
						 * only some calls; a stale build bites nothing yet.
						 * They can render at once (an organization can lose
						 * its provider and carry a usage breach in the same
						 * hour), though the capability notice deliberately
						 * stays silent while the first one speaks: "nothing
						 * resolves" already covers "this provider cannot
						 * embed".
						 *
						 * Mounted here rather than in the organization layout,
						 * for the reason recorded when the usage-limit banner
						 * arrived: this point sits inside the sidebar-offset
						 * content area, and the outer (saas) layout would
						 * render them full-width and overlap the fixed NavBar.
						 * It is also the ONE mount that serves both the
						 * organization layout and the account layout, which is
						 * what the AI notice needs — it was mounted per
						 * dashboard before, and said nothing anywhere else.
						 * Each renders nothing when it has nothing to say. */}
						{/* The AI notices float above the page instead
						 * of sitting in flow: in flow they pushed every page
						 * title down by their own height. The same note also
						 * recorded that they "covered the header when they
						 * arrived late"; that half is unreproduced, and an
						 * unpositioned in-flow element cannot cover a sibling
						 * — the routes painting their own `fixed inset-y-0`
						 * chrome are the likelier cause. Treat it as an open
						 * observation, not a settled mechanism. They dock to the
						 * bottom-right corner of the content area, offset by
						 * the sidebar so they never sit over the nav, and
						 * the wrapper ignores pointer events so the page
						 * under the gaps stays clickable. Order is still
						 * top-to-bottom by urgency. */}
						<div
							className={cn(
								"pointer-events-none fixed inset-x-0 bottom-4 flex flex-col items-end gap-2",
								SHELL_DOCK_LAYER_CLASS,
								SHELL_DOCK_GUTTER_CLASS,
								shellDockOffsetClass(isCollapsed),
							)}
						>
							<ChatgptPlanReconnectDockNotice />
							<ChatgptPlanSharedFallbackDockNotice />
							<AiGatewayWarningBanner />
							<PersonalKeyNotice />
							<AnthropicCapabilityBanner />
							<AiUsageLimitBanner />
							{/* The running timer's chip, portalled here by
							 * `TimerWidget` (mounted below) so it never sits
							 * on a page's own controls. Last, so it docks in
							 * the corner under any notice. */}
							<div
								ref={setTimerDock}
								className="pointer-events-auto empty:hidden"
							/>
						</div>
						{/* Detects a stale build; its backstop countdown
						 * banner renders here in flow, never as a fixed
						 * overlay, so it cannot cover the page. */}
						<BuildVersionWatcher />
						{/* Below the Backstop banner on purpose: a warning that
						 * precedes a forced reload outranks a security nudge, so
						 * it keeps the top slot. Everything in this region sits
						 * in flow and reserves its own height, so page content
						 * moves down instead of being covered. */}
						<ShellNoticeRegion />
						{/* The running timer's widget, once for the whole
						 * shell so its open panel and its "Saved" state
						 * survive navigation. Its chip renders into the dock
						 * above. Organization context only. */}
						<TimerWidget dockSlot={timerDock} />
						<LogTimeDialog />
						{children}
					</div>
				</main>
			</div>
			{/* Global "Get started" experience — the contextual drawer, the
			 * guided spotlight tour, and one-off "Show me" highlights. Renders
			 * nothing until launched (or auto-launched on first login). Mounted
			 * here so it overlays every /app page and survives navigation. */}
			<GetStartedController />
			{/* Blocking role/function-tag gate (Fizzy #2264). Renders nothing
			 * unless enforcement is on AND the user has no default tags.
			 * Mounted here, beside the Get-started controller, so it overlays
			 * every /app page and survives navigation. */}
			<FunctionTagsRequiredGate />
		</div>
	);
}

export function AppWrapper({ children, searchSettings }: AppWrapperProps) {
	return (
		<FullscreenProvider>
			<SidebarCollapseProvider>
				<FocusModeProvider>
					{/* TiptapEditorRegistry wraps the same subtree as the
					 * Fabric Agent Launcher so the Excalidraw chat -> editor
					 * auto-insert resolver (`useActiveTipTapEditor`) can read
					 * the launcher's context AND the registered TipTap
					 * editors from a single React tree. See spec
					 * `fabric/specs/2026-05-23-excalidraw-auto-insert/spec.md`
					 * § 8 (table row: TiptapEditorRegistry) + § 9 (resolver
					 * algorithm). No XOR-sensitive data lives in this
					 * registry -- it holds Editor refs + projectId strings
					 * only; the resolver filters by projectId so cross-tenant
					 * lookups are impossible. */}
					<TiptapEditorRegistryProvider>
						<FabricAgentLauncherProvider
							sidebar={config.ui.saas.useSidebarLayout}
						>
							<GlobalSearchProvider>
								<AppWrapperContent
									searchSettings={searchSettings}
								>
									{children}
								</AppWrapperContent>
							</GlobalSearchProvider>
						</FabricAgentLauncherProvider>
					</TiptapEditorRegistryProvider>
				</FocusModeProvider>
			</SidebarCollapseProvider>
		</FullscreenProvider>
	);
}
