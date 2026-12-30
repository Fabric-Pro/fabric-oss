"use client";

import { useAnalytics } from "@analytics";
import { ContextSourceSubmitFooter } from "@saas/context-sources/components/ContextSourceSubmitFooter";
import { FileSourceTabContent } from "@saas/context-sources/components/FileSourceTabContent";
import { TextSourceTabContent } from "@saas/context-sources/components/TextSourceTabContent";
import { UrlSourceTabContent } from "@saas/context-sources/components/UrlSourceTabContent";
import { useFileSourceForm } from "@saas/context-sources/hooks/use-file-source-form";
import { useTextSourceForm } from "@saas/context-sources/hooks/use-text-source-form";
import { useUrlSourceForm } from "@saas/context-sources/hooks/use-url-source-form";
import type {
	ContextSourceAdded,
	ContextSourceSubmitAdapter,
} from "@saas/context-sources/lib/submit-adapter";
import { DropboxBrandIcon } from "@saas/data-connections/components/ProviderIcon";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useSettingsReturnUrl } from "@saas/settings/hooks/use-settings-return-url";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { isMonitoringFeatureEnabled } from "@saas/shared/lib/feature-flags";
import { ConfluenceIcon } from "@saas/workflows/lib/plugins/confluence/icon";
import { GoogleDriveIcon } from "@saas/workflows/lib/plugins/google-drive/icon";
import { MicrosoftTeamsIcon } from "@saas/workflows/lib/plugins/microsoft-teams/icon";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Label } from "@ui/components/label";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import {
	CloudIcon,
	FileIcon,
	FolderSyncIcon,
	GitBranchIcon,
	LinkIcon,
	LoaderIcon,
	PlugIcon,
	SettingsIcon,
	TextIcon,
} from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { isConfluenceMcpConfig } from "../lib/confluence-mcp-config";
import { DOCUMENT_TAG_OPTIONS } from "../lib/document-tag-options";
import { ConfluenceResourceBrowser } from "./ConfluenceResourceBrowser";
import { ConnectDocumentFolderDialog } from "./document-folders/ConnectDocumentFolderDialog";
import { GoogleDocsSelectorDialog } from "./GoogleDocsSelectorDialog";
import { IntegrationPageBrowser } from "./IntegrationPageBrowser";
import { NotionResourceBrowser } from "./NotionResourceBrowser";
import { SlackChannelSelectorDialog } from "./SlackChannelSelectorDialog";
import { TeamsChatSelectorDialog } from "./TeamsChatSelectorDialog";

// The File, Link and Text tab bodies are the shared context-source forms
// (`@saas/context-sources`), driven here by a project adapter. Everything only
// a project has stays in this file: Tag as Document, the readiness category
// requirement, wizard telemetry, and the Teams / Slack / Notion / Confluence /
// Google Docs tabs with their project-keyed caches.
//
// The two URL helpers are re-exported for the Link tab's regression tests,
// which predate the move and import them from here.
export {
	detectUrlScope,
	parseBulkUrlLines,
} from "@saas/context-sources/lib/url-source";

// Props.projectId is REQUIRED and stays required. The wizard pre-creation
// surface passes the DRAFT project's real `projectId` (Q1 DRAFT-as-host
// binding from the Unified Context Uploader Wizard spec §7.2). We
// deliberately do NOT add an optional `sessionId` prop here — both wizard
// and post-creation surfaces write directly to `ProjectContext` against
// the DRAFT/ACTIVE projectId. `WizardTempContext` is intentionally
// bypassed by the wizard surface after that spec.
type Props = {
	initialSource?: (typeof sourceTabs)[number]["id"];
	meetingActions?: React.ReactNode;
	onConnectRepository?: () => void;
	onCloseAutoFocus?: (event: Event) => void;
	projectId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/**
	 * Hosting surface tag used solely for telemetry routing on the new
	 * `project_context_added_during_wizard` event (spec
	 * `2026-05-23-unified-context-uploader-wizard` §9.2). The dialog
	 * behaves identically in both surfaces — the value is read-only inside
	 * the success branches that fire `trackEvent`.
	 *
	 * Defaults to `"post-creation"` so existing post-creation callers
	 * (project detail page, settings, etc.) keep their pre-spec behaviour
	 * without touching every call site. The wizard mount in
	 * `BasicInfoStep` passes `surface="wizard"` explicitly to drive the
	 * post-launch validation question: _does moving the entry point into
	 * the wizard actually drive more pre-creation context attachment?_
	 */
	surface?: "wizard" | "post-creation";
};

// Notion icon component.
//
// `aria-hidden="true"` because every render site in this file pairs the icon
// with a visible "Notion" text label (the tab label, the Notion Integration
// heading, the "Browse Notion Pages" button). The previous labeled-SVG variant
// caused the accessible name to compute as "NotionNotion" (icon-title +
// adjacent text), surfaced during staging Phase 2.A — anomaly A-2. Matches
// the SlackIcon pattern below + the canonical pattern in
// `marketing/home/components/BrandIcons.tsx#NotionIcon`.
function NotionIcon({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			focusable="false"
			className={className}
			viewBox="0 0 24 24"
			fill="currentColor"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d="M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.98-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466l1.823 1.447zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.84-.046.933-.56.933-1.167V6.354c0-.606-.233-.933-.746-.886l-15.177.887c-.56.046-.747.326-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.746 0-.933-.234-1.495-.933l-4.577-7.186v6.952l1.447.327s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.14c-.093-.514.28-.886.747-.933l3.222-.186zM2.077 1.028l13.681-.933c1.68-.14 2.1.093 2.8.606l3.876 2.754c.467.327.607.42.607.98v15.37c0 .96-.373 1.494-1.68 1.587l-15.458.934c-.98.047-1.447-.093-1.96-.747L.787 18.2c-.56-.7-.794-1.26-.794-1.96V2.42c0-.84.374-1.346 1.167-1.4l.917.008z" />
		</svg>
	);
}

