"use client";

import { useAnalytics } from "@analytics";
import {
	CONTEXT_EMBEDDING_RETRY_WINDOW_MS,
	hasExtractionLifecycle,
} from "@repo/api/modules/projects/lib/extraction-lifecycle";
import {
	pmDetectedTypeDisplayName,
	UPLOADED_TRANSCRIPT_PROVIDER,
} from "@repo/utils";
// The classification the download procedure signs by, so the menu never offers
// "extracted text" for a row the server returns as the original file.
import { classifyContext } from "@repo/utils/context-download-class";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { CapabilityGateBanner } from "@saas/projects/components/capability-gates/CapabilityGateBanner";
import {
	useCapabilityGate,
	useCapabilityGates,
} from "@saas/projects/components/capability-gates/useCapabilityGates";
import { useProjectContextCountSync } from "@saas/projects/hooks/use-project-context-count-sync";
import {
	consumeLocationSearchParam,
	consumePendingReadinessAction,
	PROJECT_READINESS_ACTION_EVENT,
	type ProjectReadinessActionEventDetail,
} from "@saas/projects/lib/readiness-actions";
import {
	transcriptFolderSource,
	transcriptProvenanceLabel,
} from "@saas/projects/lib/transcript-provenance";
import { ConfluenceIcon } from "@saas/workflows/lib/plugins/confluence/icon";
import { MicrosoftTeamsIcon } from "@saas/workflows/lib/plugins/microsoft-teams/icon";
import { TruncatedText } from "@shared/components/TruncatedText";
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
} from "@ui/components/alert-dialog";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { DestructiveTooltip } from "@ui/components/destructive-tooltip";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { Skeleton } from "@ui/components/skeleton";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import type { LucideIcon } from "lucide-react";
import {
	CheckCircleIcon,
	ChevronDownIcon,
	CodeIcon,
	CopyIcon,
	DownloadIcon,
	ExternalLinkIcon,
	EyeIcon,
	EyeOffIcon,
	FileIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	FolderIcon,
	FolderSyncIcon,
	ImageIcon,
	InfoIcon,
	LinkIcon,
	ListTreeIcon,
	LoaderIcon,
	LockIcon,
	MessageSquareIcon,
	MicIcon,
	MoreVerticalIcon,
	PlusIcon,
	RotateCwIcon,
	SparklesIcon,
	TextIcon,
	TrashIcon,
	TriangleAlertIcon,
	XCircleIcon,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import {
	type ContextDeleteOutcome,
	type ContextSyncIndexingClock,
	type ContextSyncState,
	contextSyncIndexingClock,
	contextSyncLatestRunChanged,
	contextSyncLatestRunFingerprint,
	contextSyncPollInterval,
	contextSyncRunEnded,
	offersSyncNow,
	showsLivingMemorySection,
	tallyContextDeleteOutcomes,
} from "../lib/context-repository-sync";
import {
	renderMarkdownToDocx,
	renderMarkdownToPdf,
	triggerBlobDownload,
	triggerUrlDownload,
} from "../lib/markdown-to-document";
import { ContextQualityDialog } from "./ContextQualityDialog";
import { ContextSelectionPanel } from "./ContextSelectionPanel";
import {
	ContextSourceDetailsDialog,
	ContextSourceMetaLine,
	EditSourceDetailsMenuItem,
} from "./ContextSourceDetailsDialog";
import { ContextSummaryPanel } from "./ContextSummaryPanel";
import { ContextUploaderDialog } from "./ContextUploaderDialog";
import { DownloadAllContextsButton } from "./DownloadAllContextsButton";
import { documentFolderProvenance } from "./document-folders/use-document-folders";
import { getOrpcCode } from "./field-mapping/orpc-error";
import {
	LinkContextManagePanel,
	type LinkContextRefreshMode,
	type LinkContextScope,
} from "./LinkContextManagePanel";
import { LivingMemorySection } from "./LivingMemorySection";
import { ProjectSectionHero } from "./ProjectSectionHero";
import { ProjectWorkspaceDocuments } from "./ProjectWorkspaceDocuments";
import { RemoveLivingMemoryFolder } from "./RemoveLivingMemoryFolder";
import {
	placeLeftOutPaths,
	useLivingMemoryExclusion,
} from "./repository-sync/useLivingMemoryExclusion";
import { getPmToolBrandIcon } from "./stories/pm-sync/pm-tool-brand-icon";

/** Context types that can be read as a customer scope document (plan §Slice 1). */
const SCOPE_INTAKE_TYPES = new Set(["FILE", "DOCUMENT", "TEXT"]);

/**
 * How long a row download waits for its signed URL and, for PDF/Word, the
 * stored text, before giving up. The preparing toast and the row's disabled
 * Download stay until the attempt settles, so a request that never answers
 * has to end in the failure toast rather than a loader that spins forever.
 * One deadline over both requests, like the Download all button's.
 */
const DOWNLOAD_TIMEOUT_MS = 60_000;

/**
 * Maximum window during which we'll keep polling a still-in-flight context
 * row. After this, a stuck PENDING/EXTRACTING row is considered abandoned
 * (worker crash, lost Temporal workflow, etc.) and we stop polling so the
 * page doesn't keep transferring ~765 KB every 2s indefinitely. The user
 * can manually re-sync to recover. Exported for tests.
 */
export const MAX_POLL_DURATION_MS = 5 * 60 * 1000;

/**
 * True when a row created at `createdAtMs` is past the polling cap.
 * Exported so the unit test can assert the boundary without rendering the
 * whole component. Defensive against bogus future timestamps (clock skew):
 * those just keep polling normally — the cap only kicks in once enough
 * real elapsed time has accumulated.
 */
export function shouldStopPolling(createdAtMs: number, nowMs: number): boolean {
	const elapsed = nowMs - createdAtMs;
	return elapsed >= MAX_POLL_DURATION_MS;
}

/**
 * The clock the Context tab's polling cap is measured from: the row's latest
 * write, falling back to its creation. Not creation alone — a source retried
 * long after it was added (Fizzy #2886) is in flight again, and measured from
 * `createdAt` it would never re-enter polling and would read "Processing"
 * until the page was reloaded. Exported for tests.
 */
export function pollClockMs(
	row: { createdAt?: Date | string | null; updatedAt?: Date | string | null },
	nowMs: number,
): number {
	const clock = row.updatedAt ?? row.createdAt;
	return clock ? new Date(clock).getTime() : nowMs;
}

type RowContext = {
	id: string;
	type: string;
	extractionStatus?: string | null;
	s3Path?: string | null;
	/** The list carries a bounded preview and the length, never the body. */
	contentPreview?: string | null;
	contentLength?: number;
	fileSize?: number | null;
	sourceTitle?: string | null;
	originalFilename?: string | null;
	metadata?: unknown;
	sourceType?: string | null;
	aiInstructions?: string | null;
	metadataUpdatedAt?: Date | string | null;
	metadataUpdatedByUserId?: string | null;
};

function isUploadedTranscript(context: { metadata?: unknown }): boolean {
	return (
		(context.metadata as { provider?: string } | null)?.provider ===
		UPLOADED_TRANSCRIPT_PROVIDER
	);
}

/** Imported from a connected OneDrive folder (#3507). */
function isOneDriveTranscript(context: { metadata?: unknown }): boolean {
	return transcriptFolderSource(context) === "OneDrive";
}

/** Imported from a connected SharePoint folder (#3507). */
function isSharePointTranscript(context: { metadata?: unknown }): boolean {
	return transcriptFolderSource(context) === "SharePoint";
}

function isContextDownloadable(ctx: RowContext): boolean {
	const cls = classifyContext(ctx);
	if (cls === "A") {
		return Boolean(ctx.s3Path);
	}
	// Class B/C download synthesizes a .md/.txt from `content`, so treat the
	// row as downloadable whenever content is present OR the extraction status
	// is COMPLETED. Legacy rows (pre-extractionStatus column) have a valid
	// `content` but `extractionStatus === null` — they would wrongly be
	// treated as pending otherwise.
	if ((ctx.contentLength ?? 0) > 0) {
		return true;
	}
	return ctx.extractionStatus === "COMPLETED";
}

function getContextDisplayTitle(ctx: RowContext): string {
	const meta = (ctx.metadata ?? {}) as {
		title?: string;
		sourceTitle?: string;
		chatTopic?: string;
	};
	return (
		meta.chatTopic ||
		meta.title ||
		meta.sourceTitle ||
		ctx.sourceTitle ||
		ctx.originalFilename ||
		ctx.type
	);
}

/**
 * Living Memory (Fizzy #2620): the synced knowledge files of a project,
 * grouped by the folder part of their `sourcePath`. Flat, not a tree — one
 * group per distinct folder, so `docs` and `docs/guides` are siblings.
 * Folders are ordered by path with the project root ("") first, files by
 * name. The comparison is a fixed-locale natural sort (`v2` before `v10`),
 * so the order does not depend on where the page renders.
 */
type LivingMemoryFile<T> = { context: T; path: string; name: string };
type LivingMemoryFolder<T> = { path: string; files: LivingMemoryFile<T>[] };

const PATH_COLLATOR = new Intl.Collator("en", { numeric: true });

function comparePathText(a: string, b: string): number {
	if (a === b) {
		return 0;
	}
	return PATH_COLLATOR.compare(a, b) || (a < b ? -1 : 1);
}

function groupSyncedContextsByFolder<T extends { sourcePath?: string | null }>(
	contexts: readonly T[],
): LivingMemoryFolder<T>[] {
	const byFolder = new Map<string, LivingMemoryFile<T>[]>();
	for (const context of contexts) {
		const path = context.sourcePath;
		if (!path) {
			continue;
		}
		const slash = path.lastIndexOf("/");
		const folder = slash === -1 ? "" : path.slice(0, slash);
		const file = { context, path, name: path.slice(slash + 1) };
		const files = byFolder.get(folder);
		if (files) {
			files.push(file);
		} else {
			byFolder.set(folder, [file]);
		}
	}
	return Array.from(byFolder, ([path, files]) => ({
		path,
		files: files.sort((a, b) => comparePathText(a.name, b.name)),
	})).sort((a, b) => {
		if (a.path === "" || b.path === "") {
			return a.path === "" ? -1 : 1;
		}
		return comparePathText(a.path, b.path);
	});
}

/**
 * How many synced files a "Remove folder" on `path` deletes: the folder's
 * own and every subfolder's, since the server removes the whole prefix.
 */
function syncedFileCountUnder<T>(
	folders: readonly LivingMemoryFolder<T>[],
	path: string,
): number {
	return folders.reduce(
		(total, folder) =>
			folder.path === path || folder.path.startsWith(`${path}/`)
				? total + folder.files.length
				: total,
		0,
	);
}

/**
 * Test hook for a Living Memory folder section: the path lowercased with
 * every run of other characters turned into "-", and "root" for the project
 * root. Lossy by design (a readable id, not a key); the section also carries
 * the exact path in `data-folder-path`, and React keys use the path itself.
 */
function livingMemoryFolderSlug(path: string): string {
	if (path === "") {
		return "root";
	}
	return (
		path
			.toLowerCase()
			.replace(/[^\p{L}\p{N}]+/gu, "-")
			.replace(/^-+|-+$/g, "") || "folder"
	);
}

/**
 * "Duplicate of <title>" marker for a row whose content matches another row's
 * (Fizzy #2619). Inline icon + colored text, the same rhythm as the status
 * labels beside it. The trigger is a real button so the tooltip explaining
 * which item is kept is reachable from the keyboard, not only on hover.
 */
function DuplicateOfBadge({
	contextId,
	label,
	tooltip,
}: {
	contextId: string;
	label: string;
	tooltip: string;
}) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<button
					type="button"
					className="flex min-w-0 max-w-[240px] items-center gap-1 rounded-sm text-highlight focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring"
					data-testid={`context-duplicate-badge-${contextId}`}
				>
					<CopyIcon className="size-3 shrink-0" aria-hidden="true" />
					<span className="truncate">{label}</span>
				</button>
			</TooltipTrigger>
			<TooltipContent surface="popover">{tooltip}</TooltipContent>
		</Tooltip>
	);
}

// Notion icon component — decorative; visible "Notion" label always rendered
// alongside (avoids "NotionNotion" duplicate accessible-name).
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

// Slack icon component — decorative; visible "Slack" label always rendered
// alongside (avoids "SlackSlack" duplicate accessible-name).
function SlackIcon({ className }: { className?: string }) {
	return (
		<svg
			aria-hidden="true"
			focusable="false"
			className={className}
			viewBox="0 0 24 24"
			fill="currentColor"
			xmlns="http://www.w3.org/2000/svg"
		>
			<path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z" />
		</svg>
	);
}

type IntegrationProviderConfigEntry = {
	icon: React.ComponentType<{ className?: string }>;
	gradient: string;
	lightBg: string;
	badgeLabel: string;
	defaultTitle: string;
};

/**
 * Builds a PM-backlog provider entry (unified-project-setup spec §4.5 / D8,
 * Task 2.3). Reuses the shared brand icon for the detected PM type and uses
 * DESIGN TOKENS for the card visuals — `from-primary to-primary` /
 * `from-primary/10 to-primary/10` — so no NEW hardcoded hex is introduced in
 * this component (the pre-existing Slack/Teams brand-hex entries are out of
 * scope, §4.5). Status is never color-only: the recognizable brand icon is
 * always paired with a visible provider label (`badgeLabel`) per
 * `frontend/accessibility.md`.
 */
function pmBacklogProviderEntry(
	detectedType: string,
): IntegrationProviderConfigEntry {
	const Icon = getPmToolBrandIcon(detectedType) ?? MessageSquareIcon;
	const label = pmDetectedTypeDisplayName(detectedType) ?? "Backlog";
	return {
		icon: Icon,
		gradient: "from-primary to-primary",
		lightBg: "from-primary/10 to-primary/10",
		badgeLabel: label,
		defaultTitle: `${label} Backlog`,
	};
}

/** Provider-specific overrides for INTEGRATION context cards */
const integrationProviderConfig: Record<
	string,
	IntegrationProviderConfigEntry
> = {
	SLACK: {
		icon: SlackIcon,
		gradient: "from-[#4A154B] to-[#611f69]",
		lightBg: "from-[#4A154B]/10 to-[#611f69]/10",
		badgeLabel: "Slack",
		defaultTitle: "Slack Channel",
	},
	MICROSOFT_TEAMS: {
		icon: MicrosoftTeamsIcon,
		gradient: "from-[#464EB8] to-[#6264A7]",
		lightBg: "from-[#464EB8]/10 to-[#6264A7]/10",
		badgeLabel: "Teams",
		defaultTitle: "Teams Chat",
	},
	// Key is lowercase "confluence" — it must equal the stored
	// `metadata.provider` exactly (the lookup does no uppercasing). Wrong casing
	// silently falls back to a generic "Integration" card. Uses DESIGN TOKENS
	// (no brand hex) per the editorial-restraint guidance, like the PM-backlog
	// entries above.
	confluence: {
		icon: ConfluenceIcon,
		gradient: "from-primary to-primary",
		lightBg: "from-primary/10 to-primary/10",
		badgeLabel: "Confluence",
		defaultTitle: "Confluence Page",
	},
	// PM-backlog providers (D8 / Task 2.3). Keys are the UPPERCASE provider
	// tokens emitted by `backlogProviderToken()` for a connected backlog. All
	// use design tokens (no new hex) and the recognizable shared brand icon.
	AZURE_DEVOPS: pmBacklogProviderEntry("azure-devops"),
	JIRA: pmBacklogProviderEntry("jira"),
	GITLAB: pmBacklogProviderEntry("gitlab"),
	GITHUB: pmBacklogProviderEntry("github"),
	FIZZY: pmBacklogProviderEntry("fizzy"),
	LINEAR: pmBacklogProviderEntry("linear"),
	TRELLO: pmBacklogProviderEntry("trello"),
	ASANA: pmBacklogProviderEntry("asana"),
	MONDAY: pmBacklogProviderEntry("monday"),
	CLICKUP: pmBacklogProviderEntry("clickup"),
};

