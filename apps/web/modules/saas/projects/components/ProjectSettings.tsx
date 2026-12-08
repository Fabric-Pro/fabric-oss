"use client";

import { PROJECT_SETTINGS_SECTIONS } from "@repo/config/project-settings";
import type { Prisma } from "@repo/database";
import type { EngagementProfile } from "@repo/database/prisma/generated/enums";
import { useRegisterFabricAgentPlace } from "@saas/agents/lib/agent-page-view";
import { settingsSectionPlace } from "@saas/agents/lib/fabric-location";
import { PageTourButton } from "@saas/get-started/components/PageTourButton";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { CapabilityGateBanner } from "@saas/projects/components/capability-gates/CapabilityGateBanner";
import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import type { ClarifyingQuestionFrequency } from "@saas/shared/components/copilot/useClarifyingQuestions";
import { PrototypeKitSettings } from "@saas/prototypes/components/PrototypeKitSettings";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { isMonitoringFeatureEnabled } from "@saas/shared/lib/feature-flags";
import { ProjectTimeTrackingSettings } from "@saas/time-tracking/components/ProjectTimeTrackingSettings";
import { GoogleDriveIcon } from "@saas/workflows/lib/plugins/google-drive/icon";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Card } from "@ui/components/card";
import {
	DestructiveTooltip,
	type DestructiveTooltipCopy,
} from "@ui/components/destructive-tooltip";
import { AlertTriangleIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	type ProjectTabMeta,
	useProjectTabCustomization,
} from "../lib/project-tab-preferences";
import { ActionItemRoutingSettings } from "./ActionItemRoutingSettings";
import {
	CHAT_MONITORS_SECTION_ID,
	scrollToChatMonitors,
} from "./ConnectChatChannelButton";
import { LaunchFabricDesktopBar } from "./coding-runs/LaunchFabricDesktopBar";
import { FieldMappingPanel } from "./field-mapping/FieldMappingPanel";
import { GoogleDocsSelectorDialog } from "./GoogleDocsSelectorDialog";
import { MeetingTranscriptSyncSettings } from "./MeetingTranscriptSyncSettings";
import { PrdSourceSettings } from "./PrdSourceSettings";
import { PreInvestigateSettings } from "./PreInvestigateSettings";
import { ProjectAiAssistantTab } from "./ProjectAiAssistantTab";
import { ProjectCategoriesSettings } from "./ProjectCategoriesSettings";
import { ProjectConnectionsSettings } from "./ProjectConnectionsSettings";
import { ProjectDatabricksKnowledgeSettings } from "./ProjectDatabricksKnowledgeSettings";
import { ProjectEngagementSettings } from "./ProjectEngagementSettings";
import { ProjectGeneralSettings } from "./ProjectGeneralSettings";
import { ProjectImplementationDefaultsSettings } from "./ProjectImplementationDefaultsSettings";
import { ProjectInitiativesSettings } from "./ProjectInitiativesSettings";
import { ProjectManagementSettings } from "./ProjectManagementSettings";
import { ProjectMembersSettings } from "./ProjectMembersSettings";
import { ProjectNewsletterSettings } from "./ProjectNewsletterSettings";
import { ProjectRepositoryIntegrationSettings } from "./ProjectRepositoryIntegrationSettings";
import { ProjectSettingsNav, type SettingsTab } from "./ProjectSettingsNav";
import { ProjectSettingsSearch } from "./ProjectSettingsSearch";
import { ProjectStageVisibilitySettings } from "./ProjectStageVisibilitySettings";
import { ProjectTabVisibilitySettings } from "./ProjectTabVisibilitySettings";
import { PublishingSuiteSettings } from "./PublishingSuiteSettings";
import { ProjectEnvironmentsSettings } from "./qa-settings/ProjectEnvironmentsSettings";
import { TestingSettingsPanel } from "./qa-settings/TestingSettingsPanel";
import { RagSettingsForm } from "./RagSettingsForm";
import { SlackChannelMonitorSettings } from "./SlackChannelMonitorSettings";
import {
	ENVIRONMENT_SETTINGS_ENABLED,
	NAVIGATE_TO_SETTINGS_TAB_EVENT,
	type NavigateToSettingsTabDetail,
	PM_SETTINGS_ANCHOR_ID,
	scrollToWhenRendered,
} from "./settings-tab-navigation";
import {
	resolveStoredSettingsTab,
	type SettingsTabGates,
} from "./settings-tab-storage";
import { TeamsChannelMonitorSettings } from "./TeamsChannelMonitorSettings";
import { TeamsChatMonitorSettings } from "./TeamsChatMonitorSettings";