// Slack icon component
function SlackIcon({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="currentColor"
			xmlns="http://www.w3.org/2000/svg"
			aria-hidden="true"
		>
			<path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z" />
		</svg>
	);
}

const sourceTabs = [
	{ id: "file", label: "File", icon: FileIcon },
	{ id: "link", label: "Link", icon: LinkIcon },
	{ id: "text", label: "notes", icon: TextIcon },
	{ id: "connectors", label: "connectors", icon: PlugIcon },
] as const;

const connectorTabs = [
	{ id: "teams", label: "Teams", icon: MicrosoftTeamsIcon },
	{ id: "slack", label: "Slack", icon: SlackIcon },
	{ id: "notion", label: "Notion", icon: NotionIcon },
	{ id: "confluence", label: "Confluence", icon: ConfluenceIcon },
	{ id: "google-docs", label: "Google Docs", icon: GoogleDriveIcon },
	{ id: "cloud-drive", label: "OneDrive / SharePoint", icon: CloudIcon },
	// Folders kept in step, not the Google Docs tab's single-document picks.
	// The panels say "folders"; the tab names only the drive.
	{ id: "google-drive-folders", label: "Google Drive", icon: FolderSyncIcon },
	{ id: "dropbox-folders", label: "Dropbox", icon: DropboxBrandIcon },
] as const;

type TabId = (typeof connectorTabs)[number]["id"];

/** The document-folder tabs, offered only where cloud drive folders are on. */
const CLOUD_DRIVE_TABS: ReadonlySet<TabId> = new Set([
	"cloud-drive",
	"google-drive-folders",
	"dropbox-folders",
]);