type Props = {
	projectId: string;
	/**
	 * Opens the project's repository connection (Fizzy #3430): the same
	 * connections as Settings → Repositories. Absent when the viewer cannot
	 * connect repositories.
	 */
	onConnectRepository?: () => void;
	/**
	 * The "Add meeting" actions the Meeting Digest has (Fizzy #3507), beside
	 * Add Context. Absent when the viewer cannot change meeting sources.
	 */
	meetingActions?: React.ReactNode;
	/** Linked meetings still waiting for their first transcript (Fizzy #3507). */
	meetingPlaceholders?: React.ReactNode;
	/**
	 * The connected OneDrive and SharePoint document folders (Fizzy #2808),
	 * shown above the list. Absent where the feature is off.
	 */
	documentFolders?: React.ReactNode;
	/**
	 * Ids of the document folders still connected, as that section reports
	 * them. A file from one of them gets the delete note; a file whose folder
	 * was disconnected is ordinary context and does not.
	 */
	connectedDocumentFolderIds?: readonly string[];
};

const contextTypeConfig: Record<
	string,
	{
		// Custom brand SVGs (e.g. the local Slack icon) are not lucide glyphs, so
		// the icon slot accepts any className-taking component — mirrors
		// `IntegrationProviderConfigEntry`.
		icon: React.ComponentType<{ className?: string }>;
		gradient: string;
		lightBg: string;
		label: string;
	}
> = {
	FILE: {
		icon: FileTextIcon,
		gradient: "from-blue-500 to-indigo-500",
		lightBg: "from-blue-500/10 to-indigo-500/10",
		label: "File",
	},
	LINK: {
		icon: LinkIcon,
		gradient: "from-purple-500 to-pink-500",
		lightBg: "from-purple-500/10 to-pink-500/10",
		label: "Link",
	},
	TEXT: {
		icon: TextIcon,
		gradient: "from-amber-500 to-orange-500",
		lightBg: "from-amber-500/10 to-orange-500/10",
		label: "Text",
	},
	IMAGE: {
		icon: ImageIcon,
		gradient: "from-emerald-500 to-green-500",
		lightBg: "from-emerald-500/10 to-green-500/10",
		label: "Image",
	},
	SPREADSHEET: {
		icon: FileSpreadsheetIcon,
		gradient: "from-teal-500 to-cyan-500",
		lightBg: "from-teal-500/10 to-cyan-500/10",
		label: "Spreadsheet",
	},
	DOCUMENT: {
		icon: FileIcon,
		gradient: "from-rose-500 to-red-500",
		lightBg: "from-rose-500/10 to-red-500/10",
		label: "Document",
	},
	INTEGRATION: {
		icon: MessageSquareIcon,
		gradient: "from-violet-500 to-purple-600",
		lightBg: "from-violet-500/10 to-purple-600/10",
		label: "Integration",
	},
	MEETING_TRANSCRIPT: {
		icon: MicIcon,
		gradient: "from-[#464EB8] to-[#6264A7]",
		lightBg: "from-[#464EB8]/10 to-[#6264A7]/10",
		label: "Transcript",
	},
	// Slack huddle AI-notes canvases ingested as passive AI-Updates context.
	// Design tokens only (no new hardcoded brand hex) per spec §8.2 — mirrors
	// `pmBacklogProviderEntry`'s token-based card visuals.
	SLACK_HUDDLE_NOTES: {
		icon: SlackIcon,
		gradient: "from-primary to-primary",
		lightBg: "from-primary/10 to-primary/10",
		label: "Huddle Notes",
	},
};

const extractionStatusConfig: Record<
	string,
	{ icon: LucideIcon; color: string; label: string }
> = {
	PENDING: {
		icon: LoaderIcon,
		color: "text-muted-foreground",
		label: "Pending",
	},
	EXTRACTING: {
		icon: LoaderIcon,
		color: "text-primary",
		label: "Extracting...",
	},
	COMPLETED: {
		icon: CheckCircleIcon,
		color: "text-success",
		label: "Ready",
	},
	FAILED: {
		icon: XCircleIcon,
		color: "text-destructive",
		label: "Failed",
	},
};

/**
 * "Failed" over a row whose content is sitting right there is a lie the user
 * cannot check.
 *
 * `extractionStatus` is written by two different steps. Extraction fills
 * `content`; embedding then indexes it for search, and when only THAT fails
 * (`context-embedding.ts`) it stamps the same `FAILED` on the row. A staging
 * sweep on 18 Aug 2026 found all 49 meeting transcripts in one project flagged
 * red — every one of them stored in full and perfectly readable — because a
 * single embedding deployment was misconfigured. The badge said the content was
 * broken; the truth was that search could not reach it.
 *
 * So: a FAILED row that still has content gets the narrower, accurate label. No
 * schema change and no new state — the presence of content is already the
 * evidence that extraction finished.
 */
const NOT_SEARCHABLE_STATUS = {
	icon: InfoIcon,
	color: "text-highlight",
	label: "Not searchable",
};

/**
 * Stored, readable, but search cannot reach it.
 *
 * Every reader of a context row has to agree on this, or the page contradicts
 * itself: the badge said "Not searchable" while the readiness counter above it
 * tallied the same row under Ready, and the LINK card said "Indexed". One
 * predicate, three callers.
 */
function isStoredButNotSearchable(context: {
	extractionStatus?: string | null;
	extractionError?: string | null;
	contentPreview?: string | null;
}) {
	const status = context.extractionStatus || "PENDING";

	// Two shapes mean the same thing, and both have to render.
	//
	// SINCE THE FIX: an indexing failure records its reason and leaves a
	// completed extraction COMPLETED (`recordContextIndexingFailure`). A
	// COMPLETED row carrying an error is therefore stored and readable, but
	// unreachable by search. The success path clears the error, so this never
	// lingers on a row a retry later indexed.
	//
	// BEFORE IT: the same failure stamped FAILED over the completed extraction.
	// Those rows are never backfilled — 49 of them sat in a single staging
	// project — so the old narrowing stays: FAILED with content is the same
	// state, recorded by an older writer.
	if (status === "COMPLETED" && (context.extractionError ?? "").length > 0) {
		return true;
	}
	return (
		status === "FAILED" && (context.contentPreview ?? "").trim().length > 0
	);
}

function resolveExtractionStatus(context: {
	extractionStatus?: string | null;
	extractionError?: string | null;
	contentPreview?: string | null;
}) {
	const status = context.extractionStatus || "PENDING";

	// Two shapes mean the same thing, and both have to render.
	//
	// See `isStoredButNotSearchable` for why both shapes count.
	if (isStoredButNotSearchable(context)) {
		return NOT_SEARCHABLE_STATUS;
	}
	return extractionStatusConfig[status] || extractionStatusConfig.PENDING;
}

/**
 * Inline status row for a LINK card — mirrors the pattern used by the
 * non-LINK context cards (Backlog Items / Meeting Transcripts) where status
 * is plain colored text + a small lucide icon, NOT a chip-style badge.
 *
 *  - COMPLETED → ✓ Indexed  ✓ Embedded  Last synced X ago  (emerald)
 *  - PENDING / EXTRACTING → ↻ Crawling…  Started X ago      (highlight/amber)
 *  - FAILED  → ✗ Failed  Last attempted X ago               (destructive)
 *
 * PM feedback (post-staging): the chip pill stood out as the only badge on
 * the contexts list. This matches the inline-text rhythm used everywhere
 * else on the same page.
 */
// Exported so `ContextPendingItemsList` can type-check the LINK rows it
// hands to the reused `UrlContextCard` without re-deriving the shape.
export type UrlContextRowFields = {
	id: string;
	type: string;
	sourceUrl: string | null;
	sourceTitle: string | null;
	extractionStatus: string | null;
	extractionError: string | null;
	urlScope: LinkContextScope | null;
	urlMaxPages: number | null;
	urlRefreshMode: LinkContextRefreshMode | null;
	urlLastSyncedAt: Date | string | null;
	createdAt: Date | string;
	embeddedAt?: Date | string | null;
	metadata: unknown;
	sourceType?: string | null;
	aiInstructions?: string | null;
	metadataUpdatedAt?: Date | string | null;
	metadataUpdatedByUserId?: string | null;
};

/**
 * Inline status row for the LINK card. Mirrors the rhythm used by the
 * sibling Backlog Items / Meeting Transcripts rows on the same page:
 * plain colored text with a small lucide icon, no chip backgrounds.
 *
 * Visual states:
 *  - COMPLETED → ✓ Indexed  (✓ Embedded?)  Last synced X ago    (emerald)
 *  - PENDING / EXTRACTING → ↻ Crawling…  Started X ago          (amber/highlight)
 *  - FAILED  → ✗ Failed  Last attempted X ago                   (destructive)
 */
function LinkStatusRow({
	extractionStatus,
	extractionError,
	embeddedAt,
	lastSyncedAt,
	createdAt,
}: {
	extractionStatus: string | null;
	extractionError?: string | null;
	embeddedAt: Date | string | null | undefined;
	lastSyncedAt: Date | null;
	createdAt: Date | null;
}) {
	const referenceTime = lastSyncedAt ?? createdAt;
	const referenceLabel =
		extractionStatus === "FAILED"
			? "Last attempted"
			: lastSyncedAt
				? "Last synced"
				: "Added";

	let primary: React.ReactNode;
	// `url-source-crawl` stamps the parent row COMPLETED and only THEN embeds
	// it, so an indexing failure lands on an already-completed row. Reading
	// status alone showed a green "Indexed" over a source RAG cannot retrieve a
	// single chunk from, with the reason surfaced nowhere.
	if (isStoredButNotSearchable({ extractionStatus, extractionError })) {
		primary = (
			<span
				className="flex items-center gap-1 text-highlight"
				data-testid="link-status-not-searchable"
			>
				<InfoIcon className="size-3.5" aria-hidden="true" />
				Not searchable
			</span>
		);
	} else if (extractionStatus === "COMPLETED") {
		primary = (
			<span
				className="flex items-center gap-1 text-success"
				data-testid="link-status-indexed"
			>
				<CheckCircleIcon className="size-3.5" aria-hidden="true" />
				Indexed
			</span>
		);
	} else if (extractionStatus === "FAILED") {
		primary = (
			<span
				className="flex items-center gap-1 text-destructive"
				data-testid="link-status-failed"
			>
				<XCircleIcon className="size-3.5" aria-hidden="true" />
				Failed
			</span>
		);
	} else {
		primary = (
			<span
				className="flex items-center gap-1 text-highlight"
				data-testid="link-status-crawling"
			>
				<LoaderIcon
					className="size-3.5 motion-safe:animate-spin"
					aria-hidden="true"
				/>
				Processing…
			</span>
		);
	}

	return (
		<div
			className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs"
			data-testid="link-status-row"
		>
			{primary}
			{extractionStatus === "COMPLETED" && embeddedAt && (
				<span
					className="flex items-center gap-1 text-success"
					data-testid="link-status-embedded"
				>
					<CheckCircleIcon className="size-3.5" aria-hidden="true" />
					Embedded
				</span>
			)}
			{referenceTime && (
				<span>
					{referenceLabel}{" "}
					{formatDistanceToNow(referenceTime, { addSuffix: true })}
				</span>
			)}
		</div>
	);
}

/**
 * The outline on a source that stopped processing (Fizzy #2886) — the row the
 * stall banner names. Inset, so a row inside a scrolling group is not clipped
 * by the group's own overflow; a token, never a hex.
 */
const STALLED_ROW_OUTLINE = "ring-2 ring-inset ring-destructive";

/** A group header holding a stuck source: its border says so while collapsed. */
const STALLED_GROUP_BORDER = "border-destructive";

// Exported so `ContextPendingItemsList` (wizard pending-items list) can
// reuse the LINK-card rendering verbatim. Spec §7.5 + planning note
// `group-8-card-extraction.md` (LINK rows are 1:1 with the post-creation
// surface — the only row type the wizard surface and the post-creation
// surface need to share via component reuse rather than markup copy).
export function UrlContextCard({
	context,
	projectId,
	onDelete,
	deletePending,
	deleteCopy,
	onDownload,
	duplicateBadge,
	stalledMarker,
}: {
	context: UrlContextRowFields;
	projectId: string;
	onDelete: (id: string) => void;
	deletePending: boolean;
	deleteCopy: { label: string; warning: string };
	onDownload?: (id: string) => void;
	/** "Duplicate of …" marker (Fizzy #2619); the Context tab passes it. */
	duplicateBadge?: React.ReactNode;
	/**
	 * Present only while this source is stuck (Fizzy #2886): the Context tab's
	 * "stopped processing" note and Retry. Its presence also outlines the card.
	 */
	stalledMarker?: React.ReactNode;
}) {
	const metadata =
		(context.metadata as { sourceTitle?: string } | null) ?? {};
	const title =
		metadata.sourceTitle ||
		context.sourceTitle ||
		context.sourceUrl ||
		"URL source";
	const sourceUrl = context.sourceUrl;
	const lastSynced = context.urlLastSyncedAt
		? typeof context.urlLastSyncedAt === "string"
			? new Date(context.urlLastSyncedAt)
			: context.urlLastSyncedAt
		: null;
	const createdAt = context.createdAt
		? typeof context.createdAt === "string"
			? new Date(context.createdAt)
			: context.createdAt
		: null;

	return (
		<div
			className={cn(
				"group relative overflow-hidden rounded-lg border border-border bg-card motion-safe:transition-colors hover:border-primary/30",
				stalledMarker && STALLED_ROW_OUTLINE,
			)}
			data-context-type="LINK"
			data-context-id={context.id}
			data-testid={`link-card-${context.id}`}
			tabIndex={-1}
		>
			<div className="flex items-start gap-3 p-4">
				<div
					className="shrink-0 rounded-md border border-border bg-muted p-2 text-primary"
					aria-hidden="true"
				>
					<LinkIcon className="size-5" />
				</div>

				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<TruncatedText
							as="h3"
							text={title}
							className="font-semibold text-sm"
						/>
						<Badge
							variant="outline"
							className="shrink-0 border-foreground/20 text-xs"
						>
							Link
						</Badge>
					</div>

					<ContextSourceMetaLine
						sourceType={context.sourceType}
						aiInstructions={context.aiInstructions}
					/>

					<LinkStatusRow
						extractionStatus={context.extractionStatus}
						extractionError={context.extractionError}
						embeddedAt={context.embeddedAt}
						lastSyncedAt={lastSynced}
						createdAt={createdAt}
					/>

					{stalledMarker}

					{duplicateBadge && (
						<div className="mt-1 flex text-xs">
							{duplicateBadge}
						</div>
					)}

					{sourceUrl && (
						<a
							href={sourceUrl}
							target="_blank"
							rel="noopener noreferrer"
							className="mt-1 flex items-center gap-1 text-primary text-xs hover:underline"
							onClick={(e) => e.stopPropagation()}
							data-testid="link-card-source-url"
						>
							<ExternalLinkIcon
								className="size-3"
								aria-hidden="true"
							/>
							<TruncatedText
								as="span"
								text={sourceUrl}
								className="max-w-[260px]"
							/>
						</a>
					)}
				</div>

				{/* Right-side action cluster — Eye (full view) + More
				    (Sync / Download / Delete). Matches the sibling cards'
				    affordance pattern. Download mirrors what Backlog /
				    Meeting-Transcripts rows offer. */}
				<LinkContextManagePanel
					contextId={context.id}
					projectId={projectId}
					sourceType={context.sourceType}
					aiInstructions={context.aiInstructions}
					metadataUpdatedAt={context.metadataUpdatedAt}
					metadataUpdatedByUserId={context.metadataUpdatedByUserId}
					sourceName={title}
					onDelete={() => onDelete(context.id)}
					deletePending={deletePending}
					deleteCopy={deleteCopy}
					onDownload={
						onDownload ? () => onDownload(context.id) : undefined
					}
					isCrawling={
						context.extractionStatus === "PENDING" ||
						context.extractionStatus === "EXTRACTING"
					}
				/>
			</div>
		</div>
	);
}