type Project = {
	id: string;
	name: string;
	description: string | null;
	status: string;
	projectTypes: string[];
	icon: string | null;
	color: string | null;
	tags: string[] | null;
	techStack: string[] | null;
	features: string[] | null;
	goals: string | null;
	createdAt: Date | string;
	updatedAt: Date | string;
	organizationId?: string | null;
	projectManagementMcpServerId?: string | null;
	projectManagementMcpConfigId?: string | null;
	projectManagementContainerId?: string | null;
	projectManagementContainerName?: string | null;
	projectManagementAdditionalContext?: Prisma.JsonValue | null;
	pmFieldMappingEnabled?: boolean;
	prdSourceContextId?: string | null;
	prdSourceTitle?: string | null;
	prdSourceUrl?: string | null;
	repositoryUrl?: string | null;
	repositoryOwner?: string | null;
	repositoryName?: string | null;
	defaultBranch?: string | null;
	implementationDefaultChannel?: string | null;
	implementationDefaultProvider?: string | null;
	meetingTranscriptSyncEnabled?: boolean;
	meetingTranscriptSyncIntervalMin?: number | null;
	meetingTranscriptSyncLastRun?: Date | string | null;
	meetingTranscriptAutoAnalyzeEnabled?: boolean;
	teamsChannelMonitorEnabled?: boolean;
	teamsChannelMonitorIntervalMin?: number | null;
	teamsChannelMonitorQuietWindowMin?: number | null;
	teamsChannelMonitorLastRun?: Date | string | null;
	teamsChatMonitorEnabled?: boolean;
	teamsChatMonitorIntervalMin?: number | null;
	teamsChatMonitorQuietWindowMin?: number | null;
	teamsChatMonitorLastRun?: Date | string | null;
	slackChannelMonitorEnabled?: boolean;
	slackChannelMonitorDebounceMs?: number | null;
	slackChannelMonitorMaxHoldMs?: number | null;
	slackChannelMonitorLastRun?: Date | string | null;
	actionItemRoutingEnabled?: boolean;
	preInvestigateThreshold?: number | null;
	preInvestigateAuto?: boolean | null;
	// Attachment retention (Fizzy #1749). The stored override, plus the window
	// the purge would actually apply right now (resolved server-side through
	// project -> organization -> server default) for the form's placeholder.
	attachmentRetentionDays?: number | null;
	effectiveAttachmentRetentionDays?: number;
	userId: string;
	userRole?: string | null;
	// Server-resolved capability flag (PROJECT_SETTINGS_EDIT) that honours org
	// admins/owners without an explicit ProjectMember row — see get-project.ts.
	// Non-null boolean at runtime (from userHasProjectPermission).
	canEditSettings?: boolean;
	canUpdateProject?: boolean;
	// Publishing Suite manual-generate capability (PUBLISHING_TOPIC_CREATE),
	// which Editors hold too — deliberately separate from `canEditSettings`
	// (admin/owner only). See get-project.ts and PublishingSuiteSettings.tsx.
	canPublish?: boolean;
	hiddenMaturationStatuses?: string[] | null;
	readOnlyMode?: boolean | null;
	usesFabricUiKit?: boolean | null;
	initiativesEnabled?: boolean | null;
	initiativeCount?: number;
	clarifyingQuestionFrequency?: ClarifyingQuestionFrequency | null;
	canManageGovernance?: boolean;
	// Engagement profile, governance flags, vision (Slice 0)
	engagementProfile?: EngagementProfile;
	engagementProfileUpdatedAt?: Date | string | null;
	enforceSpecifyGate?: boolean;
	enforceSpikeGate?: boolean;
	enforceDiscoveryGate?: boolean;
	documentTiersAdvisory?: boolean;
	quotedPhases?: string[];
	visionPurpose?: string | null;
	visionCoreActions?: string[];
	visionCycle?: string | null;
	stageApprovers?: Array<{ userId: string }>;
	repositoryIntegrations?: Array<{
		id: string;
		status: string;
		provider: string;
		repositoryOwner: string;
		repositoryName: string;
		authMethod?: string;
	}>;
};