export function ContextUploaderDialog({
	initialSource = "file",
	meetingActions,
	onConnectRepository,
	onCloseAutoFocus,
	projectId,
	open,
	onOpenChange,
	surface = "post-creation",
}: Props) {
	const labels = useTranslations("projects.contexts.selection");
	const t = useTranslations("tooltips.contextSources");
	const queryClient = useQueryClient();

	// OneDrive, SharePoint, Google Drive and Dropbox document folders (#2808),
	// per organization. Not offered in the project wizard: a draft project has no
	// Context tab yet to follow the folders' reads on.
	const cloudDriveFolders =
		useFeatureFlag("CLOUD_DRIVE_FOLDERS") && surface === "post-creation";

	// Visible tab set — drop the Google Docs tab when its kill-switch is off.
	// Computed each render so a flag flip (env-driven, build-time today) is
	// picked up without further plumbing.
	const tabs = useMemo(
		() =>
			connectorTabs.filter(
				(tab) =>
					(tab.id !== "google-docs" ||
						isMonitoringFeatureEnabled(
							"feature-google-docs-context",
						)) &&
					(!CLOUD_DRIVE_TABS.has(tab.id) || cloudDriveFolders),
			),
		[cloudDriveFolders],
	);

	const [source, setSource] =
		useState<(typeof sourceTabs)[number]["id"]>(initialSource);
	const [connector, setConnector] = useState<TabId>("teams");
	const currentConnector = tabs.some((tab) => tab.id === connector)
		? connector
		: "teams";
	const activeTab = source === "connectors" ? currentConnector : source;
	const [googleDocsDialogOpen, setGoogleDocsDialogOpen] = useState(false);
	const [cloudDrivePickerOpen, setCloudDrivePickerOpen] = useState(false);
	const cloudDriveTrigger = useRef<HTMLButtonElement>(null);
	const [googleDrivePickerOpen, setGoogleDrivePickerOpen] = useState(false);
	const googleDriveTrigger = useRef<HTMLButtonElement>(null);
	const [dropboxPickerOpen, setDropboxPickerOpen] = useState(false);
	const dropboxTrigger = useRef<HTMLButtonElement>(null);

	// "Tag as Document" — project-only. Applies to every queued file (per
	// spec §7.1 — multi-file is "drop a batch", not a per-file editor), and
	// imports a tagged file as a project document.
	const [fileDocumentTag, setFileDocumentTag] = useState<string>("");

	// Classifying a link source only exists as a requirement alongside the
	// readiness checklist that consumes it. With the flag off this whole field
	// is absent and the link flow behaves exactly as it did before.
	const requireKnowledgeBaseCategory = useFeatureFlag("PROJECT_READINESS");

	// Teams dialog state
	const [teamsDialogOpen, setTeamsDialogOpen] = useState(false);

	// Slack dialog state
	const [slackDialogOpen, setSlackDialogOpen] = useState(false);

	// Notion dialog state
	const [notionDialogOpen, setNotionDialogOpen] = useState(false);
	const [selectedNotionMcpConfigId, setSelectedNotionMcpConfigId] = useState<
		string | null
	>(null);
	const [notionIntegrationDialogOpen, setNotionIntegrationDialogOpen] =
		useState(false);

	// Confluence dialog state
	const [confluenceDialogOpen, setConfluenceDialogOpen] = useState(false);
	const [selectedConfluenceMcpConfigId, setSelectedConfluenceMcpConfigId] =
		useState<string | null>(null);
	const [
		confluenceIntegrationDialogOpen,
		setConfluenceIntegrationDialogOpen,
	] = useState(false);

	// Get organization context
	const { organizationId, organizationSlug, basePath, userRole } =
		useOrganizationContext();
	const buildReturnUrl = useSettingsReturnUrl(projectId);

	// Analytics — `project_context_url_added` (URL Context Sources spec §13,
	// Group 10.1) fires for every accepted link, and
	// `project_context_added_during_wizard` (spec
	// `2026-05-23-unified-context-uploader-wizard` §9.2) once per successful
	// File / Link / Text row. Both stay project-only: the shared forms report
	// each addition through `onSourceAdded` and this dialog names the events.
	const { trackEvent } = useAnalytics();

	const handleSourceAdded = (added: ContextSourceAdded) => {
		if (added.contextType === "LINK") {
			trackEvent("project_context_url_added", {
				scope: added.scope,
				refreshMode: added.refreshMode,
				maxPages: added.maxPages,
				projectId,
				...(organizationId ? { organizationId } : {}),
			});
		}
		// `contextType` is the spec-defined enum value (LINK for a URL), not
		// the server-side type literal.
		trackEvent("project_context_added_during_wizard", {
			surface,
			contextType: added.contextType,
		});
	};

	// The project's side of the shared forms: each submission becomes a
	// `projects.contexts.*` call against this project, and the list the forms
	// refresh is this project's contexts list.
	const adapter = useMemo<ContextSourceSubmitAdapter>(
		() => ({
			createUploadUrl: async ({ filename, mimeType, size, title }) => {
				const { signedUploadUrl, contextId, contentType } =
					await orpcClient.projects.contexts.createUploadUrl({
						projectId,
						filename,
						mimeType,
						size,
						...(title ? { title } : {}),
						...(fileDocumentTag
							? { documentTag: fileDocumentTag }
							: {}),
					});
				if (!signedUploadUrl) {
					throw new Error(
						"Storage provider does not support direct uploads for project contexts",
					);
				}
				return { signedUploadUrl, contextId, contentType };
			},
			processFile: ({ contextId }) =>
				orpcClient.projects.contexts.processFile({
					projectId,
					contextId,
				}),
			processLink: (link) =>
				orpcClient.projects.contexts.processLink({
					projectId,
					...(organizationId ? { organizationId } : {}),
					...link,
				}),
			createText: ({ title, content }) =>
				orpcClient.projects.contexts.create({
					projectId,
					type: "TEXT",
					content,
					metadata: {
						title,
					},
				}),
			listQueryKey: orpc.projects.contexts.list.queryKey({
				input: { projectId },
			}),
		}),
		[projectId, organizationId, fileDocumentTag],
	);

	// A submit that leaves nothing to review closes the dialog and starts the
	// next one from a clean form.
	const closeAndReset = () => {
		onOpenChange(false);
		resetForm();
	};

	const fileForm = useFileSourceForm({
		projectId,
		adapter,
		onSourceAdded: handleSourceAdded,
		onComplete: closeAndReset,
	});
	const linkForm = useUrlSourceForm({
		adapter,
		open,
		organizationId,
		organizationSlug,
		// The server saves a search provider only for an organization admin or
		// owner; a member who can add context is told to ask one instead.
		canManageSearchProviders:
			!organizationId || userRole === "admin" || userRole === "owner",
		requireKnowledgeBaseCategory,
		allowLiveRefresh: true,
		onSourceAdded: handleSourceAdded,
		onComplete: closeAndReset,
	});
	const textForm = useTextSourceForm({
		adapter,
		onSourceAdded: handleSourceAdded,
		onComplete: closeAndReset,
	});

	// These two pickers use the same organization catalog and integration rows.
	// Keep one observer active across tab switches. A new visit rechecks access.
	const browsingPages =
		open &&
		!!organizationId &&
		(activeTab === "notion" || activeTab === "confluence");
	const {
		isError: catalogFailed,
		fetchStatus: catalogStatus,
		refetch: retryCatalog,
		data: pageConnectors,
		isLoading: configsLoading,
	} = useQuery({
		enabled: browsingPages,
		queryKey: ["project-page-connectors", organizationId],
		queryFn: async () => {
			if (!organizationId) {
				throw new Error("Organization required");
			}
			const configs = await orpcClient.mcp.configs.list({
				organizationId,
			});
			// Cache only the IDs needed to open the two resource browsers.
			return {
				notion: configs.find(
					(cfg: (typeof configs)[number]) =>
						cfg.enabled &&
						(cfg.mcpServer?.key?.toLowerCase().includes("notion") ||
							cfg.mcpServer?.name
								?.toLowerCase()
								.includes("notion")),
				)?.id as string | undefined,
				confluence: configs.find(
					(cfg: (typeof configs)[number]) =>
						cfg.enabled && isConfluenceMcpConfig(cfg),
				)?.id as string | undefined,
			};
		},
	});
	const notionConfigId = pageConnectors?.notion;
	const confluenceConfigId = pageConnectors?.confluence;
	const pageIdsKey = [
		"project-connected-page-ids",
		organizationId,
		projectId,
	] as const;
	const {
		data: pageIds,
		isError: pagesFailed,
		fetchStatus: pagesStatus,
		isLoading: pagesLoading,
		refetch: retryPages,
	} = useQuery({
		enabled: browsingPages,
		queryKey: pageIdsKey,
		queryFn: async () => {
			if (!organizationId) {
				throw new Error("Organization required");
			}
			const { contexts } = await orpcClient.projects.contexts.list({
				organizationId,
				projectId,
				type: "INTEGRATION",
			});
			const notion: string[] = [];
			const confluence: string[] = [];
			for (const row of contexts) {
				if (row.type !== "INTEGRATION") {
					continue;
				}
				const metadata = row.metadata as Record<string, unknown> | null;
				if (
					!metadata?.isPrdSource &&
					typeof metadata?.notionPageId === "string" &&
					metadata.notionPageId
				) {
					notion.push(metadata.notionPageId);
				}
				if (
					typeof metadata?.confluencePageId === "string" &&
					metadata.confluencePageId
				) {
					confluence.push(metadata.confluencePageId);
				}
			}
			return { notion, confluence };
		},
	});

	// Fetch Notion data connections
	const {
		isError: notionFailed,
		fetchStatus: notionStatus,
		refetch: retryNotion,
		data: notionConnections,
		isLoading: notionConnectionsLoading,
	} = useQuery({
		queryKey: ["data-connections-notion", organizationId],
		enabled:
			browsingPages &&
			activeTab === "notion" &&
			catalogStatus === "idle" &&
			!catalogFailed &&
			!notionConfigId,
		queryFn: async () => {
			const res = await orpcClient.dataConnections.list({
				organizationId: organizationId ?? undefined,
				provider: "NOTION",
			});
			return res?.connections || [];
		},
	});

	const connectedNotionConnection = useMemo(() => {
		return notionConnections?.find((c) => c.status === "CONNECTED") ?? null;
	}, [notionConnections]);

	// Fetch Confluence workflow integrations (tenant-wide status)
	const {
		isError: confluenceFailed,
		fetchStatus: confluenceStatus,
		refetch: retryConfluence,
		data: confluenceIntegrations,
		isLoading: confluenceIntegrationsLoading,
	} = useQuery({
		queryKey: ["workflow-integrations-status-confluence", organizationId],
		enabled:
			browsingPages &&
			activeTab === "confluence" &&
			catalogStatus === "idle" &&
			!catalogFailed &&
			!confluenceConfigId,
		queryFn: async () => {
			const res = await orpcClient.workflows.integrations.listStatus({
				organizationId: organizationId ?? undefined,
				provider: "CONFLUENCE",
			});
			return res?.integrations || [];
		},
	});

	const hasActiveConfluenceIntegration =
		(confluenceIntegrations?.length ?? 0) > 0;

	// A failed catalog read does not mean that the user needs to connect again.
	const fallbackStatus =
		activeTab === "notion"
			? !notionConfigId && notionStatus
			: !confluenceConfigId && confluenceStatus;
	const fallbackFailure =
		activeTab === "notion"
			? !notionConfigId && notionFailed
			: !confluenceConfigId && confluenceFailed;
	const paused = [catalogStatus, pagesStatus, fallbackStatus].includes(
		"paused",
	);
	const fetching = [catalogStatus, pagesStatus, fallbackStatus].includes(
		"fetching",
	);
	const pageFailure = paused ? (
		<output className="text-sm">{labels("offlineConnector")}</output>
	) : (
		(catalogFailed || pagesFailed || fallbackFailure) && (
			<div
				role="alert"
				className="flex flex-col items-center gap-2 text-sm"
			>
				{labels("connectorError")}
				<Button
					disabled={fetching}
					aria-busy={fetching}
					type="button"
					variant="outline"
					size="sm"
					onClick={() => {
						if (catalogFailed) {
							void retryCatalog();
						}
						if (pagesFailed) {
							void retryPages();
						}
						if (!catalogFailed && fallbackFailure) {
							void (activeTab === "notion"
								? retryNotion()
								: retryConfluence());
						}
					}}
				>
					{fetching ? (
						<LoaderIcon
							aria-hidden
							className="size-4 motion-safe:animate-spin"
						/>
					) : null}
					{labels("retryConnector")}
				</Button>
			</div>
		)
	);
	function resourcesAdded(integrationKind: "NOTION" | "CONFLUENCE") {
		trackEvent("project_context_added_during_wizard", {
			surface,
			contextType: "INTEGRATION",
			integrationKind,
		});
		void queryClient.invalidateQueries({
			queryKey: pageIdsKey,
			refetchType: "none",
		});
		void queryClient.invalidateQueries({
			queryKey: orpc.projects.contexts.list.queryKey({
				input: { projectId },
			}),
		});
		onOpenChange(false);
	}

	const resetForm = () => {
		fileForm.reset();
		setFileDocumentTag("");
		linkForm.reset();
		textForm.reset();
		setSource(initialSource);
		setConnector("teams");
	};

	const isLoading =
		fileForm.isLoading || linkForm.isLoading || textForm.isLoading;

	function tabList<T extends string>(
		items: readonly {
			id: T;
			label: string;
			icon:
				| (typeof connectorTabs)[number]["icon"]
				| (typeof sourceTabs)[number]["icon"];
		}[],
		selected: T,
		activate: (id: T) => void,
		name: string,
	) {
		return (
			<div
				role="tablist"
				aria-label={name}
				className={
					name === "Context source"
						? "context-source-tabs flex-wrap"
						: "mb-3 flex min-w-0 flex-wrap gap-1"
				}
			>
				{items.map(({ id, label, icon: Icon }, index) => {
					const active = id === selected;
					return (
						<button
							type="button"
							key={id}
							role="tab"
							id={`context-tab-${id}`}
							aria-selected={active}
							aria-controls={
								active ? `context-tabpanel-${id}` : undefined
							}
							disabled={isLoading}
							tabIndex={active ? 0 : -1}
							onClick={() => activate(id)}
							onKeyDown={(event) => {
								const positions: Record<string, number> = {
									Home: 0,
									End: items.length - 1,
									ArrowRight: (index + 1) % items.length,
									ArrowLeft:
										(index + items.length - 1) %
										items.length,
								};
								const next = positions[event.key];
								if (!Number.isInteger(next)) {
									return;
								}
								event.preventDefault();
								event.currentTarget.parentElement
									?.querySelectorAll<HTMLButtonElement>(
										'[role="tab"]',
									)
									[next]?.focus();
								activate(items[next].id);
							}}
							className={cn(
								"flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-2 text-left text-sm focus-visible:outline-ring disabled:opacity-50",
								name !== "Context source" && "max-sm:min-h-11",
								active
									? "bg-muted text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							<Icon
								className="size-4 shrink-0"
								aria-hidden="true"
							/>
							{label === "notes" || label === "connectors"
								? labels(label)
								: label}
						</button>
					);
				})}
			</div>
		);
	}
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				// Escape, the backdrop, and the built-in close button are their
				// own dismissal paths — Cancel being disabled does not cover
				// them. Letting one through mid-submit does not cancel the
				// in-flight upload/crawl/save; it leaves it running to
				// force-close and reset whatever the user reopens next
				// (mirrors CreateDocumentDialog.tsx).
				if (isLoading && !next) {
					return;
				}
				onOpenChange(next);
			}}
		>
			<DialogContent
				data-context-picker=""
				onCloseAutoFocus={onCloseAutoFocus}
				data-context-upload=""
				className="flex min-w-0 flex-col gap-0 overflow-hidden rounded-2xl border-border bg-popover p-0 shadow-xl"
			>
				<DialogHeader className="shrink-0 px-5 pt-5 pb-3 text-left">
					<DialogTitle className="flex items-center gap-2.5 text-base font-medium tracking-normal">
						<FileIcon
							aria-hidden
							className="size-5 text-muted-foreground"
						/>
						Add Context
					</DialogTitle>
					<DialogDescription className="sr-only">
						{labels("addDescription")}
					</DialogDescription>
				</DialogHeader>
				{tabList(sourceTabs, source, setSource, "Context source")}
				<div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3">
					{!isLoading && (meetingActions || onConnectRepository) && (
						<div className="mb-3 flex flex-wrap items-center gap-2">
							{meetingActions && (
								<div
									className="flex flex-wrap items-center gap-2"
									data-onboarding-target="context-add-meeting"
								>
									{meetingActions}
								</div>
							)}
							{onConnectRepository && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={onConnectRepository}
								>
									<GitBranchIcon
										className="size-4"
										aria-hidden
									/>
									{labels("repository")}
								</Button>
							)}
						</div>
					)}
					<div
						{...(source === "connectors"
							? {
									role: "tabpanel",
									id: "context-tabpanel-connectors",
									"aria-labelledby": "context-tab-connectors",
								}
							: {})}
					>
						{source === "connectors" &&
							tabList(
								tabs,
								currentConnector,
								setConnector,
								labels("connectors"),
							)}
						{/* File upload tab — multi-file */}
						{activeTab === "file" && (
							<FileSourceTabContent
								form={fileForm}
								isLoading={isLoading}
							>
								{/* Document type tag */}
								<div>
									<Label htmlFor="file-document-tag">
										Tag as Document (Optional)
									</Label>
									<select
										id="file-document-tag"
										value={fileDocumentTag}
										onChange={(e) =>
											setFileDocumentTag(e.target.value)
										}
										disabled={isLoading}
										className="mt-2 flex h-9 w-full rounded-md border border-input bg-background text-foreground px-3 py-1 text-sm transition-colors focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
									>
										{DOCUMENT_TAG_OPTIONS.map((opt) => (
											<option
												key={opt.value}
												value={opt.value}
												className="bg-background text-foreground"
											>
												{opt.value === ""
													? "None - Context only"
													: opt.label}
											</option>
										))}
									</select>
									<p className="mt-1 text-xs text-muted-foreground">
										Tag this file as a project document to
										use it directly instead of generating
										one
									</p>
								</div>
							</FileSourceTabContent>
						)}

						{/* Link tab — URL Context Sources */}
						{activeTab === "link" && (
							<UrlSourceTabContent
								form={linkForm}
								isLoading={isLoading}
							/>
						)}

						{/* Text tab */}
						{activeTab === "text" && (
							<TextSourceTabContent
								form={textForm}
								isLoading={isLoading}
							/>
						)}

						{/* Teams tab */}
						{activeTab === "teams" && (
							<div
								className="flex flex-col items-center justify-center py-4"
								role="tabpanel"
								id="context-tabpanel-teams"
								aria-labelledby="context-tab-teams"
							>
								<div className="mb-4 rounded-lg border border-border bg-card p-4 text-primary">
									<MicrosoftTeamsIcon className="size-8" />
								</div>
								<h3 className="mb-2 font-medium text-foreground">
									Microsoft Teams Integration
								</h3>
								<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
									Connect your Teams group chats to include
									conversation context in document generation.
								</p>
								<Tooltip>
									<TooltipTrigger asChild>
										<Button
											onClick={() =>
												setTeamsDialogOpen(true)
											}
											className="gap-2"
										>
											<MicrosoftTeamsIcon className="size-4" />
											Select Teams Chats
										</Button>
									</TooltipTrigger>
									<TooltipContent>
										{t("selectTeamsChats")}
									</TooltipContent>
								</Tooltip>
							</div>
						)}

						{/* Slack tab */}
						{activeTab === "slack" && (
							<div
								className="flex flex-col items-center justify-center py-4"
								role="tabpanel"
								id="context-tabpanel-slack"
								aria-labelledby="context-tab-slack"
							>
								<div className="mb-4 rounded-lg border border-border bg-card p-4 text-primary">
									<SlackIcon className="size-8" />
								</div>
								<h3 className="mb-2 font-medium text-foreground">
									Slack Integration
								</h3>
								<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
									Connect your Slack workspace channels to
									include conversation context in document
									generation.
								</p>
								<Tooltip>
									<TooltipTrigger asChild>
										<Button
											onClick={() =>
												setSlackDialogOpen(true)
											}
											className="gap-2"
										>
											<SlackIcon className="size-4" />
											Select Slack Channels
										</Button>
									</TooltipTrigger>
									<TooltipContent>
										{t("selectSlackChannels")}
									</TooltipContent>
								</Tooltip>
							</div>
						)}

						{/* Google Docs tab — opens the picker-session-backed dialog */}
						{activeTab === "google-docs" && (
							<div
								className="flex flex-col items-center justify-center py-4"
								role="tabpanel"
								id="context-tabpanel-google-docs"
								aria-labelledby="context-tab-google-docs"
							>
								<div className="mb-2 text-foreground">
									<GoogleDriveIcon className="size-8" />
								</div>
								<h3 className="mb-2 font-medium text-foreground">
									Google Docs Integration
								</h3>
								<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
									Pick Google Docs from your connected Google
									account and add them as project context.
								</p>
								<Button
									onClick={() =>
										setGoogleDocsDialogOpen(true)
									}
									className="gap-2"
								>
									<GoogleDriveIcon className="size-4" />
									Pick Google Docs
								</Button>
							</div>
						)}

						{/* OneDrive / SharePoint tab — opens the folder picker */}
						{activeTab === "cloud-drive" && cloudDriveFolders && (
							<div
								className="flex flex-col items-center justify-center py-4"
								role="tabpanel"
								id="context-tabpanel-cloud-drive"
								aria-labelledby="context-tab-cloud-drive"
							>
								<div className="mb-4 rounded-lg border border-border bg-card p-4 text-primary">
									<CloudIcon
										aria-hidden="true"
										className="size-8"
									/>
								</div>
								<h3 className="mb-2 font-medium text-foreground">
									OneDrive and SharePoint folders
								</h3>
								<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
									Connect folders from your OneDrive or
									SharePoint. Their files are imported as
									project context and kept in step with each
									folder.
								</p>
								<Button
									ref={cloudDriveTrigger}
									onClick={() =>
										setCloudDrivePickerOpen(true)
									}
									className="gap-2"
								>
									<CloudIcon
										aria-hidden="true"
										className="size-4"
									/>
									Choose folders
								</Button>
							</div>
						)}

						{/* Google Drive folders tab — the folder picker in Google mode */}
						{activeTab === "google-drive-folders" &&
							cloudDriveFolders && (
								<div
									className="flex flex-col items-center justify-center py-4"
									role="tabpanel"
									id="context-tabpanel-google-drive-folders"
									aria-labelledby="context-tab-google-drive-folders"
								>
									<div className="mb-2 text-foreground">
										<GoogleDriveIcon className="size-8" />
									</div>
									<h3 className="mb-2 font-medium text-foreground">
										Google Drive folders
									</h3>
									<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
										Connect folders from My Drive or a
										shared drive. Their files are imported
										as project context and kept in step with
										each folder. This is separate from
										picking single Google Docs.
									</p>
									<Button
										ref={googleDriveTrigger}
										onClick={() =>
											setGoogleDrivePickerOpen(true)
										}
										className="gap-2"
									>
										<FolderSyncIcon
											aria-hidden="true"
											className="size-4"
										/>
										Choose Google Drive folders
									</Button>
								</div>
							)}

						{/* Dropbox folders tab — the folder picker in Dropbox mode */}
						{activeTab === "dropbox-folders" &&
							cloudDriveFolders && (
								<div
									className="flex flex-col items-center justify-center py-4"
									role="tabpanel"
									id="context-tabpanel-dropbox-folders"
									aria-labelledby="context-tab-dropbox-folders"
								>
									<div className="mb-2 text-foreground">
										<DropboxBrandIcon className="size-8" />
									</div>
									<h3 className="mb-2 font-medium text-foreground">
										Dropbox folders
									</h3>
									<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
										Connect folders from your Dropbox or
										your team's space. Their files are
										imported as project context and kept in
										step with each folder. Dropbox Paper
										docs are skipped.
									</p>
									<Button
										ref={dropboxTrigger}
										onClick={() =>
											setDropboxPickerOpen(true)
										}
										className="gap-2"
									>
										<FolderSyncIcon
											aria-hidden="true"
											className="size-4"
										/>
										Choose Dropbox folders
									</Button>
								</div>
							)}

						{/* Notion tab */}
						{activeTab === "notion" && (
							<div
								className="flex flex-col items-center justify-center py-4"
								role="tabpanel"
								id="context-tabpanel-notion"
								aria-labelledby="context-tab-notion"
							>
								<div className="mb-2 text-foreground">
									<NotionIcon className="size-8" />
								</div>
								<h3 className="mb-2 font-medium text-foreground">
									Notion Integration
								</h3>
								<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
									Sync Notion pages to include as context for
									document generation.
								</p>
								{pageFailure ||
									(configsLoading ||
									pagesLoading ||
									notionConnectionsLoading ? (
										<div className="flex items-center gap-2 text-muted-foreground">
											<LoaderIcon className="size-4 motion-safe:animate-spin" />
											<span>Loading...</span>
										</div>
									) : notionConfigId ? (
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													onClick={() => {
														if (notionConfigId) {
															setSelectedNotionMcpConfigId(
																notionConfigId,
															);
															setNotionDialogOpen(
																true,
															);
														}
													}}
													className="gap-2"
												>
													<NotionIcon className="size-4" />
													Browse Notion Pages
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{t("browseNotionPages")}
											</TooltipContent>
										</Tooltip>
									) : connectedNotionConnection ? (
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													onClick={() => {
														setNotionIntegrationDialogOpen(
															true,
														);
													}}
													className="gap-2"
												>
													<NotionIcon className="size-4" />
													Browse Notion Pages
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{t("browseNotionPages")}
											</TooltipContent>
										</Tooltip>
									) : (
										<>
											<p className="mb-4 text-sm text-muted-foreground text-center max-w-sm">
												Connect Notion under
												Integrations to add pages
											</p>
											<div className="flex items-center gap-2">
												<Button asChild>
													<Link
														href={buildReturnUrl(
															`${basePath}/settings/integrations/providers/NOTION`,
														)}
													>
														<NotionIcon className="size-4 mr-2" />
														Connect Notion
													</Link>
												</Button>
												<Tooltip>
													<TooltipTrigger asChild>
														<Button
															variant="outline"
															asChild
														>
															<Link
																href={buildReturnUrl(
																	`${basePath}/connections?tab=mcp`,
																)}
															>
																<SettingsIcon className="size-4 mr-2" />
																Configure MCP
															</Link>
														</Button>
													</TooltipTrigger>
													<TooltipContent>
														{t("configureMcp")}
													</TooltipContent>
												</Tooltip>
											</div>
										</>
									))}
							</div>
						)}

						{/* Confluence tab */}
						{activeTab === "confluence" && (
							<div
								className="flex flex-col items-center justify-center py-4"
								role="tabpanel"
								id="context-tabpanel-confluence"
								aria-labelledby="context-tab-confluence"
							>
								<div className="mb-2 text-foreground">
									<ConfluenceIcon className="size-8" />
								</div>
								<h3 className="mb-2 font-medium text-foreground">
									Confluence Integration
								</h3>
								<p className="mb-6 max-w-sm text-center text-muted-foreground text-sm">
									Sync Confluence pages to include as context
									for document generation.
								</p>
								{pageFailure ||
									(configsLoading ||
									pagesLoading ||
									(!confluenceConfigId &&
										confluenceIntegrationsLoading) ? (
										<div className="flex items-center gap-2 text-muted-foreground">
											<LoaderIcon className="size-4 motion-safe:animate-spin" />
											<span>Loading...</span>
										</div>
									) : confluenceConfigId ? (
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													onClick={() => {
														if (
															confluenceConfigId
														) {
															setSelectedConfluenceMcpConfigId(
																confluenceConfigId,
															);
															setConfluenceDialogOpen(
																true,
															);
														}
													}}
													className="gap-2"
												>
													<ConfluenceIcon className="size-4" />
													Browse Confluence Pages
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{t("browseConfluencePages")}
											</TooltipContent>
										</Tooltip>
									) : hasActiveConfluenceIntegration ? (
										<Tooltip>
											<TooltipTrigger asChild>
												<Button
													onClick={() => {
														setConfluenceIntegrationDialogOpen(
															true,
														);
													}}
													className="gap-2"
												>
													<ConfluenceIcon className="size-4" />
													Browse Confluence Pages
												</Button>
											</TooltipTrigger>
											<TooltipContent>
												{t("browseConfluencePages")}
											</TooltipContent>
										</Tooltip>
									) : (
										<>
											<p className="mb-4 text-sm text-muted-foreground text-center max-w-sm">
												Connect Confluence under
												Integrations to add pages
											</p>
											<div className="flex items-center gap-2">
												<Button asChild>
													<Link
														href={buildReturnUrl(
															`${basePath}/settings/integrations/providers/CONFLUENCE`,
														)}
													>
														<ConfluenceIcon className="size-4 mr-2" />
														Connect Confluence
													</Link>
												</Button>
												<Tooltip>
													<TooltipTrigger asChild>
														<Button
															variant="outline"
															asChild
														>
															<Link
																href={buildReturnUrl(
																	`${basePath}/connections?tab=mcp`,
																)}
															>
																<SettingsIcon className="size-4 mr-2" />
																Configure MCP
															</Link>
														</Button>
													</TooltipTrigger>
													<TooltipContent>
														{t("configureMcp")}
													</TooltipContent>
												</Tooltip>
											</div>
										</>
									))}
							</div>
						)}
					</div>
				</div>
				{/* Footer - hidden for teams/slack/notion/confluence/google-docs tabs (they have their own buttons) */}
				{(activeTab === "file" ||
					activeTab === "link" ||
					activeTab === "text") && (
					<ContextSourceSubmitFooter
						tab={activeTab}
						file={fileForm}
						link={linkForm}
						text={textForm}
						isLoading={isLoading}
						onCancel={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>

			{/* Teams chat selector dialog */}
			<TeamsChatSelectorDialog
				projectId={projectId}
				open={teamsDialogOpen}
				onOpenChange={setTeamsDialogOpen}
				onSuccess={() => {
					// Spec `2026-05-23-unified-context-uploader-wizard`
					// §9.2: INTEGRATION rows carry a granular
					// `integrationKind` so post-launch validation can
					// separate Teams vs Slack vs Notion attachment rates
					// without parsing a contextType.
					trackEvent("project_context_added_during_wizard", {
						surface,
						contextType: "INTEGRATION",
						integrationKind: "TEAMS",
					});
					// Close the main dialog after successful chat selection
					onOpenChange(false);
				}}
			/>

			{/* Slack channel selector dialog */}
			<SlackChannelSelectorDialog
				projectId={projectId}
				open={slackDialogOpen}
				onOpenChange={setSlackDialogOpen}
				onSuccess={() => {
					trackEvent("project_context_added_during_wizard", {
						surface,
						contextType: "INTEGRATION",
						integrationKind: "SLACK",
					});
					// Close the main dialog after successful channel selection
					onOpenChange(false);
				}}
			/>

			{/* Google Docs picker — uses the Google Picker SDK under the hood,
			    so the heavy lifting (auth, MIME filter, multi-select) is
			    Google's; we just ingest the picks via `addGoogleDocs`. The
			    `onAdded` split (vs `onOpenChange`) means analytics + the
			    outer-dialog close only fire on a *successful* pick, not on
			    cancel. */}
			<GoogleDocsSelectorDialog
				open={googleDocsDialogOpen}
				onOpenChange={setGoogleDocsDialogOpen}
				projectId={projectId}
				organizationId={organizationId ?? null}
				onAdded={() => {
					trackEvent("project_context_added_during_wizard", {
						surface,
						contextType: "INTEGRATION",
						integrationKind: "GOOGLE_DRIVE",
					});
					onOpenChange(false);
				}}
			/>

			{/* OneDrive / SharePoint folder picker. Mounted only while open,
			    so the closed dialog reads nothing. */}
			{cloudDriveFolders && cloudDrivePickerOpen && (
				<ConnectDocumentFolderDialog
					projectId={projectId}
					organizationId={organizationId ?? null}
					open
					onOpenChange={setCloudDrivePickerOpen}
					returnFocusTo={cloudDriveTrigger}
					onConnected={() => onOpenChange(false)}
				/>
			)}

			{/* Google Drive folder picker, mounted only while open. */}
			{cloudDriveFolders && googleDrivePickerOpen && (
				<ConnectDocumentFolderDialog
					projectId={projectId}
					organizationId={organizationId ?? null}
					provider="googledrive"
					open
					onOpenChange={setGoogleDrivePickerOpen}
					returnFocusTo={googleDriveTrigger}
					onConnected={() => onOpenChange(false)}
				/>
			)}

			{/* Dropbox folder picker, mounted only while open. */}
			{cloudDriveFolders && dropboxPickerOpen && (
				<ConnectDocumentFolderDialog
					projectId={projectId}
					organizationId={organizationId ?? null}
					provider="dropbox"
					open
					onOpenChange={setDropboxPickerOpen}
					returnFocusTo={dropboxTrigger}
					onConnected={() => onOpenChange(false)}
				/>
			)}

			{/* Notion resource browser dialog */}
			<NotionResourceBrowser
				open={notionDialogOpen}
				onOpenChange={setNotionDialogOpen}
				mcpConfigId={selectedNotionMcpConfigId}
				projectId={projectId}
				organizationId={organizationId ?? null}
				syncedPageIds={pageIds?.notion ?? []}
				onResourcesAdded={() => resourcesAdded("NOTION")}
			/>
			{/* Notion integration page browser dialog */}
			<IntegrationPageBrowser
				open={notionIntegrationDialogOpen}
				onOpenChange={setNotionIntegrationDialogOpen}
				provider="notion"
				connectionId={connectedNotionConnection?.id ?? null}
				projectId={projectId}
				organizationId={organizationId ?? null}
				syncedPageIds={pageIds?.notion ?? []}
				reconnectUrl={buildReturnUrl(
					`${basePath}/settings/integrations/providers/NOTION`,
				)}
				onResourcesAdded={() => resourcesAdded("NOTION")}
			/>
			{/* Confluence resource browser dialog */}
			<ConfluenceResourceBrowser
				open={confluenceDialogOpen}
				onOpenChange={setConfluenceDialogOpen}
				mcpConfigId={selectedConfluenceMcpConfigId}
				projectId={projectId}
				organizationId={organizationId ?? null}
				syncedPageIds={pageIds?.confluence ?? []}
				onResourcesAdded={() => resourcesAdded("CONFLUENCE")}
			/>
			{/* Confluence integration page browser dialog */}
			<IntegrationPageBrowser
				open={confluenceIntegrationDialogOpen}
				onOpenChange={setConfluenceIntegrationDialogOpen}
				provider="confluence"
				projectId={projectId}
				organizationId={organizationId ?? null}
				syncedPageIds={pageIds?.confluence ?? []}
				reconnectUrl={buildReturnUrl(
					`${basePath}/settings/integrations/providers/CONFLUENCE`,
				)}
				onResourcesAdded={() => resourcesAdded("CONFLUENCE")}
			/>
		</Dialog>
	);
}