export function ProjectContextsList({
	projectId,
	onConnectRepository,
	meetingActions,
	meetingPlaceholders,
	documentFolders,
	connectedDocumentFolderIds,
}: Props) {
	const { organizationId, organizationSlug } = useOrganizationContext();
	const [uploaderOpen, setUploaderOpen] = useState(false);
	// Context Source Type Labeling (#1888): the row menus flip this target;
	// the ONE dialog rendering it lives outside every Radix menu tree.
	const [detailsTarget, setDetailsTarget] = useState<{
		contextId: string;
		sourceName: string;
		initialSourceType: string | null;
		initialAiInstructions: string | null;
		initialMetadataUpdatedAt: Date | string | null;
		initialMetadataUpdatedByUserId: string | null;
	} | null>(null);

	// Base path for internal viewer / settings deep-links. Org context prefixes
	// the slug; personal context does not. Net-new here — the list did not
	// previously build internal viewer routes.
	const projectBasePath = organizationSlug
		? `/app/${organizationSlug}/projects/${projectId}`
		: `/app/projects/${projectId}`;
	const t = useTranslations("tooltips.contextSources");
	const tDownload = useTranslations("projects.contexts.download");
	const tScope = useTranslations("projects.contexts.scopeIntake");
	const tDuplicates = useTranslations("projects.contexts.duplicates");
	const tLivingMemory = useTranslations("projects.contexts.livingMemory");
	const tFolderSource = useTranslations(
		"projects.contexts.documentFolderSource",
	);
	// Prefix for the Living Memory heading and folder-panel ids; folder slugs
	// are lossy, so they never form an id.
	const livingMemoryId = useId();
	const [confirmRemoveDuplicatesOpen, setConfirmRemoveDuplicatesOpen] =
		useState(false);
	// Collapsed by default: the banner toggle reveals the same pairs the
	// confirm dialog shows, without forcing that dialog open just to look.
	const [duplicatesListExpanded, setDuplicatesListExpanded] = useState(false);
	// Ties the toggle to the banner's list for assistive technology.
	const duplicatesListId = useId();
	const { trackEvent } = useAnalytics();
	const router = useRouter();
	const pathname = usePathname();

	useEffect(() => {
		const pending = consumePendingReadinessAction(
			projectId,
			"open-context-uploader",
		);
		const urlAddContext = consumeLocationSearchParam("addContext");
		if (pending || urlAddContext === "1") {
			setUploaderOpen(true);
		}
		const handleReadinessAction = (event: Event) => {
			const detail = (
				event as CustomEvent<ProjectReadinessActionEventDetail>
			).detail;
			if (
				detail?.projectId === projectId &&
				detail.action.kind === "open-context-uploader"
			) {
				consumePendingReadinessAction(
					projectId,
					"open-context-uploader",
				);
				consumeLocationSearchParam("addContext");
				setUploaderOpen(true);
			}
		};
		window.addEventListener(
			PROJECT_READINESS_ACTION_EVENT,
			handleReadinessAction,
		);
		return () => {
			window.removeEventListener(
				PROJECT_READINESS_ACTION_EVENT,
				handleReadinessAction,
			);
		};
	}, [projectId]);

	// Scope intake: one active extraction is tracked at a time; progress is
	// polled from the deterministic workflow (keyed by contextId).
	const [scopeIntakeContextId, setScopeIntakeContextId] = useState<
		string | null
	>(null);
	// The progress query only exists once an extraction has been started
	// from this list; until then nothing touches the backlog router.
	const intakeProgressQuery = useQuery({
		...(scopeIntakeContextId
			? orpc.projects.backlog.intakeProgress.queryOptions({
					input: {
						projectId,
						organizationId,
						contextId: scopeIntakeContextId,
					},
				})
			: {
					queryKey: [
						"projects.backlog.intakeProgress",
						"idle",
					] as const,
					queryFn: async () => null,
				}),
		enabled: !!scopeIntakeContextId,
		refetchInterval: (query) => {
			const status = query.state.data?.status;
			return status === "completed" ||
				status === "failed" ||
				status === "cancelled" ||
				status === "not_started"
				? false
				: 2500;
		},
	});
	const startScopeIntake = useMutation({
		mutationFn: (contextId: string) =>
			orpc.projects.backlog.startScopeIntake.call({
				projectId,
				organizationId,
				contextId,
			}),
		onSuccess: (result) => {
			setScopeIntakeContextId(result.contextId);
			toast.success(
				result.alreadyRunning
					? tScope("alreadyRunning")
					: tScope("started"),
				{ description: tScope("startedDescription") },
			);
			trackEvent("project_scope_intake_started", {
				projectId,
				alreadyRunning: result.alreadyRunning,
			});
		},
		onError: (error) => {
			toast.error(tScope("failed"), {
				description:
					error instanceof Error ? error.message : "Unknown error",
			});
		},
	});
	const openProposalsInbox = useCallback(() => {
		if (typeof window !== "undefined") {
			localStorage.setItem(
				`fabric-project-active-tab-${projectId}`,
				"stories",
			);
		}
		router.push(`${pathname}?tab=stories&inbox=proposals`);
	}, [projectId, pathname, router]);
	const canExtractScope = (ctx: {
		type: string;
		extractionStatus?: string | null;
	}) =>
		SCOPE_INTAKE_TYPES.has(ctx.type) &&
		ctx.extractionStatus === "COMPLETED";

	// Rows whose download is still running. The state drives the disabled
	// menu items; the ref is what the handler checks, because two selects in
	// the same tick would both read the state from before either started.
	const [downloadingIds, setDownloadingIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const downloadingIdsRef = useRef(new Set<string>());

	const handleDownloadRow = useCallback(
		async (ctx: RowContext, format: "md" | "pdf" | "docx" = "md") => {
			if (downloadingIdsRef.current.has(ctx.id)) {
				return;
			}
			downloadingIdsRef.current.add(ctx.id);
			setDownloadingIds(new Set(downloadingIdsRef.current));

			const title = getContextDisplayTitle(ctx);
			// PDF and Word are built in the browser from the extracted text,
			// which takes seconds on a long transcript and blocks the page
			// while it runs. Without a sign of progress the click looks like it
			// did nothing, so the toast opens here, before the first await, and
			// is queued ahead of that work. Markdown and original files are a
			// plain signed-URL save and finish too fast to need one.
			const showsProgress =
				format !== "md" && classifyContext(ctx) !== "A";
			// One toast per row: a failure replaces the preparing toast in place
			// instead of stacking a second one beside it.
			const toastId = `context-download-${ctx.id}`;
			if (showsProgress) {
				toast.loading(
					tDownload(
						format === "pdf" ? "preparingPdf" : "preparingDocx",
						{ title },
					),
					{ id: toastId },
				);
			}

			try {
				const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
				const res = await orpc.projects.contexts.createDownloadUrl.call(
					{
						contextId: ctx.id,
						projectId,
						organizationId,
					},
					{ signal },
				);
				// Class A is always the original binary — `format` is ignored.
				// Class B/C with `format === "md"` keeps the existing path
				// (anchor-click the presigned URL — server already returns .md).
				if (format === "md" || classifyContext(ctx) === "A") {
					triggerUrlDownload(res.url, res.filename);
				} else {
					// Fetch the synthesized markdown text from the presigned URL,
					// then render to PDF / DOCX in the browser before saving.
					const markdownResp = await fetch(res.url, { signal });
					if (!markdownResp.ok) {
						throw new Error(
							`Failed to fetch context text: ${markdownResp.status}`,
						);
					}
					const markdown = await markdownResp.text();
					const blob =
						format === "pdf"
							? await renderMarkdownToPdf(markdown)
							: await renderMarkdownToDocx(markdown, title);
					// Swap the server-issued filename's extension to the chosen
					// format. Fallback: append the new extension if no dot found.
					const dot = res.filename.lastIndexOf(".");
					const stem =
						dot > 0 ? res.filename.slice(0, dot) : res.filename;
					triggerBlobDownload(blob, `${stem}.${format}`);
				}
				if (showsProgress) {
					toast.dismiss(toastId);
				}
				trackEvent("project_context_downloaded", {
					contextId: ctx.id,
					projectId,
					type: ctx.type,
					organizationId,
					format,
				});
			} catch (_err) {
				toast.error(tDownload("failed"), { id: toastId });
			} finally {
				downloadingIdsRef.current.delete(ctx.id);
				setDownloadingIds(new Set(downloadingIdsRef.current));
			}
		},
		[organizationId, projectId, tDownload, trackEvent],
	);

	const renderDownloadMenuItem = (ctx: RowContext) => {
		// Context Source Type Labeling (#1888): every row menu carries the
		// Edit-details item ahead of Download/Delete. The item only flips
		// `detailsTarget` — the dialog itself lives OUTSIDE the Radix menu
		// tree, which unmounts its content on close.
		const editItem = (
			<EditSourceDetailsMenuItem
				testId={`context-edit-details-${ctx.id}`}
				onOpen={() =>
					setDetailsTarget({
						contextId: ctx.id,
						sourceName: getContextDisplayTitle(ctx),
						initialSourceType: ctx.sourceType ?? null,
						initialAiInstructions: ctx.aiInstructions ?? null,
						initialMetadataUpdatedAt: ctx.metadataUpdatedAt ?? null,
						initialMetadataUpdatedByUserId:
							ctx.metadataUpdatedByUserId ?? null,
					})
				}
			/>
		);

		// Only render the Download item when the context can actually be
		// downloaded. Hiding is a better UX than a disabled item with a
		// "still processing" tooltip — the menu stays focused on the actions
		// the user can take right now.
		if (!isContextDownloadable(ctx)) {
			return editItem;
		}
		const cls = classifyContext(ctx);
		const title = getContextDisplayTitle(ctx);
		// The items let the menu close on select: the download runs on after
		// it, and a row already downloading shows that here when the menu is
		// opened again, instead of starting a second copy.
		const inFlight = downloadingIds.has(ctx.id);
		const downloadLabel = inFlight
			? tDownload("preparingFile")
			: tDownload("action");

		// Class A: single Download item — the original binary is presigned
		// directly. Format choice doesn't apply (image→PDF / xlsx→DOCX is
		// out of scope by design).
		if (cls === "A") {
			return (
				<>
					{editItem}
					<DropdownMenuItem
						disabled={inFlight}
						aria-label={
							inFlight
								? tDownload("preparingFile")
								: tDownload("actionForRow", { title })
						}
						onSelect={() => {
							void handleDownloadRow(ctx, "md");
						}}
					>
						{inFlight ? (
							<LoaderIcon
								className="mr-2 size-4 motion-safe:animate-spin"
								aria-hidden="true"
							/>
						) : (
							<DownloadIcon
								className="mr-2 size-4"
								aria-hidden="true"
							/>
						)}
						{downloadLabel}
					</DropdownMenuItem>
					<DropdownMenuSeparator />
				</>
			);
		}

		// Class B/C: format submenu — server returns synthesized .md, the
		// browser converts to PDF/DOCX via `renderMarkdownToPdf` /
		// `renderMarkdownToDocx` (see handleDownloadRow). Info tooltip about
		// "extracted text, not original source" stays attached to the parent
		// label.
		//
		// Layout: `gap-2` on the sub-trigger gives a uniform spacing between
		// every child (download icon · label · info · chevron), instead of
		// hardcoding `mr-2`/`ml-3` on individual elements — that approach
		// glued the InfoIcon to the chevron because Radix's chevron uses
		// `ml-auto` and consumed the trailing flex space.
		//
		// The shared sub-trigger has no disabled styling of its own, so the
		// dimmed look of a disabled item is added here for the in-flight row.
		return (
			<>
				{editItem}
				<TooltipProvider>
					<DropdownMenuSub>
						<DropdownMenuSubTrigger
							className="gap-2 data-disabled:opacity-50"
							disabled={inFlight}
							aria-label={
								inFlight
									? tDownload("preparingFile")
									: tDownload("format.aria")
							}
						>
							{inFlight ? (
								<LoaderIcon
									className="size-4 motion-safe:animate-spin"
									aria-hidden="true"
								/>
							) : (
								<DownloadIcon
									className="size-4"
									aria-hidden="true"
								/>
							)}
							<span className="flex-1">{downloadLabel}</span>
							<Tooltip>
								<TooltipTrigger asChild>
									<InfoIcon
										className="size-3.5 shrink-0 text-muted-foreground"
										aria-hidden="true"
									/>
								</TooltipTrigger>
								<TooltipContent side="left">
									{tDownload("extractedTextWarning")}
								</TooltipContent>
							</Tooltip>
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent>
							<DropdownMenuItem
								disabled={inFlight}
								onSelect={() => {
									void handleDownloadRow(ctx, "md");
								}}
							>
								{tDownload("format.markdown")}
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={inFlight}
								onSelect={() => {
									void handleDownloadRow(ctx, "pdf");
								}}
							>
								{tDownload("format.pdf")}
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={inFlight}
								onSelect={() => {
									void handleDownloadRow(ctx, "docx");
								}}
							>
								{tDownload("format.docx")}
							</DropdownMenuItem>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
					<DropdownMenuSeparator />
				</TooltipProvider>
			</>
		);
	};

	const { data, isLoading, error } = useQuery(
		orpc.projects.contexts.list.queryOptions({
			input: { projectId, organizationId },
			// Bug #1039: poll while any context is still being processed so the
			// user sees PENDING/EXTRACTING → COMPLETED transition without manual
			// refresh. Stop polling once everything settled.
			//
			// `MAX_POLL_DURATION_MS` caps the polling at 5 minutes from the
			// row's latest write (`pollClockMs`). Without this, a context stuck in PENDING /
			// EXTRACTING (worker crash, lost workflow, etc.) keeps the list
			// polling every 2s indefinitely — at ~765 KB per response that
			// burned several MB per session for nothing. After the cap
			// elapses the row is treated as stale; the user can manually
			// re-sync (LINK rows) or re-upload (other types) to recover.
			refetchInterval: (query) => {
				const contexts = query.state.data?.contexts ?? [];
				const nowMs = Date.now();
				const hasFreshInProgress = contexts.some((ctx) => {
					if (
						ctx.extractionStatus !== "PENDING" &&
						ctx.extractionStatus !== "EXTRACTING"
					) {
						return false;
					}
					return !shouldStopPolling(pollClockMs(ctx, nowMs), nowMs);
				});
				return hasFreshInProgress ? 2000 : false;
			},
		}),
	);

	const queryClient = useQueryClient();
	useProjectContextCountSync(
		projectId,
		data?.contexts
			.map((ctx) => `${ctx.id}:${ctx.extractionStatus}`)
			.join(","),
	);

	const deleteMutation = useMutation({
		mutationFn: (params: {
			id: string;
			/**
			 * The displayed `contentHash` of a synced row (Living Memory
			 * design 2026-09-23 §6). Required by the procedure for a row
			 * with a `sourcePath`; ignored for every other context type, so
			 * callers outside Living Memory omit it.
			 */
			expectedContentHash?: string;
		}) =>
			orpc.projects.contexts.delete.call({
				id: params.id,
				projectId,
				organizationId,
				...(params.expectedContentHash !== undefined
					? { expectedContentHash: params.expectedContentHash }
					: {}),
			}),
		onSuccess: () => {
			queryClient.invalidateQueries({
				queryKey: orpc.projects.contexts.list.queryOptions({
					input: { projectId, organizationId },
				}).queryKey,
			});
		},
	});

	// The sources the stall banner names (Fizzy #2886). The gate is the one
	// source of truth for "stuck": the server applies the same window and the
	// same lifecycle rule it uses to raise the banner, so the outline, the
	// Retry and the banner can never disagree about which rows are meant.
	const { gate: linkedSourceGate } = useCapabilityGate(
		"context.use-linked-source",
	);
	const { refetch: refetchCapabilityGates } = useCapabilityGates();
	const stalledIds = useMemo(
		() => new Set((linkedSourceGate?.subjects ?? []).map((s) => s.id)),
		[linkedSourceGate],
	);
	const tRetry = useTranslations("projects.contexts.contextRetry");
	const retryStalled = useMutation({
		mutationFn: (contextId: string) =>
			orpc.projects.contexts.retryStalled.call({ contextId, projectId }),
		onSuccess: () => {
			toast.success(tRetry("started"));
		},
		onError: (error) => {
			const code = getOrpcCode(error);
			toast.error(
				code === "FORBIDDEN"
					? tRetry("noPermission")
					: code === "CONFLICT"
						? tRetry("stillRunning")
						: tRetry("failed"),
			);
		},
		onSettled: () => {
			queryClient.invalidateQueries({
				queryKey: orpc.projects.contexts.list.queryOptions({
					input: { projectId, organizationId },
				}).queryKey,
			});
			// The banner reads the gate, not the list: re-read it so a
			// restarted source stops being named straight away.
			refetchCapabilityGates();
		},
	});
	const retryingId = retryStalled.isPending ? retryStalled.variables : null;

	const contexts = useMemo(
		() =>
			(data?.contexts ?? []).map((row) => {
				const metadata = row.metadata as { provider?: string } | null;
				return row.type === "INTEGRATION" &&
					metadata?.provider === "notion" &&
					(row.contentLength === 0 ||
						(row.contentPreview?.length === row.contentLength &&
							!row.contentPreview.trim()))
					? {
							...row,
							extractionStatus: "FAILED" as const,
							extractionError:
								"Fabric could not read any content from this Notion page. Remove it and add the page again.",
						}
					: row;
			}),
		[data?.contexts],
	);
	type ListedContext = (typeof contexts)[number];

	// Duplicate detection (Fizzy #2619). The server marks each copy with the
	// id of the row it duplicates; only copies whose original is in this same
	// list count, so the badge can always name the original and "Remove
	// duplicates" can never reach a row that is some copy's original.
	const contextsById = useMemo(
		() => new Map(contexts.map((ctx) => [ctx.id, ctx])),
		[contexts],
	);
	// A repository-managed row (Living Memory design 2026-09-23 §6, §7.3)
	// never leaves "Remove duplicates" candidates: its own delete route
	// refuses it, and `annotateDuplicateContexts` already prefers a managed
	// row as canonical, so this filter only matters for a race between a
	// list read and an adoption.
	const duplicateContextIds = useMemo(
		() =>
			contexts
				.filter(
					(ctx) =>
						ctx.duplicateOfContextId != null &&
						contextsById.has(ctx.duplicateOfContextId) &&
						ctx.repositorySyncId == null,
				)
				.map((ctx) => ctx.id),
		[contexts, contextsById],
	);

	// One row per copy, naming both the copy and the item it duplicates, so
	// the banner toggle and the confirm dialog can show the same pairs
	// instead of only a count. Order follows `duplicateContextIds`, which is
	// itself list order.
	const duplicateGroups = useMemo(
		() =>
			duplicateContextIds.flatMap((copyId) => {
				const ctx = contextsById.get(copyId);
				const original = ctx?.duplicateOfContextId
					? contextsById.get(ctx.duplicateOfContextId)
					: undefined;
				if (!ctx || !original) {
					return [];
				}
				return [
					{
						copyId: ctx.id,
						copyTitle: getContextDisplayTitle(
							ctx as unknown as RowContext,
						),
						keptId: original.id,
						keptTitle: getContextDisplayTitle(
							original as unknown as RowContext,
						),
					},
				];
			}),
		[duplicateContextIds, contextsById],
	);

	// The banner only renders while duplicates exist, but its expanded state
	// lives here in the persistent parent. Collapse it whenever the banner
	// goes away or the project changes so every appearance starts collapsed.
	const hasDuplicates = duplicateContextIds.length > 0;
	useEffect(() => {
		if (!hasDuplicates) {
			setDuplicatesListExpanded(false);
		}
	}, [hasDuplicates]);
	useEffect(() => {
		setDuplicatesListExpanded(false);
	}, [projectId]);

	// Shared between the banner's inline toggle and the confirm dialog so the
	// two surfaces never drift. Only the banner copy carries the id the
	// toggle's aria-controls points at.
	const renderDuplicatesList = (id?: string) => (
		<ul
			id={id}
			className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-foreground/10 bg-background/50 p-2"
			data-testid="context-duplicates-list"
		>
			{duplicateGroups.map((group) => (
				<li
					key={group.copyId}
					data-testid={`context-duplicates-list-item-${group.copyId}`}
					className="truncate text-foreground/80"
					title={tDuplicates("confirmItem", {
						copyTitle: group.copyTitle,
						keptTitle: group.keptTitle,
					})}
				>
					{tDuplicates("confirmItem", {
						copyTitle: group.copyTitle,
						keptTitle: group.keptTitle,
					})}
				</li>
			))}
		</ul>
	);

	const renderDuplicateBadge = (ctx: {
		id: string;
		duplicateOfContextId?: string | null;
	}) => {
		const original = ctx.duplicateOfContextId
			? contextsById.get(ctx.duplicateOfContextId)
			: undefined;
		if (!original) {
			return null;
		}
		const title = getContextDisplayTitle(original as unknown as RowContext);
		return (
			<DuplicateOfBadge
				contextId={ctx.id}
				label={tDuplicates("badge", { title })}
				tooltip={tDuplicates("badgeTooltip", { title })}
			/>
		);
	};

	// One delete per copy through the same procedure the row menus call, so
	// every copy goes through the same permission check and Qdrant cleanup
	// (or, for a synced copy, the same row-first delete, Living Memory
	// design 2026-09-23 §6). Each call names the item the copy was matched
	// against and, for a synced copy, the displayed contentHash; the server
	// re-checks both and refuses (CONFLICT) if the list it came from is
	// stale — that answer counts as `skipped`, not a toast-storm failure
	// (§7.3). Sequential on purpose: each delete starts a workflow or does
	// its own transaction, and a burst of them buys nothing the user can
	// see.
	const removeDuplicates = useMutation({
		mutationFn: async (contextIds: string[]) => {
			const outcomes: ContextDeleteOutcome[] = [];
			for (const contextId of contextIds) {
				const ctx = contextsById.get(contextId);
				try {
					await orpc.projects.contexts.delete.call({
						id: contextId,
						projectId,
						organizationId,
						expectedDuplicateOfContextId:
							ctx?.duplicateOfContextId ?? undefined,
						...(ctx?.sourcePath
							? {
									expectedContentHash:
										ctx.contentHash ?? undefined,
								}
							: {}),
					});
					outcomes.push("deleted");
				} catch (error) {
					outcomes.push(
						getOrpcCode(error) === "CONFLICT"
							? "skipped"
							: "failed",
					);
				}
			}
			return tallyContextDeleteOutcomes(outcomes);
		},
		onSuccess: ({ deleted, skipped, failed }) => {
			if (skipped > 0) {
				toast[failed > 0 ? "error" : "success"](
					tDuplicates("removedWithSkipped", {
						deleted,
						skipped,
						failed,
						total: deleted + skipped + failed,
					}),
				);
			} else if (failed === 0) {
				toast.success(tDuplicates("removed", { count: deleted }));
			} else if (deleted === 0) {
				toast.error(tDuplicates("removeFailed", { count: failed }));
			} else {
				toast.error(
					tDuplicates("removedPartial", {
						removed: deleted,
						failed,
						total: deleted + failed,
					}),
				);
			}
		},
		onSettled: () => {
			queryClient.invalidateQueries({
				queryKey: orpc.projects.contexts.list.queryOptions({
					input: { projectId, organizationId },
				}).queryKey,
			});
		},
	});

	// Separate meeting transcripts, Notion docs, Teams chats and synced
	// knowledge files (Living Memory) from other contexts
	const {
		otherContexts,
		transcriptGroups,
		notionGroup,
		teamsGroup,
		livingMemoryFolders,
		contextLocations,
	} = useMemo(() => {
		const other: typeof contexts = [];
		const synced: typeof contexts = [];
		const notionContexts: typeof contexts = [];
		const teamsContexts: typeof contexts = [];
		const transcriptsByMeeting = new Map<
			string,
			{ key: string; subject: string; transcripts: typeof contexts }
		>();

		for (const ctx of contexts) {
			const meta = (ctx.metadata ?? {}) as Record<string, unknown>;

			if (ctx.type === "MEETING_TRANSCRIPT") {
				const meetingMeta = meta as {
					meetingSubject?: string;
					meetingId?: string;
				};
				const groupKey =
					meetingMeta.meetingId ||
					meetingMeta.meetingSubject ||
					"Unknown Meeting";
				const subject =
					meetingMeta.meetingSubject || "Meeting Transcript";
				const existing = transcriptsByMeeting.get(groupKey);
				if (existing) {
					existing.transcripts.push(ctx);
				} else {
					transcriptsByMeeting.set(groupKey, {
						key: groupKey,
						subject,
						transcripts: [ctx],
					});
				}
			} else if (meta.provider === "notion") {
				notionContexts.push(ctx);
			} else if (meta.provider === "MICROSOFT_TEAMS") {
				teamsContexts.push(ctx);
			} else if (ctx.sourcePath) {
				// A file pushed from a working tree (Fizzy #2616) is shown
				// in its folder under Living Memory (Fizzy #2620).
				synced.push(ctx);
			} else {
				other.push(ctx);
			}
		}

		// Sort transcripts within each group by meetingDate descending
		for (const group of transcriptsByMeeting.values()) {
			group.transcripts.sort((a, b) => {
				const dateA = (a.metadata as { meetingDate?: string })
					?.meetingDate;
				const dateB = (b.metadata as { meetingDate?: string })
					?.meetingDate;
				if (!dateA && !dateB) {
					return 0;
				}
				if (!dateA) {
					return 1;
				}
				if (!dateB) {
					return -1;
				}
				return new Date(dateB).getTime() - new Date(dateA).getTime();
			});
		}

		// Sort Notion docs by creation date descending
		notionContexts.sort(
			(a, b) =>
				new Date(b.createdAt).getTime() -
				new Date(a.createdAt).getTime(),
		);

		// Sort Teams chats by creation date descending
		teamsContexts.sort(
			(a, b) =>
				new Date(b.createdAt).getTime() -
				new Date(a.createdAt).getTime(),
		);

		const folders = groupSyncedContextsByFolder(synced);

		// Where each grouped row sits, worked out from the same partition
		// that renders it, so revealing a row can never open the wrong
		// group: the expandable groups that must be open, and the Living
		// Memory folder that must not be collapsed. A row in the flat grid
		// is always visible and has no entry.
		const locations = new Map<
			string,
			{ groups: string[]; folder?: string }
		>();
		for (const group of transcriptsByMeeting.values()) {
			for (const ctx of group.transcripts) {
				locations.set(ctx.id, { groups: ["meetings-top", group.key] });
			}
		}
		for (const ctx of teamsContexts) {
			locations.set(ctx.id, { groups: ["teams-chats"] });
		}
		for (const ctx of notionContexts) {
			locations.set(ctx.id, { groups: ["notion-documents"] });
		}
		for (const folder of folders) {
			for (const file of folder.files) {
				locations.set(file.context.id, {
					groups: [],
					folder: folder.path,
				});
			}
		}

		return {
			otherContexts: other,
			transcriptGroups: Array.from(transcriptsByMeeting.values()),
			notionGroup: notionContexts.length > 0 ? notionContexts : null,
			teamsGroup: teamsContexts.length > 0 ? teamsContexts : null,
			livingMemoryFolders: folders,
			contextLocations: locations,
		};
	}, [contexts]);

	// Living Memory's repository sync (design 2026-09-23 §7.1, Fizzy #2657):
	// one `get` read shared by the entry point / status, the gating decision
	// for the whole Living Memory section below, and the poll. Polling: every
	// 3s while a run is open, then every 15s while files still await
	// indexing, for up to 10 minutes of that state — `indexingSinceRef` marks
	// when awaiting-index was first observed, mutated during render like
	// `wasSyncRunningRef` below, so the interval callback (evaluated by
	// react-query's own scheduler) always reads the latest elapsed time —
	// and otherwise every 60s while automatic sync is on and not paused, to
	// find a run the scheduled check or a push started (Fizzy #2713).
	const repositorySyncQueryOptions =
		orpc.projects.contexts.repositorySync.get.queryOptions({
			input: { projectId, organizationId },
		});
	const indexingClockRef = useRef<ContextSyncIndexingClock>(null);
	const wasSyncRunningRef = useRef(false);
	const repositorySyncQuery = useQuery({
		...repositorySyncQueryOptions,
		refetchInterval: (query) => {
			const syncState = query.state.data as ContextSyncState | undefined;
			const awaitingIndexCount = syncState?.awaitingIndexCount ?? 0;
			const now = Date.now();
			indexingClockRef.current = contextSyncIndexingClock(
				indexingClockRef.current,
				awaitingIndexCount,
				now,
			);
			const elapsed = indexingClockRef.current
				? now - indexingClockRef.current.since
				: 0;
			return contextSyncPollInterval(syncState, elapsed);
		},
	});
	const repositorySyncState = repositorySyncQuery.data as
		| ContextSyncState
		| undefined;
	const syncRunning = repositorySyncState?.running ?? false;
	const latestSyncRun = repositorySyncState
		? contextSyncLatestRunFingerprint(repositorySyncState.latestRun)
		: undefined;
	const lastSyncRunRef = useRef<string | null | undefined>(undefined);
	// A run just closed, or the newest run appeared or finished between two
	// idle reads (an automatic run that started and finished unseen, or one
	// whose finish the spinner missed because `running` could not be read,
	// Fizzy #2713): whatever it produced (new/changed/removed files) is
	// readable now, so read it rather than wait on a poll that is off or a
	// minute away.
	useEffect(() => {
		if (
			contextSyncRunEnded(wasSyncRunningRef.current, syncRunning) ||
			contextSyncLatestRunChanged(lastSyncRunRef.current, latestSyncRun)
		) {
			queryClient.invalidateQueries({
				queryKey: orpc.projects.contexts.list.queryOptions({
					input: { projectId, organizationId },
				}).queryKey,
			});
		}
		wasSyncRunningRef.current = syncRunning;
		if (latestSyncRun !== undefined) {
			lastSyncRunRef.current = latestSyncRun;
		}
	}, [syncRunning, latestSyncRun, projectId, organizationId, queryClient]);
	// Configure / syncNow / disable all changed the configuration or started
	// a run: re-read both the sync status and the contexts list right away.
	const onRepositorySyncChanged = () => {
		queryClient.invalidateQueries({
			queryKey: repositorySyncQueryOptions.queryKey,
		});
		queryClient.invalidateQueries({
			queryKey: orpc.projects.contexts.list.queryOptions({
				input: { projectId, organizationId },
			}).queryKey,
		});
	};
	const repositorySyncReadFailed =
		repositorySyncQuery.isError && !repositorySyncState;
	// A synced file is never deleted here (the repository is its author):
	// it is left out of the sync instead, and can be restored from the list
	// of left-out paths.
	const livingMemoryExclusion = useLivingMemoryExclusion({
		projectId,
		organizationId,
		state: repositorySyncState,
		onChanged: onRepositorySyncChanged,
	});
	const canLeaveOutSyncedFiles = repositorySyncState
		? offersSyncNow(repositorySyncState)
		: false;
	// What was left out shows where it was, beside the files still synced.
	const leftOut = placeLeftOutPaths(
		livingMemoryFolders.map((folder) => folder.path),
		repositorySyncState?.configured?.excludedPaths ?? [],
	);
	const renderLeftOutRow = (path: string) => {
		const name = path.slice(path.lastIndexOf("/") + 1);
		return (
			<div
				key={`left-out-${path}`}
				className="flex items-center gap-3 rounded-xl border border-dashed p-3 text-muted-foreground"
				data-testid="context-left-out-row"
				data-path={path}
			>
				<EyeOffIcon className="size-4 shrink-0" aria-hidden="true" />
				<div className="min-w-0 flex-1">
					<p className="truncate text-sm" title={name}>
						{name}
					</p>
					<p className="truncate font-mono text-xs" title={path}>
						{path}
					</p>
				</div>
				<Badge variant="outline" className="shrink-0 text-xs">
					{tLivingMemory("repositorySync.exclusions.leftOutBadge")}
				</Badge>
				{canLeaveOutSyncedFiles ? (
					<Button
						size="sm"
						variant="outline"
						className="shrink-0"
						disabled={livingMemoryExclusion.pending || syncRunning}
						aria-label={tLivingMemory(
							"repositorySync.exclusions.restoreAria",
							{ path },
						)}
						onClick={() => void livingMemoryExclusion.restore(path)}
					>
						{tLivingMemory("repositorySync.exclusions.restore")}
					</Button>
				) : null}
			</div>
		);
	};
	const livingMemoryProps = {
		projectId,
		organizationId,
		state: repositorySyncState,
		readFailed: repositorySyncReadFailed,
		onRetry: () => void repositorySyncQuery.refetch(),
		onChanged: onRepositorySyncChanged,
		syncedFileCount: livingMemoryFolders.reduce(
			(total, folder) => total + folder.files.length,
			0,
		),
	};
	const showLivingMemorySection = showsLivingMemorySection({
		folderCount: livingMemoryFolders.length,
		state: repositorySyncState,
		readFailed: repositorySyncReadFailed,
	});

	// Per-viewer Teams access (Fizzy #2450): a linked Teams chat/channel is
	// read under the VIEWING user's own Microsoft token, so a Graph 403 for
	// one member doesn't mean the context is broken — it means this
	// particular viewer can't read it, while others with access still can.
	// Only probed when the list actually has a Teams row; `staleTime` keeps
	// this from re-firing on every unrelated list refetch/poll.
	const { data: teamsAccessData } = useQuery({
		...orpc.integrations.teams.contextAccess.queryOptions({
			input: { projectId, organizationId },
		}),
		enabled: !!teamsGroup && teamsGroup.length > 0,
		staleTime: 60_000,
	});

	// Keyed by ProjectContext row id. Deliberately per-viewer, in-memory
	// only — never folds into readiness tallies / isStoredButNotSearchable /
	// resolveExtractionStatus, all of which describe the project's state,
	// not this viewer's.
	const teamsAccessByContextId = useMemo(() => {
		const map = new Map<
			string,
			{ readable: boolean; error: string | null }
		>();
		if (teamsAccessData?.connected) {
			for (const entry of teamsAccessData.contexts) {
				map.set(entry.contextId, {
					readable: entry.readable,
					error: entry.error,
				});
			}
		}
		return map;
	}, [teamsAccessData]);

	const [expandedGroups, setExpandedGroups] = useState<Set<string>>(
		new Set(),
	);
	const toggleGroup = (key: string) => {
		setExpandedGroups((prev) => {
			const next = new Set(prev);
			if (next.has(key)) {
				next.delete(key);
			} else {
				next.add(key);
			}
			return next;
		});
	};

	// Living Memory folders start expanded; this holds the ones the viewer
	// collapsed, keyed by folder path ("" is the project root).
	const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
		() => new Set(),
	);
	const toggleFolder = (folderPath: string) => {
		setCollapsedFolders((prev) => {
			const next = new Set(prev);
			if (next.has(folderPath)) {
				next.delete(folderPath);
			} else {
				next.add(folderPath);
			}
			return next;
		});
	};

	// Take the viewer to a source the stall banner named (Fizzy #2886): open
	// whatever hides it, then scroll it into view and focus it once the
	// opened group has rendered. Scrolling first would aim at a row that is
	// not on the page yet.
	const listRootRef = useRef<HTMLDivElement>(null);
	const [pendingReveal, setPendingReveal] = useState<string | null>(null);
	const revealContext = useCallback(
		(contextId: string) => {
			const location = contextLocations.get(contextId);
			if (location && location.groups.length > 0) {
				setExpandedGroups(
					(prev) => new Set([...prev, ...location.groups]),
				);
			}
			const folder = location?.folder;
			if (folder !== undefined) {
				setCollapsedFolders((prev) => {
					const next = new Set(prev);
					next.delete(folder);
					return next;
				});
			}
			setPendingReveal(contextId);
		},
		[contextLocations],
	);
	useEffect(() => {
		if (pendingReveal === null) {
			return;
		}
		const frame = requestAnimationFrame(() => {
			const row = Array.from(
				listRootRef.current?.querySelectorAll<HTMLElement>(
					"[data-context-id]",
				) ?? [],
			).find((element) => element.dataset.contextId === pendingReveal);
			if (row) {
				// Smooth only for a viewer who has not asked for less motion.
				const smooth =
					typeof window.matchMedia === "function" &&
					window.matchMedia("(prefers-reduced-motion: no-preference)")
						.matches;
				row.scrollIntoView({
					block: "center",
					behavior: smooth ? "smooth" : "auto",
				});
				row.focus({ preventScroll: true });
			}
			setPendingReveal(null);
		});
		return () => cancelAnimationFrame(frame);
	}, [pendingReveal]);

	// How many named stuck sources a group holds, for its header.
	const stalledCountIn = (rows: readonly { id: string }[]) =>
		rows.reduce(
			(count, row) => count + (stalledIds.has(row.id) ? 1 : 0),
			0,
		);

	// The "stopped processing" note and Retry on a stuck row. Always
	// visible, unlike the hover-only row menu: it is what the banner told
	// the viewer to look for.
	const renderStalledMarker = (contextId: string, title: string) => {
		const row = contextsById.get(contextId);
		const failedNotion =
			row?.type === "INTEGRATION" &&
			(row.metadata as { provider?: string } | null)?.provider ===
				"notion" &&
			row.extractionStatus === "FAILED" &&
			row.contentLength > 0 &&
			new Date(row.updatedAt).getTime() <
				Date.now() - CONTEXT_EMBEDDING_RETRY_WINDOW_MS;
		const notion =
			row?.type === "INTEGRATION" &&
			(row.metadata as { provider?: string } | null)?.provider ===
				"notion";
		if (
			notion &&
			(!hasExtractionLifecycle(row) ||
				(row.extractionStatus === "FAILED" && !failedNotion))
		) {
			return null;
		}
		if (!stalledIds.has(contextId) && !failedNotion) {
			return null;
		}
		const retrying = retryingId === contextId;
		return (
			<div
				className="mt-2 flex flex-wrap items-center gap-2"
				data-testid={`context-stalled-${contextId}`}
			>
				<span className="flex items-center gap-1 text-destructive text-xs">
					<TriangleAlertIcon className="size-3" aria-hidden="true" />
					{tRetry("stuck")}
				</span>
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="h-7 gap-1 px-2 text-xs"
					aria-label={tRetry("actionForRow", { title })}
					disabled={retryStalled.isPending}
					onClick={(e) => {
						e.stopPropagation();
						retryStalled.mutate(contextId);
					}}
				>
					{retrying ? (
						<LoaderIcon
							className="size-3 motion-safe:animate-spin"
							aria-hidden="true"
						/>
					) : (
						<RotateCwIcon className="size-3" aria-hidden="true" />
					)}
					{retrying ? tRetry("retrying") : tRetry("action")}
				</Button>
			</div>
		);
	};

	// The "N stuck" badge a group header carries while it holds one.
	const renderGroupStuckBadge = (count: number) =>
		count > 0 ? (
			<Badge
				variant="outline"
				className="shrink-0 border-destructive/40 text-destructive text-xs"
			>
				{tRetry("groupStuck", { count })}
			</Badge>
		) : null;

	// A file imported from a document folder that is still connected is left
	// out of the folder's sync once deleted, until it changes at the source
	// (#2808), so its delete warning says so.
	const deleteCopyFor = (contextMetadata: unknown) => {
		const copy = t.raw("deleteContext") as {
			label: string;
			warning: string;
		};
		const source = documentFolderProvenance(contextMetadata);
		const folderId = (contextMetadata as { folderId?: unknown } | null)
			?.folderId;
		return source &&
			typeof folderId === "string" &&
			connectedDocumentFolderIds?.includes(folderId)
			? {
					...copy,
					warning: `${copy.warning} ${t(`deleteContextFolderNote.${source}`)}`,
				}
			: copy;
	};

	// One card in the flat "other contexts" grid, and the same card inside a
	// Living Memory folder (Fizzy #2620). `synced` is set only for a synced
	// knowledge file: its label is then the file name, and the full path
	// shows underneath. Without it the card renders exactly as the flat
	// list always has.
	const renderContextCard = (
		context: ListedContext,
		index: number,
		synced?: { name: string; path: string },
	) => {
		// Editorial LINK card branch.
		if (context.type === "LINK") {
			return (
				<UrlContextCard
					key={context.id}
					context={context as unknown as UrlContextRowFields}
					projectId={projectId}
					onDelete={(id) => deleteMutation.mutate({ id })}
					deletePending={deleteMutation.isPending}
					deleteCopy={
						t.raw("deleteContext") as {
							label: string;
							warning: string;
						}
					}
					onDownload={() =>
						handleDownloadRow(
							context as unknown as RowContext,
							"md",
						)
					}
					duplicateBadge={renderDuplicateBadge(context)}
					stalledMarker={renderStalledMarker(
						context.id,
						context.sourceTitle ||
							context.sourceUrl ||
							"URL source",
					)}
				/>
			);
		}

		const baseConfig =
			contextTypeConfig[context.type as keyof typeof contextTypeConfig] ||
			contextTypeConfig.FILE;
		const extractionStatus = resolveExtractionStatus(
			context as {
				extractionStatus?: string;
				extractionError?: string | null;
				contentPreview?: string | null;
			},
		);
		const ExtractionIcon = extractionStatus.icon;

		// Get metadata from context
		const metadata =
			(context.metadata as {
				title?: string;
				description?: string;
				sourceUrl?: string;
				chatTopic?: string;
				chatType?: string;
				teamName?: string;
				channelName?: string;
				memberCount?: number;
				provider?: string;
				documentTag?: string;
				sourceTitle?: string;
				source?: string;
			}) || {};
		const isIntegration = context.type === "INTEGRATION";
		// Imported from a connected OneDrive or SharePoint folder (#2808).
		const folderSource = documentFolderProvenance(context.metadata);

		// Not every INTEGRATION context means the same thing.
		// Google Docs run extraction and Notion pages run embedding; both
		// carry a real `extractionStatus` (including FAILED);
		// backlog and channel integrations are live links
		// whose ingest is owned elsewhere, so their status
		// column may remain PENDING and reporting it
		// would mislead in the other direction.
		//
		// This replaces a hardcoded violet "Live" chip shown
		// for every integration: it hid a failed Google Doc
		// behind a word implying all was well, and collided
		// with the URL sources' genuine "Live" refresh mode.
		const rowHasExtractionLifecycle = hasExtractionLifecycle(context);

		// Use provider-specific config for integrations, fall back to base
		const providerOverride =
			isIntegration && metadata.provider
				? integrationProviderConfig[metadata.provider]
				: undefined;
		const Icon = providerOverride?.icon ?? baseConfig.icon;
		const cardGradient = providerOverride?.gradient ?? baseConfig.gradient;
		const cardLightBg = providerOverride?.lightBg ?? baseConfig.lightBg;
		const badgeLabel =
			providerOverride?.badgeLabel ??
			(isIntegration
				? metadata.provider || "Integration"
				: baseConfig.label);

		// A pushed file keeps the title its author gave it (the server stores
		// the file name when none was given); a repository-synced file is
		// always labelled by its name. The full path stays under either.
		const title =
			(!context.repositorySyncId && synced ? metadata.title : "") ||
			synced?.name ||
			metadata.chatTopic ||
			metadata.title ||
			metadata.sourceTitle ||
			context.sourceTitle ||
			(isIntegration
				? (providerOverride?.defaultTitle ?? "Integration")
				: context.type);

		// Derive a description for integration contexts from available metadata
		let description = metadata.description;
		if (!description && isIntegration) {
			if (metadata.provider === "SLACK" && metadata.channelName) {
				description = `#${metadata.channelName}`;
			} else if (metadata.provider === "MICROSOFT_TEAMS") {
				if (
					metadata.chatType === "channel" &&
					metadata.teamName &&
					metadata.channelName
				) {
					description = `${metadata.teamName} · #${metadata.channelName}`;
				} else if (
					metadata.chatType === "channel" &&
					metadata.teamName
				) {
					description = `${metadata.teamName} channel`;
				} else if (metadata.memberCount != null) {
					description = `Group chat · ${metadata.memberCount} members`;
				} else {
					description = "Microsoft Teams conversation";
				}
			}
		}
		const sourceUrl =
			metadata.sourceUrl || (context as { sourceUrl?: string }).sourceUrl;

		return (
			<div
				key={context.id}
				data-context-id={context.id}
				tabIndex={-1}
				className={cn(
					"group relative overflow-hidden rounded-lg border bg-card/50 backdrop-blur-sm transition-all",
					"hover:border-primary/30 hover:shadow-lg",
					`animate-stagger-${Math.min(index + 1, 5)}`,
					stalledIds.has(context.id) && STALLED_ROW_OUTLINE,
				)}
			>
				{/* Gradient background on hover */}
				<div
					className={cn(
						"absolute inset-0 bg-gradient-to-br opacity-0 transition-opacity group-hover:opacity-100",
						cardLightBg,
					)}
				/>

				<div className="relative z-10 p-4">
					<div className="flex items-start justify-between gap-3">
						<div className="flex items-start gap-3 flex-1 min-w-0">
							{/* Icon with gradient */}
							<div
								className={cn(
									"shrink-0 rounded-lg bg-gradient-to-br p-2.5 transition-transform group-hover:scale-110",
									cardGradient,
								)}
							>
								<Icon className="size-5 text-white" />
							</div>

							{/* Content */}
							<div className="min-w-0 flex-1">
								<div className="flex items-center gap-2">
									<h3 className="truncate font-semibold text-sm">
										{title}
									</h3>
									<Badge
										variant="outline"
										className="shrink-0 border-foreground/20 text-xs"
									>
										{badgeLabel}
									</Badge>
									{context.repositorySyncId && (
										<Badge
											variant="outline"
											className="shrink-0 gap-1 border-primary/30 text-primary text-xs"
											data-testid={`context-repository-badge-${context.id}`}
										>
											<FolderSyncIcon
												className="size-3"
												aria-hidden="true"
											/>
											{tLivingMemory(
												"repositorySync.repositoryBadge",
											)}
										</Badge>
									)}
									{folderSource && (
										<Badge
											variant="outline"
											className="shrink-0 gap-1 border-primary/30 text-primary text-xs"
										>
											<FolderSyncIcon
												className="size-3"
												aria-hidden="true"
											/>
											{tFolderSource(folderSource)}
										</Badge>
									)}
								</div>
								{synced && (
									<p
										className="mt-0.5 truncate font-mono text-muted-foreground text-xs"
										title={synced.path}
										data-testid={`context-source-path-${context.id}`}
									>
										{synced.path}
									</p>
								)}

								<ContextSourceMetaLine
									sourceType={context.sourceType}
									aiInstructions={context.aiInstructions}
								/>
								{description && (
									<p className="mt-1 line-clamp-2 text-muted-foreground text-sm">
										{description}
									</p>
								)}

								{/* Meta info */}
								<div className="mt-2 flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
									{/* Live connections report "Connected"; anything
									    with a real extraction pipeline reports its
									    actual status. */}
									{!rowHasExtractionLifecycle ? (
										<span className="flex items-center gap-1 text-success">
											<CheckCircleIcon className="size-3" />
											Connected
										</span>
									) : (
										<span
											className={cn(
												"flex items-center gap-1",
												extractionStatus.color,
											)}
										>
											<ExtractionIcon
												className={cn(
													"size-3",
													(
														context as {
															extractionStatus?: string;
														}
													).extractionStatus ===
														"EXTRACTING" &&
														"animate-spin",
												)}
											/>
											{extractionStatus.label}
										</span>
									)}

									{/* Importing as document badge (tagged but document not yet created) */}
									{metadata.documentTag && (
										<span className="flex animate-pulse items-center gap-1 text-highlight">
											<SparklesIcon className="size-3" />
											Importing as {metadata.documentTag}
											...
										</span>
									)}

									{/* Embedded status. Was hidden for every integration,
									    which suppressed it for Google Docs — the one
									    integration that really does get embedded. */}
									{context.embeddedAt && (
										<span className="flex items-center gap-1 text-success">
											<CheckCircleIcon className="size-3" />
											Embedded
										</span>
									)}

									{/* A file in a Store only write folder is kept
									    and readable but never embedded. */}
									{context.indexingExcluded && (
										<span
											className="flex items-center gap-1"
											title={tLivingMemory(
												"writeFolders.form.storeOnlyHint",
											)}
										>
											<InfoIcon className="size-3" />
											{tLivingMemory(
												"writeFolders.indexMode.STORE_ONLY",
											)}
										</span>
									)}

									{/* Created time */}
									{context.createdAt && (
										<span>
											{formatDistanceToNow(
												typeof context.createdAt ===
													"string"
													? new Date(
															context.createdAt,
														)
													: context.createdAt,
											)}{" "}
											ago
										</span>
									)}

									{renderDuplicateBadge(context)}
								</div>

								{renderStalledMarker(context.id, title)}

								{/* Source URL */}
								{sourceUrl && (
									<a
										href={sourceUrl}
										target="_blank"
										rel="noopener noreferrer"
										className="mt-2 flex items-center gap-1 text-primary text-xs hover:underline"
										onClick={(e) => e.stopPropagation()}
									>
										<ExternalLinkIcon className="size-3" />
										<span className="truncate max-w-[200px]">
											{sourceUrl}
										</span>
									</a>
								)}
							</div>
						</div>

						{/* Actions - visible on hover */}
						<div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
							<DropdownMenu>
								<Tooltip>
									<TooltipTrigger asChild>
										<DropdownMenuTrigger asChild>
											<Button
												variant="ghost"
												size="icon"
												aria-label="More options"
												className="size-8 bg-card/50 backdrop-blur-sm"
												onClick={(e) =>
													e.stopPropagation()
												}
											>
												<MoreVerticalIcon
													strokeWidth={2.5}
													className="size-4"
												/>
											</Button>
										</DropdownMenuTrigger>
									</TooltipTrigger>
									<TooltipContent>
										{t("contextActions")}
									</TooltipContent>
								</Tooltip>
								<DropdownMenuContent align="end">
									{renderDownloadMenuItem(
										context as unknown as RowContext,
									)}
									{canExtractScope(
										context as {
											type: string;
											extractionStatus?: string | null;
										},
									) && (
										<>
											<DropdownMenuItem
												aria-label={tScope(
													"actionAria",
													{
														title,
													},
												)}
												onClick={(e) => {
													e.stopPropagation();
													startScopeIntake.mutate(
														context.id,
													);
												}}
												disabled={
													startScopeIntake.isPending
												}
											>
												<ListTreeIcon className="mr-2 size-4" />
												{tScope("action")}
											</DropdownMenuItem>
											<DropdownMenuSeparator />
										</>
									)}
									{!context.repositorySyncId ? (
										<DestructiveTooltip
											copy={deleteCopyFor(
												context.metadata,
											)}
										>
											<DropdownMenuItem
												className="text-destructive focus:text-destructive"
												onClick={(e) => {
													e.stopPropagation();
													deleteMutation.mutate({
														id: context.id,
														...(context.sourcePath
															? {
																	expectedContentHash:
																		context.contentHash ??
																		undefined,
																}
															: {}),
													});
												}}
												disabled={
													deleteMutation.isPending
												}
											>
												<TrashIcon className="mr-2 size-4" />
												{deleteMutation.isPending
													? "Deleting..."
													: "Delete"}
											</DropdownMenuItem>
										</DestructiveTooltip>
									) : canLeaveOutSyncedFiles &&
										context.sourcePath ? (
										<DestructiveTooltip
											copy={{
												label: tLivingMemory(
													"repositorySync.exclusions.leaveOutLabel",
												),
												warning: tLivingMemory(
													"repositorySync.exclusions.leaveOutWarning",
												),
											}}
										>
											<DropdownMenuItem
												className="text-destructive focus:text-destructive"
												data-testid={`context-leave-out-${context.id}`}
												onClick={(e) => {
													e.stopPropagation();
													const path =
														context.sourcePath;
													if (path) {
														void livingMemoryExclusion.leaveOut(
															path,
														);
													}
												}}
												disabled={
													livingMemoryExclusion.pending ||
													syncRunning
												}
											>
												<TrashIcon className="mr-2 size-4" />
												{tLivingMemory(
													"repositorySync.exclusions.leaveOut",
												)}
											</DropdownMenuItem>
										</DestructiveTooltip>
									) : null}
								</DropdownMenuContent>
							</DropdownMenu>
						</div>
					</div>
				</div>
			</div>
		);
	};

	if (isLoading) {
		return (
			<div className="grid gap-4 sm:grid-cols-2">
				{[1, 2, 3, 4].map((i) => (
					<Skeleton key={i} className="h-32 w-full rounded-lg" />
				))}
			</div>
		);
	}

	if (error) {
		// Inline, contained error (FR-6 / AC5) — a bordered card rather than a
		// crash or full-page takeover. The transcript list shares this single
		// contexts query, so a list-load failure surfaces here for the whole
		// list (including the Meeting Transcripts group) without blocking the
		// rest of the project UI. Errors flow through the oRPC error pipeline so
		// Application Insights captures them via existing channels.
		return (
			<div
				className="rounded-lg border border-destructive/40 bg-destructive/5 p-6"
				role="alert"
				data-testid="contexts-list-error"
			>
				<p className="text-destructive">
					Failed to load contexts: {error.message}
				</p>
			</div>
		);
	}

	// Counted through the same predicate the row badges use. Counting raw
	// status tallied a row whose own badge reads "Not searchable" under Ready,
	// and left Needs Care — the counter whose entire job is surfacing rows that
	// want attention — reporting nothing to attend to.
	type ReadinessRow = {
		extractionStatus?: string | null;
		extractionError?: string | null;
		contentPreview?: string | null;
	};
	const notSearchableCount = contexts.filter((context) =>
		isStoredButNotSearchable(context as ReadinessRow),
	).length;
	const readyCount = contexts.filter(
		(context) =>
			(context as ReadinessRow).extractionStatus === "COMPLETED" &&
			!isStoredButNotSearchable(context as ReadinessRow),
	).length;
	// Only rows with real background work. A live integration's status is
	// may remain PENDING (see `hasExtractionLifecycle`), so
	// counting it read as work permanently under way.
	const activeCount = contexts.filter(
		(context) =>
			hasExtractionLifecycle(context) &&
			["PENDING", "EXTRACTING"].includes(
				(context as { extractionStatus?: string }).extractionStatus ||
					"PENDING",
			),
	).length;
	const failedCount =
		contexts.filter(
			(context) =>
				(context as ReadinessRow).extractionStatus === "FAILED" &&
				!isStoredButNotSearchable(context as ReadinessRow),
		).length + notSearchableCount;

	const totalBytesEstimate = contexts.reduce((sum, ctx) => {
		const row = ctx as unknown as RowContext;
		if (classifyContext(row) === "A") {
			return sum + (row.fileSize ?? 0);
		}
		return sum + (row.contentLength ?? 0);
	}, 0);

	return (
		<div ref={listRootRef} className="space-y-6">
			<ProjectSectionHero
				eyebrow="Project Context"
				title="Reference material, research, and supporting signal"
				description="Bring in the files, links, notes, and integrations that make project recommendations more grounded and document generation more accurate."
				getStartedPageId="context"
				badges={
					<>
						<div className="rounded-full border border-border/60 bg-background/50 px-3 py-1.5 text-xs uppercase tracking-wide text-muted-foreground">
							{contexts.length} context item
							{contexts.length !== 1 ? "s" : ""}
						</div>
						<div className="rounded-full border border-border/60 bg-background/50 px-3 py-1.5 text-xs uppercase tracking-wide text-muted-foreground">
							Files, links, notes, and imports
						</div>
					</>
				}
				aside={
					<div className="flex h-full flex-col justify-between">
						<div>
							<p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
								Context Readiness
							</p>
							<div
								data-onboarding-target="context-readiness"
								className="mt-4 grid grid-cols-3 gap-3"
							>
								<div className="rounded-lg border border-border/60 bg-background/50 p-3 text-center">
									<p
										className="text-2xl font-semibold tabular-nums text-foreground"
										data-testid="context-readiness-ready"
									>
										{readyCount}
									</p>
									<p className="mt-1 text-[11px] uppercase tracking-wide text-muted-foreground">
										Ready
									</p>
								</div>
								<div className="rounded-lg border border-border/60 bg-background/50 p-3 text-center">
									<p
										className="text-2xl font-semibold tabular-nums text-primary"
										data-testid="context-readiness-active"
									>
										{activeCount}
									</p>
									<p className="mt-1 text-[11px] uppercase tracking-wide text-muted-foreground">
										Active
									</p>
								</div>
								<div className="rounded-lg border border-border/60 bg-background/50 p-3 text-center">
									<p
										className="text-2xl font-semibold tabular-nums text-foreground/75"
										data-testid="context-readiness-failed"
									>
										{failedCount}
									</p>
									<p className="mt-1 text-[11px] uppercase tracking-wide text-muted-foreground">
										Needs Care
									</p>
								</div>
							</div>
						</div>
						<div className="mt-6 rounded-lg border border-border/60 bg-card/40 p-4">
							<p className="text-xs uppercase tracking-wide text-muted-foreground">
								Next Move
							</p>
							<p className="mt-2 text-sm text-foreground/85">
								Add raw source material here before regenerating
								documents or roadmaps so the outputs reflect the
								full project picture.
							</p>
							<div className="mt-4 flex flex-wrap items-center gap-2">
								<Tooltip>
									<TooltipTrigger asChild>
										<Button
											data-onboarding-target="context-add"
											onClick={() =>
												setUploaderOpen(true)
											}
											className="gap-2 border border-primary/20 bg-primary/12 text-primary-active hover:bg-primary/18"
											variant="ghost"
										>
											<PlusIcon className="size-4" />
											Add Context
										</Button>
									</TooltipTrigger>
									<TooltipContent>
										{t("addContext")}
									</TooltipContent>
								</Tooltip>
								{meetingActions && (
									<span data-onboarding-target="context-add-meeting">
										{meetingActions}
									</span>
								)}
								{onConnectRepository && (
									<Button
										variant="outline"
										className="gap-2"
										onClick={onConnectRepository}
									>
										<CodeIcon
											className="size-4"
											aria-hidden="true"
										/>
										Connect repository
									</Button>
								)}
								<DownloadAllContextsButton
									projectId={projectId}
									organizationId={organizationId}
									totalContexts={contexts.length}
									totalBytesEstimate={totalBytesEstimate}
								/>
								<span data-onboarding-target="context-quality">
									<ContextQualityDialog
										projectId={projectId}
										organizationId={organizationId}
										sources={contexts.map((source) => ({
											id: source.id,
											title: getContextDisplayTitle(
												source,
											),
											version: [
												source.contentHash,
												source.updatedAt,
												source.extractionStatus,
											].join(":"),
										}))}
									/>
								</span>
							</div>
						</div>
					</div>
				}
			/>

			{/*
			 * Whether the linked sources on this page can actually be used
			 * (Fizzy #1930).
			 *
			 * Informational, and no action here is disabled — deliberately. The
			 * capability is about *consuming* a linked source, and the states it
			 * reports are that ingestion is still running or has stalled.
			 * Neither is a reason to stop someone adding another source; adding
			 * more is often the very thing they came to do, and taking the
			 * button away while a queue drains would be the feature getting in
			 * its own way.
			 *
			 * Placed after the loading and error returns above, so a list that
			 * is still loading or has failed outright keeps its own state rather
			 * than showing two explanations at once.
			 */}
			<CapabilityGateBanner
				capabilityKey="context.use-linked-source"
				onSubjectSelect={revealContext}
			/>

			{meetingPlaceholders}
			{documentFolders}
			<ContextSummaryPanel projectId={projectId} />
			<ProjectWorkspaceDocuments
				projectId={projectId}
				organizationId={organizationId}
				organizationSlug={organizationSlug}
			/>
			<ContextSelectionPanel
				projectId={projectId}
				organizationId={organizationId}
				sources={contexts.map((source) => ({
					id: source.id,
					title: getContextDisplayTitle(source),
					version: [
						source.contentHash,
						source.updatedAt,
						source.extractionStatus,
					].join(":"),
				}))}
			/>
			{/* Scope intake progress */}
			{scopeIntakeContextId && intakeProgressQuery.data && (
				<output className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-foreground/10 bg-muted px-4 py-3 text-sm">
					<div className="flex items-center gap-2">
						{intakeProgressQuery.data.status === "completed" ? (
							<CheckCircleIcon className="size-4 text-success" />
						) : intakeProgressQuery.data.status === "failed" ||
							intakeProgressQuery.data.status === "cancelled" ? (
							<XCircleIcon className="size-4 text-destructive" />
						) : (
							<LoaderIcon className="size-4 text-primary motion-safe:animate-spin" />
						)}
						<span className="editorial-label">
							{tScope("action")}
						</span>
						<span className="text-foreground/80">
							{intakeProgressQuery.data.status === "completed"
								? tScope("progress.completed", {
										count:
											intakeProgressQuery.data
												.changeCount ?? 0,
									})
								: intakeProgressQuery.data.status === "failed"
									? (intakeProgressQuery.data.error ??
										tScope("progress.failed"))
									: tScope(
											`progress.${intakeProgressQuery.data.status}`,
										)}
						</span>
					</div>
					<div className="flex items-center gap-2">
						{intakeProgressQuery.data.status === "completed" && (
							<Button
								size="sm"
								variant="ghost"
								className="text-primary"
								onClick={openProposalsInbox}
							>
								{tScope("openInbox")}
							</Button>
						)}
						<Button
							size="sm"
							variant="ghost"
							aria-label="Dismiss"
							onClick={() => setScopeIntakeContextId(null)}
						>
							<XCircleIcon className="size-4" />
						</Button>
					</div>
				</output>
			)}

			{/* Duplicate content (Fizzy #2619). Duplicates are accepted on
			    upload; this is where they are surfaced and cleared. No
			    client-side gate, matching the per-row Delete: the delete
			    procedure enforces CONTEXT_DELETE for every copy. */}
			{duplicateContextIds.length > 0 && (
				<output
					className="flex flex-col gap-3 rounded-lg border border-foreground/10 bg-muted px-4 py-3 text-sm"
					data-testid="context-duplicates-banner"
				>
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="flex flex-wrap items-center gap-2">
							<CopyIcon
								className="size-4 shrink-0 text-highlight"
								aria-hidden="true"
							/>
							<span className="text-foreground/80">
								{tDuplicates("bannerMessage", {
									count: duplicateContextIds.length,
								})}
							</span>
							<Button
								size="sm"
								variant="ghost"
								className="gap-1 text-foreground/70"
								onClick={() =>
									setDuplicatesListExpanded(
										(expanded) => !expanded,
									)
								}
								aria-expanded={duplicatesListExpanded}
								aria-controls={
									duplicatesListExpanded
										? duplicatesListId
										: undefined
								}
								data-testid="context-duplicates-toggle"
							>
								<ChevronDownIcon
									className={cn(
										"size-4 transition-transform",
										duplicatesListExpanded && "rotate-180",
									)}
									aria-hidden="true"
								/>
								{duplicatesListExpanded
									? tDuplicates("hideItems")
									: tDuplicates("showItems")}
							</Button>
						</div>
						<Button
							size="sm"
							variant="ghost"
							className="gap-2 text-destructive hover:text-destructive"
							onClick={() => setConfirmRemoveDuplicatesOpen(true)}
							disabled={removeDuplicates.isPending}
							data-testid="context-duplicates-remove"
						>
							<TrashIcon className="size-4" aria-hidden="true" />
							{removeDuplicates.isPending
								? tDuplicates("removing")
								: tDuplicates("removeAction")}
						</Button>
					</div>
					{duplicatesListExpanded &&
						renderDuplicatesList(duplicatesListId)}
				</output>
			)}

			{/* Contexts list */}
			{contexts.length === 0 ? (
				<div className="space-y-6">
					{/* A sync whose runs all fail leaves no file to list, so its
					    failure and the offer to set one up show here too. */}
					{showLivingMemorySection && (
						<LivingMemorySection {...livingMemoryProps} />
					)}
					<div className="flex flex-col items-center justify-center rounded-lg border border-border/60 bg-card/40 py-16 backdrop-blur-sm">
						<div className="mb-4 rounded-lg border border-primary/15 bg-primary/10 p-4 text-primary-active">
							<FolderIcon className="size-8 text-primary" />
						</div>
						<p className="mb-2 font-medium text-foreground/70">
							No context yet
						</p>
						<p className="mb-6 max-w-md text-center text-muted-foreground text-sm">
							Add files, links, or text to provide context for
							your project. This helps generate better, more
							accurate documents.
						</p>
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									onClick={() => setUploaderOpen(true)}
									className="gap-2 border border-primary/20 bg-primary/12 text-primary-active hover:bg-primary/18"
									variant="ghost"
								>
									<SparklesIcon className="size-4" />
									Add First Context
								</Button>
							</TooltipTrigger>
							<TooltipContent>{t("addContext")}</TooltipContent>
						</Tooltip>
					</div>
				</div>
			) : (
				<div className="space-y-4">
					{/* Integration groups: Meetings, Teams, Notion. The grid
					    always renders so the Meeting Transcripts empty state
					    (FR-5 / D6) can take the place of the meetings group
					    when no transcripts exist. */}
					<div className="grid gap-4 sm:grid-cols-2">
						{/* Meetings top-level group (contains meeting sub-groups) */}
						{transcriptGroups.length > 0 &&
							(() => {
								const totalTranscripts =
									transcriptGroups.reduce(
										(sum, g) => sum + g.transcripts.length,
										0,
									);
								// #2170: a meeting somebody added from their own
								// calendar was never "synced" — nothing pulled it
								// in, a person put it there. Saying otherwise
								// hides the only fact that matters about it: it
								// is here because a teammate chose to share it.
								const importedTranscripts =
									transcriptGroups.reduce(
										(sum, g) =>
											sum +
											g.transcripts.filter(
												(t) =>
													(
														t.metadata as {
															origin?: string;
														} | null
													)?.origin ===
													"personal-import",
											).length,
										0,
									);
								const uploadedTranscripts =
									transcriptGroups.reduce(
										(sum, g) =>
											sum +
											g.transcripts.filter(
												isUploadedTranscript,
											).length,
										0,
									);
								const oneDriveTranscripts =
									transcriptGroups.reduce(
										(sum, g) =>
											sum +
											g.transcripts.filter(
												isOneDriveTranscript,
											).length,
										0,
									);
								const sharePointTranscripts =
									transcriptGroups.reduce(
										(sum, g) =>
											sum +
											g.transcripts.filter(
												isSharePointTranscript,
											).length,
										0,
									);
								const provenanceLabel =
									transcriptProvenanceLabel({
										total: totalTranscripts,
										imported: importedTranscripts,
										uploaded: uploadedTranscripts,
										fromOneDrive: oneDriveTranscripts,
										fromSharePoint: sharePointTranscripts,
									});
								const isMeetingsExpanded =
									expandedGroups.has("meetings-top");
								const meetingsStuck = stalledCountIn(
									transcriptGroups.flatMap(
										(g) => g.transcripts,
									),
								);
								return (
									<div
										className={cn(
											"overflow-hidden rounded-lg border bg-card/50 backdrop-blur-sm",
											meetingsStuck > 0 &&
												STALLED_GROUP_BORDER,
										)}
									>
										<button
											type="button"
											onClick={() =>
												toggleGroup("meetings-top")
											}
											className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted/40"
										>
											<div
												className={cn(
													"shrink-0 rounded-lg bg-gradient-to-br p-2.5",
													contextTypeConfig
														.MEETING_TRANSCRIPT
														.gradient,
												)}
											>
												<MicIcon className="size-5 text-white" />
											</div>
											<div className="min-w-0 flex-1">
												<div className="flex items-center gap-2">
													<h3 className="truncate font-semibold text-sm">
														Meeting Transcripts
													</h3>
													<Badge
														variant="outline"
														className="shrink-0 border-foreground/20 text-xs"
													>
														{
															transcriptGroups.length
														}{" "}
														meeting
														{transcriptGroups.length !==
														1
															? "s"
															: ""}{" "}
														· {totalTranscripts}{" "}
														transcript
														{totalTranscripts !== 1
															? "s"
															: ""}
													</Badge>
													{renderGroupStuckBadge(
														meetingsStuck,
													)}
												</div>
												<p className="mt-1 text-muted-foreground text-xs">
													{provenanceLabel}
												</p>
											</div>
											<ChevronDownIcon
												className={cn(
													"size-4 shrink-0 text-muted-foreground transition-transform",
													isMeetingsExpanded &&
														"rotate-180",
												)}
											/>
										</button>

										{isMeetingsExpanded && (
											<div className="max-h-[32rem] overflow-y-auto border-t">
												{transcriptGroups.map(
													(group) => {
														const isSubExpanded =
															expandedGroups.has(
																group.key,
															);
														const latestDate = (
															group.transcripts[0]
																?.metadata as {
																meetingDate?: string;
															}
														)?.meetingDate;
														const meetingStuck =
															stalledCountIn(
																group.transcripts,
															);

														return (
															<div
																key={group.key}
																className="border-t first:border-t-0"
															>
																<button
																	type="button"
																	onClick={() =>
																		toggleGroup(
																			group.key,
																		)
																	}
																	className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/30"
																>
																	<div className="min-w-0 flex-1">
																		<div className="flex items-center gap-2">
																			<p className="text-sm font-medium truncate">
																				{
																					group.subject
																				}
																			</p>
																			{renderGroupStuckBadge(
																				meetingStuck,
																			)}
																		</div>
																		<div className="mt-0.5 flex items-center gap-2 text-muted-foreground text-xs">
																			<span>
																				{
																					group
																						.transcripts
																						.length
																				}{" "}
																				transcript
																				{group
																					.transcripts
																					.length !==
																				1
																					? "s"
																					: ""}
																			</span>
																			{group.transcripts.some(
																				isUploadedTranscript,
																			) && (
																				<span>
																					·
																					Uploaded
																					file
																				</span>
																			)}
																			{group.transcripts.some(
																				isOneDriveTranscript,
																			) && (
																				<span>
																					·
																					OneDrive
																				</span>
																			)}
																			{group.transcripts.some(
																				isSharePointTranscript,
																			) && (
																				<span>
																					·
																					SharePoint
																				</span>
																			)}
																			{latestDate && (
																				<span>
																					·{" "}
																					{new Date(
																						latestDate,
																					).toLocaleDateString(
																						undefined,
																						{
																							month: "short",
																							day: "numeric",
																							year: "numeric",
																						},
																					)}
																				</span>
																			)}
																		</div>
																	</div>
																	<ChevronDownIcon
																		className={cn(
																			"size-3.5 shrink-0 text-muted-foreground transition-transform",
																			isSubExpanded &&
																				"rotate-180",
																		)}
																	/>
																</button>

																{isSubExpanded && (
																	<div className="border-t bg-muted/10">
																		{group.transcripts.map(
																			(
																				context,
																			) => {
																				const meta =
																					(context.metadata ??
																						{}) as {
																						meetingDate?: string;
																						speakerNames?: string[];
																						wasSummarized?: boolean;
																					};
																				const extractionStatus =
																					resolveExtractionStatus(
																						context as {
																							extractionStatus?: string;
																							extractionError?:
																								| string
																								| null;
																							contentPreview?:
																								| string
																								| null;
																						},
																					);
																				const ExtractionIcon =
																					extractionStatus.icon;
																				const meetingDate =
																					meta.meetingDate
																						? new Date(
																								meta.meetingDate,
																							).toLocaleDateString(
																								undefined,
																								{
																									weekday:
																										"short",
																									month: "short",
																									day: "numeric",
																									year: "numeric",
																								},
																							)
																						: "Unknown date";

																				return (
																					<div
																						key={
																							context.id
																						}
																						data-context-id={
																							context.id
																						}
																						tabIndex={
																							-1
																						}
																						className={cn(
																							"group/item flex items-center gap-3 border-t first:border-t-0 px-6 py-2.5 transition-colors hover:bg-muted/30",
																							stalledIds.has(
																								context.id,
																							) &&
																								STALLED_ROW_OUTLINE,
																						)}
																					>
																						<div className="min-w-0 flex-1">
																							<p className="text-xs font-medium">
																								{
																									meetingDate
																								}
																							</p>
																							<ContextSourceMetaLine
																								sourceType={
																									context.sourceType
																								}
																								aiInstructions={
																									context.aiInstructions
																								}
																							/>
																							<div className="mt-0.5 flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
																								<span
																									className={cn(
																										"flex items-center gap-1",
																										extractionStatus.color,
																									)}
																								>
																									<ExtractionIcon
																										className={cn(
																											"size-3",
																											(
																												context as {
																													extractionStatus?: string;
																												}
																											)
																												.extractionStatus ===
																												"EXTRACTING" &&
																												"animate-spin",
																										)}
																									/>
																									{
																										extractionStatus.label
																									}
																								</span>
																								{context.embeddedAt && (
																									<span className="flex items-center gap-1 text-success">
																										<CheckCircleIcon className="size-3" />
																										Embedded
																									</span>
																								)}
																								{meta.speakerNames &&
																									meta
																										.speakerNames
																										.length >
																										0 && (
																										<span>
																											{
																												meta
																													.speakerNames
																													.length
																											}{" "}
																											participant
																											{meta
																												.speakerNames
																												.length !==
																											1
																												? "s"
																												: ""}
																										</span>
																									)}
																								{meta.wasSummarized && (
																									<span className="text-primary">
																										Summarized
																									</span>
																								)}
																								{renderDuplicateBadge(
																									context,
																								)}
																							</div>
																							{renderStalledMarker(
																								context.id,
																								meetingDate,
																							)}
																						</div>
																						<div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/item:opacity-100">
																							<DropdownMenu>
																								<Tooltip>
																									<TooltipTrigger
																										asChild
																									>
																										<DropdownMenuTrigger
																											asChild
																										>
																											<Button
																												variant="ghost"
																												size="icon"
																												aria-label="More options"
																												className="size-7 bg-card/50 backdrop-blur-sm"
																												onClick={(
																													e,
																												) =>
																													e.stopPropagation()
																												}
																											>
																												<MoreVerticalIcon
																													strokeWidth={
																														2.5
																													}
																													className="size-3.5"
																												/>
																											</Button>
																										</DropdownMenuTrigger>
																									</TooltipTrigger>
																									<TooltipContent>
																										{t(
																											"contextActions",
																										)}
																									</TooltipContent>
																								</Tooltip>
																								<DropdownMenuContent align="end">
																									<DropdownMenuItem
																										asChild
																									>
																										<Link
																											href={`${projectBasePath}/contexts/${context.id}`}
																											onClick={(
																												e,
																											) =>
																												e.stopPropagation()
																											}
																											data-testid={`transcript-view-${context.id}`}
																										>
																											<EyeIcon className="mr-2 size-4" />
																											View
																										</Link>
																									</DropdownMenuItem>
																									{renderDownloadMenuItem(
																										context as unknown as RowContext,
																									)}
																									<DestructiveTooltip
																										copy={
																											t.raw(
																												"deleteTranscriptContext",
																											) as {
																												label: string;
																												warning: string;
																											}
																										}
																									>
																										<DropdownMenuItem
																											className="text-destructive focus:text-destructive"
																											onClick={(
																												e,
																											) => {
																												e.stopPropagation();
																												deleteMutation.mutate(
																													{
																														id: context.id,
																													},
																												);
																											}}
																											disabled={
																												deleteMutation.isPending
																											}
																										>
																											<TrashIcon className="mr-2 size-4" />
																											{deleteMutation.isPending
																												? "Deleting..."
																												: "Delete"}
																										</DropdownMenuItem>
																									</DestructiveTooltip>
																								</DropdownMenuContent>
																							</DropdownMenu>
																						</div>
																					</div>
																				);
																			},
																		)}
																	</div>
																)}
															</div>
														);
													},
												)}
											</div>
										)}
									</div>
								);
							})()}

						{/* Meeting Transcripts empty state (FR-5 / D6 / AC4)
							    — replaces ONLY the meetings group when no
							    transcripts exist; deep-links to the project Teams
							    meeting-sync settings. */}
						{transcriptGroups.length === 0 && (
							<div
								className="flex flex-col items-start gap-3 rounded-lg border border-border bg-card p-6"
								data-testid="meeting-transcripts-empty"
							>
								<div className="flex items-center gap-3">
									<div className="shrink-0 rounded-md border border-border bg-muted p-2 text-muted-foreground">
										<MicIcon
											className="size-5"
											aria-hidden="true"
										/>
									</div>
									<h3 className="font-semibold text-sm">
										Meeting Transcripts
									</h3>
								</div>
								<p className="text-muted-foreground text-sm">
									No meeting transcripts yet. Link a Microsoft
									Teams meeting to this project to start
									syncing transcripts.
								</p>
								<Button
									asChild
									variant="default"
									className="mt-1"
								>
									<Link
										href={`${projectBasePath}?tab=settings`}
										data-testid="meeting-transcripts-empty-cta"
									>
										Link a Teams meeting
									</Link>
								</Button>
							</div>
						)}

						{/* Teams chats group */}
						{teamsGroup && (
							<div
								className={cn(
									"overflow-hidden rounded-lg border bg-card/50 backdrop-blur-sm",
									stalledCountIn(teamsGroup) > 0 &&
										STALLED_GROUP_BORDER,
								)}
							>
								<button
									type="button"
									onClick={() => toggleGroup("teams-chats")}
									className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted/40"
								>
									<div className="shrink-0 rounded-lg bg-gradient-to-br from-[#464EB8] to-[#6264A7] p-2.5">
										<MicrosoftTeamsIcon className="size-5 text-white" />
									</div>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<h3 className="truncate font-semibold text-sm">
												Teams Chats
											</h3>
											<Badge
												variant="outline"
												className="shrink-0 border-foreground/20 text-xs"
											>
												{teamsGroup.length} chat
												{teamsGroup.length !== 1
													? "s"
													: ""}
											</Badge>
											{renderGroupStuckBadge(
												stalledCountIn(teamsGroup),
											)}
										</div>
										<p className="mt-1 text-muted-foreground text-xs">
											Synced from Microsoft Teams
										</p>
									</div>
									<ChevronDownIcon
										className={cn(
											"size-4 shrink-0 text-muted-foreground transition-transform",
											expandedGroups.has("teams-chats") &&
												"rotate-180",
										)}
									/>
								</button>

								{expandedGroups.has("teams-chats") && (
									<div className="max-h-96 overflow-y-auto border-t">
										{teamsGroup.map((context) => {
											const meta = (context.metadata ??
												{}) as {
												chatTopic?: string;
												title?: string;
												chatType?: string;
												channelName?: string;
												teamName?: string;
												memberCount?: number;
											};
											const chatTitle =
												meta.chatTopic ||
												meta.title ||
												(meta.chatType === "channel" &&
												meta.channelName
													? `#${meta.channelName}`
													: "Teams Chat");

											// Per-viewer (Fizzy #2450): undefined while the
											// probe is loading/errored, or when the
											// viewer's Microsoft account isn't connected at
											// all (`connected: false`) — none of those states
											// render anything extra here, on purpose.
											const accessEntry =
												teamsAccessByContextId.get(
													context.id,
												);
											const notReadableByViewer =
												accessEntry?.readable === false;

											return (
												<div
													key={context.id}
													data-context-id={context.id}
													tabIndex={-1}
													className={cn(
														"group/item flex items-center gap-3 border-t first:border-t-0 px-4 py-3 transition-colors hover:bg-muted/30",
														stalledIds.has(
															context.id,
														) &&
															STALLED_ROW_OUTLINE,
													)}
												>
													<div className="min-w-0 flex-1">
														<p className="text-sm font-medium truncate">
															{chatTitle}
														</p>
														<ContextSourceMetaLine
															sourceType={
																context.sourceType
															}
															aiInstructions={
																context.aiInstructions
															}
														/>
														<div className="mt-1 flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
															<span>
																{formatDistanceToNow(
																	new Date(
																		context.createdAt,
																	),
																	{
																		addSuffix: true,
																	},
																)}
															</span>
															{meta.teamName && (
																<span>
																	{
																		meta.teamName
																	}
																</span>
															)}
															{context.embeddedAt && (
																<span className="flex items-center gap-1 text-success">
																	<CheckCircleIcon className="size-3" />
																	Embedded
																</span>
															)}
															{notReadableByViewer && (
																<Tooltip>
																	<TooltipTrigger
																		asChild
																	>
																		<button
																			type="button"
																			className="flex items-center gap-1 text-highlight focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring rounded-sm"
																			data-testid="teams-context-not-readable"
																			aria-label="Not readable by you"
																		>
																			<LockIcon className="size-3.5" />
																			Not
																			readable
																			by
																			you
																		</button>
																	</TooltipTrigger>
																	<TooltipContent surface="popover">
																		<p>
																			{
																				"Your Microsoft account can't read this chat, so it won't be used as context for you. People with access still see it."
																			}
																		</p>
																		{accessEntry?.error && (
																			<p className="mt-1 text-muted-foreground">
																				{
																					accessEntry.error
																				}
																			</p>
																		)}
																	</TooltipContent>
																</Tooltip>
															)}
															{renderDuplicateBadge(
																context,
															)}
														</div>
														{renderStalledMarker(
															context.id,
															chatTitle,
														)}
													</div>
													<div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/item:opacity-100">
														<DropdownMenu>
															<Tooltip>
																<TooltipTrigger
																	asChild
																>
																	<DropdownMenuTrigger
																		asChild
																	>
																		<Button
																			variant="ghost"
																			size="icon"
																			aria-label="More options"
																			className="size-7 bg-card/50 backdrop-blur-sm"
																			onClick={(
																				e,
																			) =>
																				e.stopPropagation()
																			}
																		>
																			<MoreVerticalIcon
																				strokeWidth={
																					2.5
																				}
																				className="size-3.5"
																			/>
																		</Button>
																	</DropdownMenuTrigger>
																</TooltipTrigger>
																<TooltipContent>
																	{t(
																		"contextActions",
																	)}
																</TooltipContent>
															</Tooltip>
															<DropdownMenuContent align="end">
																{renderDownloadMenuItem(
																	context as unknown as RowContext,
																)}
																<DestructiveTooltip
																	copy={
																		t.raw(
																			"deleteTeamsContext",
																		) as {
																			label: string;
																			warning: string;
																		}
																	}
																>
																	<DropdownMenuItem
																		className="text-destructive focus:text-destructive"
																		onClick={(
																			e,
																		) => {
																			e.stopPropagation();
																			deleteMutation.mutate(
																				{
																					id: context.id,
																				},
																			);
																		}}
																		disabled={
																			deleteMutation.isPending
																		}
																	>
																		<TrashIcon className="mr-2 size-4" />
																		{deleteMutation.isPending
																			? "Deleting..."
																			: "Delete"}
																	</DropdownMenuItem>
																</DestructiveTooltip>
															</DropdownMenuContent>
														</DropdownMenu>
													</div>
												</div>
											);
										})}
									</div>
								)}
							</div>
						)}

						{/* Notion documents group */}
						{notionGroup && (
							<div
								className={cn(
									"overflow-hidden rounded-lg border bg-card/50 backdrop-blur-sm",
									stalledCountIn(notionGroup) > 0 &&
										STALLED_GROUP_BORDER,
								)}
							>
								<button
									type="button"
									onClick={() =>
										toggleGroup("notion-documents")
									}
									className="flex w-full items-center gap-3 p-4 text-left transition-colors hover:bg-muted/40"
								>
									<div className="shrink-0 rounded-lg bg-gradient-to-br from-stone-500 to-stone-700 p-2.5">
										<NotionIcon className="size-5 text-white" />
									</div>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<h3 className="truncate font-semibold text-sm">
												Notion Documents
											</h3>
											<Badge
												variant="outline"
												className="shrink-0 border-foreground/20 text-xs"
											>
												{notionGroup.length} page
												{notionGroup.length !== 1
													? "s"
													: ""}
											</Badge>
											{renderGroupStuckBadge(
												stalledCountIn(notionGroup),
											)}
										</div>
										<p className="mt-1 text-muted-foreground text-xs">
											Imported from Notion workspace
										</p>
									</div>
									<ChevronDownIcon
										className={cn(
											"size-4 shrink-0 text-muted-foreground transition-transform",
											expandedGroups.has(
												"notion-documents",
											) && "rotate-180",
										)}
									/>
								</button>

								{expandedGroups.has("notion-documents") && (
									<div className="max-h-96 overflow-y-auto border-t">
										{notionGroup.map((context) => {
											const meta = (context.metadata ??
												{}) as {
												sourceTitle?: string;
												sourceUrl?: string;
											};
											const contextTitle =
												meta.sourceTitle ||
												context.sourceTitle ||
												"Untitled";

											return (
												<div
													key={context.id}
													data-context-id={context.id}
													tabIndex={-1}
													className={cn(
														"group/item flex items-center gap-3 border-t first:border-t-0 px-4 py-3 transition-colors hover:bg-muted/30",
														stalledIds.has(
															context.id,
														) &&
															STALLED_ROW_OUTLINE,
													)}
												>
													<div className="min-w-0 flex-1">
														<p className="text-sm font-medium truncate">
															{contextTitle}
														</p>
														<ContextSourceMetaLine
															sourceType={
																context.sourceType
															}
															aiInstructions={
																context.aiInstructions
															}
														/>
														<div className="mt-1 flex flex-wrap items-center gap-3 text-muted-foreground text-xs">
															<span>
																{formatDistanceToNow(
																	new Date(
																		context.createdAt,
																	),
																	{
																		addSuffix: true,
																	},
																)}
															</span>
															<span>
																{context.extractionStatus ===
																"FAILED"
																	? "Failed"
																	: context.extractionStatus ===
																			"COMPLETED"
																		? "Ready"
																		: "Processing"}
															</span>
															{context.extractionStatus ===
																"FAILED" && (
																<span className="text-destructive">
																	{
																		context.extractionError
																	}
																</span>
															)}
															{context.embeddedAt && (
																<span className="flex items-center gap-1 text-success">
																	<CheckCircleIcon className="size-3" />
																	Embedded
																</span>
															)}
															{meta.sourceUrl && (
																<a
																	href={
																		meta.sourceUrl
																	}
																	target="_blank"
																	rel="noopener noreferrer"
																	className="flex items-center gap-1 text-primary hover:underline"
																	onClick={(
																		e,
																	) =>
																		e.stopPropagation()
																	}
																>
																	<ExternalLinkIcon className="size-3" />
																	Open in
																	Notion
																</a>
															)}
															{renderDuplicateBadge(
																context,
															)}
														</div>
														{renderStalledMarker(
															context.id,
															contextTitle,
														)}
													</div>
													<div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/item:opacity-100">
														<DropdownMenu>
															<Tooltip>
																<TooltipTrigger
																	asChild
																>
																	<DropdownMenuTrigger
																		asChild
																	>
																		<Button
																			variant="ghost"
																			size="icon"
																			aria-label="More options"
																			className="size-7 bg-card/50 backdrop-blur-sm"
																			onClick={(
																				e,
																			) =>
																				e.stopPropagation()
																			}
																		>
																			<MoreVerticalIcon
																				strokeWidth={
																					2.5
																				}
																				className="size-3.5"
																			/>
																		</Button>
																	</DropdownMenuTrigger>
																</TooltipTrigger>
																<TooltipContent>
																	{t(
																		"contextActions",
																	)}
																</TooltipContent>
															</Tooltip>
															<DropdownMenuContent align="end">
																{renderDownloadMenuItem(
																	context as unknown as RowContext,
																)}
																<DestructiveTooltip
																	copy={
																		t.raw(
																			"deleteNotionContext",
																		) as {
																			label: string;
																			warning: string;
																		}
																	}
																>
																	<DropdownMenuItem
																		className="text-destructive focus:text-destructive"
																		onClick={(
																			e,
																		) => {
																			e.stopPropagation();
																			deleteMutation.mutate(
																				{
																					id: context.id,
																				},
																			);
																		}}
																		disabled={
																			deleteMutation.isPending
																		}
																	>
																		<TrashIcon className="mr-2 size-4" />
																		{deleteMutation.isPending
																			? "Deleting..."
																			: "Delete"}
																	</DropdownMenuItem>
																</DestructiveTooltip>
															</DropdownMenuContent>
														</DropdownMenu>
													</div>
												</div>
											);
										})}
									</div>
								)}
							</div>
						)}
					</div>

					{/* Living Memory (Fizzy #2620): files a connected agent
					    pushed from a working tree, one collapsible section per
					    folder, plus the repository-sync entry point / status
					    (Fizzy #2657). Rows without a sourcePath stay in the
					    grid below. Shown whenever there is either a synced
					    file or something the sync status can say (a
					    configuration, or a configurer's "Sync from
					    repository" offer). */}
					{showLivingMemorySection && (
						<LivingMemorySection {...livingMemoryProps}>
							{livingMemoryFolders.map((folder, folderIndex) => {
								const slug = livingMemoryFolderSlug(
									folder.path,
								);
								const isCollapsed = collapsedFolders.has(
									folder.path,
								);
								const label =
									folder.path === ""
										? tLivingMemory("rootFolder")
										: folder.path;
								const panelId = `${livingMemoryId}-folder-${folderIndex}`;
								const folderStuck = stalledCountIn(
									folder.files.map((file) => file.context),
								);
								return (
									<div
										key={folder.path}
										className={cn(
											"overflow-hidden rounded-lg border bg-card/50 backdrop-blur-sm",
											folderStuck > 0 &&
												STALLED_GROUP_BORDER,
										)}
										data-testid={`context-folder-${slug}`}
										data-folder-path={folder.path}
									>
										<div className="flex items-center gap-1 pr-2">
											<h4 className="min-w-0 flex-1">
												<button
													type="button"
													onClick={() =>
														toggleFolder(
															folder.path,
														)
													}
													aria-expanded={!isCollapsed}
													aria-controls={
														isCollapsed
															? undefined
															: panelId
													}
													className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/40"
												>
													<FolderIcon
														className="size-4 shrink-0 text-muted-foreground"
														aria-hidden="true"
													/>
													<span
														className={cn(
															"min-w-0 flex-1 truncate font-medium text-sm",
															folder.path !==
																"" &&
																"font-mono",
														)}
														title={label}
													>
														{label}
													</span>
													<Badge
														variant="outline"
														className="shrink-0 border-foreground/20 text-xs"
													>
														{tLivingMemory(
															"fileCount",
															{
																count: folder
																	.files
																	.length,
															},
														)}
													</Badge>
													{leftOut.byFolder.has(
														folder.path,
													) ? (
														<Badge
															variant="outline"
															className="shrink-0 border-dashed text-muted-foreground text-xs"
														>
															{tLivingMemory(
																"repositorySync.exclusions.listTitle",
																{
																	count:
																		leftOut.byFolder.get(
																			folder.path,
																		)
																			?.length ??
																		0,
																},
															)}
														</Badge>
													) : null}
													{renderGroupStuckBadge(
														folderStuck,
													)}
													<ChevronDownIcon
														className={cn(
															"size-4 shrink-0 text-muted-foreground transition-transform",
															!isCollapsed &&
																"rotate-180",
														)}
														aria-hidden="true"
													/>
												</button>
											</h4>
											<RemoveLivingMemoryFolder
												projectId={projectId}
												organizationId={organizationId}
												folderPath={folder.path}
												fileCount={syncedFileCountUnder(
													livingMemoryFolders,
													folder.path,
												)}
												repositorySyncConnected={Boolean(
													repositorySyncState?.configured,
												)}
												onRemoved={
													onRepositorySyncChanged
												}
											/>
										</div>
										{!isCollapsed && (
											<div
												id={panelId}
												className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t p-4 sm:grid-cols-2"
											>
												{folder.files.map(
													(file, index) =>
														renderContextCard(
															file.context,
															index,
															{
																name: file.name,
																path: file.path,
															},
														),
												)}
												{(
													leftOut.byFolder.get(
														folder.path,
													) ?? []
												).map(renderLeftOutRow)}
											</div>
										)}
									</div>
								);
							})}
							{leftOut.elsewhere.length > 0 ? (
								<div
									className="overflow-hidden rounded-xl border border-dashed bg-card/50"
									data-testid="context-left-out-group"
								>
									<h4 className="flex items-center gap-3 px-4 py-3 font-medium text-muted-foreground text-sm">
										<EyeOffIcon
											className="size-4 shrink-0"
											aria-hidden="true"
										/>
										{tLivingMemory(
											"repositorySync.exclusions.listTitle",
											{ count: leftOut.elsewhere.length },
										)}
									</h4>
									<div className="grid grid-cols-[minmax(0,1fr)] gap-4 border-t p-4 sm:grid-cols-2">
										{leftOut.elsewhere.map(
											renderLeftOutRow,
										)}
									</div>
								</div>
							) : null}
						</LivingMemorySection>
					)}

					{/* Other context items */}
					{/* `grid-cols-[minmax(0,1fr)]` caps the single-column mobile
					    layout so a card with a long unbroken title (e.g. a raw
					    URL) can't grow the column past the container; `sm:grid-cols-2`
					    already uses `minmax(0,1fr)` columns above the breakpoint. */}
					<div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2">
						{otherContexts.map((context, index) =>
							renderContextCard(context, index),
						)}
					</div>
				</div>
			)}

			{/* Remove-duplicates confirmation (Fizzy #2619). */}
			<AlertDialog
				open={confirmRemoveDuplicatesOpen}
				onOpenChange={setConfirmRemoveDuplicatesOpen}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							{tDuplicates("confirmTitle", {
								count: duplicateContextIds.length,
							})}
						</AlertDialogTitle>
						<AlertDialogDescription>
							{tDuplicates("confirmDescription", {
								count: duplicateContextIds.length,
							})}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{renderDuplicatesList()}
					<AlertDialogFooter>
						<AlertDialogCancel>
							{tDuplicates("cancel")}
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() =>
								removeDuplicates.mutate(duplicateContextIds)
							}
							disabled={
								removeDuplicates.isPending ||
								duplicateContextIds.length === 0
							}
							data-testid="context-duplicates-confirm"
						>
							{tDuplicates("confirmAction")}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>

			{/* Context uploader dialog */}
			<ContextUploaderDialog
				projectId={projectId}
				open={uploaderOpen}
				onOpenChange={setUploaderOpen}
			/>

			{/* Source details dialog (#1888) — ONE instance outside every
			    Radix menu tree; row menus flip `detailsTarget` to open it. */}
			<ContextSourceDetailsDialog
				open={detailsTarget !== null}
				onOpenChange={(open) => {
					if (!open) {
						setDetailsTarget(null);
					}
				}}
				projectId={projectId}
				contextId={detailsTarget?.contextId ?? ""}
				sourceName={detailsTarget?.sourceName}
				initialSourceType={detailsTarget?.initialSourceType ?? null}
				initialAiInstructions={
					detailsTarget?.initialAiInstructions ?? null
				}
				initialMetadataUpdatedAt={
					detailsTarget?.initialMetadataUpdatedAt ?? null
				}
				initialMetadataUpdatedByUserId={
					detailsTarget?.initialMetadataUpdatedByUserId ?? null
				}
			/>
		</div>
	);
}