type Props = {
	project: Project;
	canDelete?: boolean;
	currentUserId?: string;
	/** Tab-bar metadata from ProjectDetails, for the visibility admin panel. */
	tabMeta?: readonly ProjectTabMeta[];
};

// Tab-scoped (sessionStorage) key for the active settings sub-tab. Mirrored by
// `navigateToProjectSettingsTab` — both must stay on sessionStorage so in-app
// deep links still work (same tab) without leaking sub-tab state across browser tabs.
const STORAGE_KEY_PREFIX = "fabric-project-settings-tab-";

function settingsSectionId(projectId: string, tab: SettingsTab) {
	return `project-settings-section-${projectId}-${tab}`;
}

// Non-destructive sub-tabs are deep-linkable from Readiness CTAs and notifications
// (never route a deep link into a role-gated destructive tab like `danger`).
// Feature-flag gates are enforced via `resolveStoredSettingsTab` before switching.
const DEEP_LINKABLE_SETTINGS_TABS: SettingsTab[] = [
	"general",
	"engagement",
	"ai-assistant",
	"navigation",
	"knowledge",
	"development",
	"project-management",
	"connections",
	"agent-runtime",
	"members",
	// The overview's "Check search" prompt also leads here (read-only for viewers).
	"retrieval",
	"environments",
	"testing",
	"newsletter",
	"publishing",
	"time-tracking",
];

function resolveRequestedSettingsTab(
	requested: string | null,
	anchorId: string | null | undefined,
	gates: SettingsTabGates,
): SettingsTab | null {
	if (!requested) {
		return null;
	}
	const effective =
		requested === "development" && anchorId === PM_SETTINGS_ANCHOR_ID
			? "project-management"
			: requested;
	return resolveStoredSettingsTab(effective, gates);
}

// Publishing Suite is scoped to named organizations, so — unlike
// `ENVIRONMENT_SETTINGS_ENABLED` — it cannot be a module constant:
// `NEXT_PUBLIC_*` is inlined at build time and one build serves every
// organization. The value is read inside the component from the nearest
// FeatureFlagProvider, which the organization layout mounts resolved for that
// organization.

function useSettingsTab(projectId: string, gates: SettingsTabGates) {
	const [tab, setTabState] = useState<SettingsTab>(() => {
		if (typeof window === "undefined") {
			return "general";
		}
		try {
			const stored = sessionStorage.getItem(
				`${STORAGE_KEY_PREFIX}${projectId}`,
			);
			return resolveStoredSettingsTab(stored, gates) ?? "general";
		} catch {
			// ignore
		}
		return "general";
	});

	const setTab = useCallback(
		(next: SettingsTab) => {
			setTabState(next);
			try {
				sessionStorage.setItem(
					`${STORAGE_KEY_PREFIX}${projectId}`,
					next,
				);
			} catch {
				// ignore
			}
		},
		[projectId],
	);

	/**
	 * Switch sub-tab when something already on screen asks for one.
	 *
	 * The state above reads sessionStorage in its initializer, which runs once,
	 * on mount. That is enough when the deep link arrives from another tab —
	 * Settings mounts fresh and picks the key up. It is not enough when Settings
	 * is ALREADY open: `ProjectDetails` switches its top-level tab to "settings",
	 * which it already is, this component never remounts, and the click does
	 * nothing at all. Found in staging QA of the readiness checklist, where
	 * "Connect PM tool" landed you on Settings and every later item — "Edit
	 * description", "Connect codebase" — was then dead.
	 */
	useEffect(() => {
		const onNavigate = (event: Event) => {
			const detail = (event as CustomEvent<NavigateToSettingsTabDetail>)
				.detail;
			if (detail?.projectId !== projectId) {
				return;
			}
			const resolved = resolveRequestedSettingsTab(
				detail.settingsTab,
				undefined,
				gates,
			);
			// `null` means the requested tab is gated off for this viewer —
			// leave them where they are rather than bouncing them to General.
			if (resolved) {
				setTab(resolved);
			}
		};
		window.addEventListener(NAVIGATE_TO_SETTINGS_TAB_EVENT, onNavigate);
		return () =>
			window.removeEventListener(
				NAVIGATE_TO_SETTINGS_TAB_EVENT,
				onNavigate,
			);
	}, [projectId, gates, setTab]);

	return [tab, setTab] as const;
}

export function ProjectSettings({
	project,
	canDelete = false,
	currentUserId,
	tabMeta,
}: Props) {
	const tabCustomization = useProjectTabCustomization({
		projectId: project.id,
	});
	const pmFieldMappingEnabled = project.pmFieldMappingEnabled ?? false;
	const publishingSuiteEnabled = useFeatureFlag("PUBLISHING_SUITE");
	const prototypeSandboxEnabled = useFeatureFlag("PROTOTYPE_SANDBOX");
	// Time is tracked on an organization's projects only.
	const timeTrackingEnabled = Boolean(project.organizationId);
	const gates = useMemo<SettingsTabGates>(
		() => ({
			qaEnabled: ENVIRONMENT_SETTINGS_ENABLED,
			publishingEnabled: publishingSuiteEnabled,
			timeTrackingEnabled,
		}),
		[publishingSuiteEnabled, timeTrackingEnabled],
	);
	const [settingsTab, setSettingsTab] = useSettingsTab(project.id, gates);
	useRegisterFabricAgentPlace({
		level: 3,
		text:
			settingsSectionPlace(settingsTab) ??
			`Settings section: ${settingsTab}`,
	});
	const navigationRevision = useRef(0);
	// Honor a `?settingsTab=<id>` (and optional `?settingsAnchor=<id>`) deep link
	// so notifications and Readiness CTAs land directly on the target sub-tab and
	// scroll to the matching card. Wait until `?tab=` has been stripped by
	// `useProjectTabDeepLink` so URL cleanups never race, then strip the consumed
	// settings params without requiring `usePathname` (which partial test mocks omit).
	const router = useRouter();
	const settingsSearch = useSearchParams().toString();
	useEffect(() => {
		const next = new URLSearchParams(settingsSearch);
		if (next.has("tab")) {
			return;
		}
		const requested = next.get("settingsTab");
		const requestedAnchor = next.get("settingsAnchor");
		let didConsume = false;
		if (
			requested &&
			DEEP_LINKABLE_SETTINGS_TABS.includes(requested as SettingsTab)
		) {
			const resolved = resolveRequestedSettingsTab(
				requested,
				requestedAnchor,
				gates,
			);
			if (resolved) {
				setSettingsTab(resolved);
			}
			next.delete("settingsTab");
			didConsume = true;
		}
		if (requestedAnchor) {
			scrollToWhenRendered(requestedAnchor);
			next.delete("settingsAnchor");
			didConsume = true;
		}
		if (didConsume && typeof window !== "undefined") {
			const query = next.toString();
			const targetUrl = query
				? `${window.location.pathname}?${query}`
				: window.location.pathname;
			if (typeof router.replace === "function") {
				router.replace(targetUrl, { scroll: false });
			} else {
				window.history.replaceState(
					window.history.state,
					"",
					targetUrl,
				);
			}
		}
	}, [settingsSearch, router, gates, setSettingsTab]);
	// Chat channels are LINKED on the Knowledge tab, but SELECTED on the
	// Newsletter and Publishing cards. Switching the tab is not enough: the
	// monitor cards sit well below the fold of a long tab, so a reader who
	// clicked "Connect a channel" would land at the top with nothing obviously
	// different. The scroll is deferred rather than run in this handler because
	// the anchor does not exist until the Knowledge tab has rendered.
	const [scrollToChatMonitorsPending, setScrollToChatMonitorsPending] =
		useState(false);
	const navigateToChatChannels = useCallback(() => {
		setSettingsTab("knowledge");
		setScrollToChatMonitorsPending(true);
	}, [setSettingsTab]);
	useEffect(() => {
		if (!scrollToChatMonitorsPending || settingsTab !== "knowledge") {
			return;
		}
		setScrollToChatMonitorsPending(false);
		scrollToChatMonitors();
	}, [scrollToChatMonitorsPending, settingsTab]);

	const [googleDocsDialogOpen, setGoogleDocsDialogOpen] = useState(false);
	const googleDocsContextEnabled = isMonitoringFeatureEnabled(
		"feature-google-docs-context",
	);
	const { basePath } = useOrganizationContext();
	const { confirm } = useConfirmationAlert();
	const t = useTranslations("tooltips.projectSettings");
	const deleteProjectCopy = t.raw("deleteProject") as DestructiveTooltipCopy;

	const deleteMutation = useMutation({
		mutationFn: async () => {
			return await orpcClient.projects.delete({ id: project.id });
		},
		onSuccess: () => {
			toast.success("Project moved to trash", {
				description:
					"You can restore it within 7 days from the Deleted tab.",
			});
			router.push(`${basePath}/projects`);
		},
		onError: (error) => {
			toast.error("Failed to delete project", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	function handleDelete() {
		confirm({
			title: "Delete Project",
			message: `Are you sure you want to delete "${project.name}"? The project will be moved to trash and automatically deleted after 7 days. You can restore it from the Deleted tab.`,
			confirmLabel: "Delete",
			cancelLabel: "Cancel",
			destructive: true,
			onConfirm: () => {
				deleteMutation.mutate();
			},
		});
	}

	// Status indicators for nav items
	const navStatus = {
		knowledge: !!(
			project.prdSourceContextId || project.meetingTranscriptSyncEnabled
		),
		development: !!(
			project.repositoryUrl ||
			(project.repositoryIntegrations &&
				project.repositoryIntegrations.length > 0)
		),
		"project-management": !!project.projectManagementMcpConfigId,
		"agent-runtime": !!(
			project.implementationDefaultChannel ||
			project.implementationDefaultProvider
		),
		members: true, // always has at least the owner
	};

	const sectionTitleClass =
		"text-[11px] font-medium uppercase tracking-wide text-muted-foreground";

	// Admin-configurable settings (Read-only mode, clarifying-question frequency)
	// are gated on PROJECT_SETTINGS_EDIT. Prefer the server's capability flag,
	// which honours org admins/owners who have no explicit ProjectMember row —
	// the same fallback the settings mutations enforce. Fall back to the raw
	// role string only for payloads that predate `canEditSettings`. Using the
	// raw role alone would show an authorized org admin a disabled control.
	const canEditSettings =
		project.canEditSettings ??
		(project.userRole === "owner" || project.userRole === "project_admin");

	const canEditStageVisibility =
		project.canUpdateProject ??
		(canEditSettings || project.userRole === "editor");

	const activeSection = PROJECT_SETTINGS_SECTIONS.find(
		({ id }) => id === settingsTab,
	);

	return (
		<div className="grid grid-cols-1 gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
			{project.organizationId && (
				<ProjectSettingsSearch
					key={`${project.id}:${project.organizationId}`}
					projectId={project.id}
					organizationId={project.organizationId}
					getNavigationRevision={() => navigationRevision.current}
					onOpenSection={(tab) => {
						if (
							tab === "danger" ||
							resolveStoredSettingsTab(tab, gates) !== tab
						) {
							return false;
						}
						setSettingsTab(tab);
						scrollToWhenRendered(
							settingsSectionId(project.id, tab),
							{
								focus: true,
							},
						);
						return true;
					}}
				/>
			)}
			<ProjectSettingsNav
				activeTab={settingsTab}
				onTabChange={(tab) => {
					navigationRevision.current += 1;
					setSettingsTab(tab);
				}}
				status={navStatus}
				attention={
					project.readOnlyMode
						? { "ai-assistant": "Read-only mode is on" }
						: undefined
				}
				showDanger={canDelete}
				showQa={ENVIRONMENT_SETTINGS_ENABLED}
				showPublishing={publishingSuiteEnabled}
				showTimeTracking={timeTrackingEnabled}
			/>

			<section
				id={settingsSectionId(project.id, settingsTab)}
				aria-label={activeSection?.label}
				tabIndex={-1}
				data-onboarding-target="project-settings-content"
				className="min-w-0"
			>
				<div className="mb-4 flex justify-end">
					<PageTourButton pageId="settings" />
				</div>
				{settingsTab === "general" && (
					<div className="space-y-10">
						<ProjectGeneralSettings project={project} />
					</div>
				)}
				{/* How the engagement is run: profile, gates, approvers, vision
				    (ADR-020). Its own section so it is not buried under General. */}
				{settingsTab === "engagement" && (
					<div className="space-y-10">
						<ProjectEngagementSettings project={project} />
					</div>
				)}
				{/* Behaviour rather than identity: whether the project is
				    read-only, how the assistant asks, how deep QA goes, and
				    which prompt each action runs. */}
				{settingsTab === "ai-assistant" && (
					<ProjectAiAssistantTab
						project={project}
						canEdit={canEditSettings}
						onOpenTestingSettings={
							ENVIRONMENT_SETTINGS_ENABLED
								? () => setSettingsTab("testing")
								: undefined
						}
					/>
				)}
				{/* Which project tabs members see. */}
				{settingsTab === "navigation" && (
					<div className="space-y-6">
						{tabMeta && (
							<ProjectTabVisibilitySettings
								tabs={tabMeta}
								config={tabCustomization.config}
								canEdit={canEditSettings}
								saving={tabCustomization.saveConfig.isPending}
								onSave={(cfg, handlers) =>
									tabCustomization.saveConfig.mutate(cfg, {
										onError: handlers.onError,
										onSuccess: () =>
											toast.success(
												"Tab visibility saved",
											),
									})
								}
							/>
						)}
					</div>
				)}
				{settingsTab === "knowledge" && (
					<div className="space-y-4">
						<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
							<div>
								<p className={sectionTitleClass}>
									Project Knowledge
								</p>
								<h3 className="mt-2 text-xl font-semibold text-foreground">
									Source material Fabric can search and reuse
								</h3>
								<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
									Connect the systems where your PRDs, docs,
									and reference material already live. Fabric
									keeps these sources available as project
									knowledge so agents and research runs can
									work from the same source of truth.
								</p>
							</div>
							{googleDocsContextEnabled && (
								<Button
									variant="outline"
									size="sm"
									className="shrink-0"
									onClick={() =>
										setGoogleDocsDialogOpen(true)
									}
								>
									<GoogleDriveIcon className="mr-2 size-4" />
									Add from Google Docs
								</Button>
							)}
						</div>
						{googleDocsContextEnabled && (
							<GoogleDocsSelectorDialog
								open={googleDocsDialogOpen}
								onOpenChange={setGoogleDocsDialogOpen}
								projectId={project.id}
								organizationId={project.organizationId ?? null}
							/>
						)}
						<div className="space-y-6">
							<PrdSourceSettings project={project} />
							<ProjectDatabricksKnowledgeSettings
								projectId={project.id}
								organizationId={project.organizationId ?? null}
								canEdit={canEditSettings}
							/>
							<div data-onboarding-target="settings-meeting-transcripts">
								<MeetingTranscriptSyncSettings
									projectId={project.id}
									organizationId={
										project.organizationId ?? null
									}
									canEdit={canEditSettings}
									project={project}
									transcriptFolders
								/>
							</div>
							{/* One anchor around all three: the readiness item is
							    "a chat app is connected", and any of these
							    satisfies it. */}
							{/* Two attributes, two owners: the onboarding target
							    belongs to the Get Started registry and its drift
							    test, the id to the "Connect a channel" affordance
							    on the newsletter and publishing cards. Sharing one
							    would leave a rename green on the tested side and
							    silently broken on the other. */}
							<div
								id={CHAT_MONITORS_SECTION_ID}
								className="space-y-4"
								data-onboarding-target="settings-chat-monitors"
							>
								{/* Once, above all three cards, and never on each:
								    Work Capture needs a conversation linked in any
								    of them, so the warning is about the group
								    (Fizzy #1930). */}
								<CapabilityGateBanner capabilityKey="settings.work-capture" />
								<TeamsChannelMonitorSettings
									projectId={project.id}
									organizationId={
										project.organizationId ?? null
									}
									project={project}
								/>
								<TeamsChatMonitorSettings
									projectId={project.id}
									organizationId={
										project.organizationId ?? null
									}
									project={project}
								/>
								<SlackChannelMonitorSettings
									projectId={project.id}
									organizationId={
										project.organizationId ?? null
									}
									project={project}
								/>
							</div>
							{/* Governs what happens to what the four cards above
							    capture, so it belongs beside them rather than in
							    any one of their settings. */}
							<ActionItemRoutingSettings
								projectId={project.id}
								organizationId={project.organizationId ?? null}
								project={project}
								canEdit={canEditSettings}
							/>
							<PreInvestigateSettings
								projectId={project.id}
								organizationId={project.organizationId ?? null}
								project={project}
								canEdit={canEditSettings}
							/>
						</div>
					</div>
				)}

				{settingsTab === "development" && (
					<div className="space-y-6">
						<div>
							<p className={sectionTitleClass}>Development</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								Repositories
							</h3>
							<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
								Connect Git repositories, configure branches,
								and manage codebase indexing for this project.
							</p>
						</div>
						{currentUserId && (
							<ProjectRepositoryIntegrationSettings
								project={project}
								currentUserId={currentUserId}
								qaEnabled={ENVIRONMENT_SETTINGS_ENABLED}
							/>
						)}
						{prototypeSandboxEnabled && canEditSettings && (
							<PrototypeKitSettings project={project} />
						)}
					</div>
				)}

				{settingsTab === "connections" && (
					<div className="space-y-6">
						<div>
							<p className={sectionTitleClass}>Connections</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								Accounts &amp; credentials in use
							</h3>
							<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
								Everything this project uses to reach an
								external system, and whether each one works.
							</p>
						</div>
						<ProjectConnectionsSettings
							project={project}
							canEdit={canEditSettings}
							onOpenTab={setSettingsTab}
						/>
					</div>
				)}

				{settingsTab === "project-management" && (
					<div className="space-y-6">
						<div>
							<p className={sectionTitleClass}>
								Project Management
							</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								PM tool, feature stages &amp; work item types
							</h3>
							<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
								Connect your project management tool and choose
								which feature stages and work item types this
								project uses.
							</p>
						</div>
						<ProjectManagementSettings project={project} />
						{/* Also switches sync replace-mode, so it stays per-project. */}
						{pmFieldMappingEnabled && (
							<FieldMappingPanel project={project} />
						)}
						<ProjectStageVisibilitySettings
							project={project}
							canEdit={canEditStageVisibility}
						/>
						<ProjectInitiativesSettings
							project={project}
							canEdit={canEditSettings}
						/>
						<ProjectCategoriesSettings
							project={project}
							canEdit={canEditSettings}
						/>
					</div>
				)}

				{settingsTab === "agent-runtime" && (
					<div className="space-y-6">
						<div>
							<p className={sectionTitleClass}>Agent Runtime</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								Remote servers, Fabric Desktop &amp; harness
								defaults
							</h3>
							<p className="mt-2 max-w-3xl text-sm text-muted-foreground">
								Configure where coding tasks execute by default,
								manage personal or team remote servers, and
								connect Fabric Desktop on your machine.
							</p>
						</div>
						<ProjectImplementationDefaultsSettings
							project={project}
						/>
						<Card className="rounded-lg border p-6">
							<div className="space-y-4">
								<div className="space-y-1">
									<div className="flex flex-wrap items-center gap-2">
										<h4 className="text-base font-semibold text-foreground">
											Personal machine &amp; MCP
											connection
										</h4>
										<span className="rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
											Personal to you
										</span>
									</div>
									<p className="text-sm text-muted-foreground">
										Launch Fabric Desktop locally, register
										or delegate to a remote server, or copy
										the MCP setup for your coding CLI.
									</p>
								</div>
								<LaunchFabricDesktopBar
									projectId={project.id}
									projectName={project.name}
									organizationId={project.organizationId}
								/>
							</div>
						</Card>
					</div>
				)}

				{settingsTab === "members" && (
					<div className="space-y-4">
						<div>
							<p className={sectionTitleClass}>
								Access & Collaboration
							</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								Team access
							</h3>
						</div>
						<ProjectMembersSettings
							projectId={project.id}
							organizationId={project.organizationId}
						/>
					</div>
				)}

				{settingsTab === "time-tracking" && timeTrackingEnabled && (
					<ProjectTimeTrackingSettings
						projectId={project.id}
						canEdit={canEditSettings}
						reportHref={`${basePath}/projects/${project.id}/time-report`}
					/>
				)}

				{settingsTab === "retrieval" && (
					<RagSettingsForm projectId={project.id} />
				)}

				{settingsTab === "environments" && (
					<ProjectEnvironmentsSettings
						projectId={project.id}
						canEdit={canEditSettings}
					/>
				)}

				{settingsTab === "testing" && (
					// Nine short sections behind their own rail, rather than one
					// ~4,000px column. The panel owns the section order and the
					// composition — see `testing-sections.ts`.
					<TestingSettingsPanel
						project={project}
						canEdit={canEditSettings}
					/>
				)}

				{settingsTab === "newsletter" && (
					<div className="space-y-4">
						<div>
							<p className={sectionTitleClass}>
								Stakeholder Updates
							</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								Release notes newsletter
							</h3>
						</div>
						<ProjectNewsletterSettings
							projectId={project.id}
							organizationId={project.organizationId ?? null}
							canEdit={canEditSettings}
							onNavigateToRepositories={() =>
								setSettingsTab("development")
							}
							onNavigateToChatChannels={navigateToChatChannels}
						/>
					</div>
				)}

				{settingsTab === "publishing" && (
					<div className="space-y-4">
						<div>
							<p className={sectionTitleClass}>Publishing</p>
							<h3 className="mt-2 text-xl font-semibold text-foreground">
								Topic suggestions
							</h3>
						</div>
						<PublishingSuiteSettings
							projectId={project.id}
							organizationId={project.organizationId ?? null}
							canEdit={canEditSettings}
							canGenerate={project.canPublish ?? canEditSettings}
							onNavigateToChatChannels={navigateToChatChannels}
						/>
					</div>
				)}

				{settingsTab === "danger" && canDelete && (
					<Card className="rounded-lg border border-destructive/30 bg-destructive/[0.04]">
						<div className="p-6">
							<p className={sectionTitleClass}>Danger Zone</p>
							<h3 className="mt-2 text-lg font-semibold">
								Delete this project
							</h3>

							<div className="mt-5 rounded-lg border border-destructive/20 bg-background/60 p-5">
								<div className="flex items-start gap-3">
									<div className="rounded-lg border border-destructive/15 bg-destructive/10 p-2">
										<AlertTriangleIcon
											className="h-5 w-5 text-destructive"
											aria-hidden
										/>
									</div>
									<div className="flex-1">
										<p className="text-sm text-muted-foreground">
											The project will be moved to trash
											and automatically deleted after 7
											days. You can restore it from the
											Deleted tab.
										</p>
										<DestructiveTooltip
											copy={deleteProjectCopy}
										>
											<Button
												variant="destructive"
												onClick={handleDelete}
												disabled={
													deleteMutation.isPending
												}
												className="mt-4 w-full sm:w-auto"
											>
												{deleteMutation.isPending
													? "Deleting..."
													: "Delete This Project"}
											</Button>
										</DestructiveTooltip>
									</div>
								</div>
							</div>
						</div>
					</Card>
				)}
			</section>
		</div>
	);
}
