"use client";

/**
 * A project's connected OneDrive transcript folders (Fizzy #3507): where each
 * import stands, why a file was skipped, and the reconnect and disconnect
 * actions. Shown in the meeting settings card, which Settings → Knowledge,
 * the Meeting Digest and the Context tab all open, so the folders are managed
 * from the same place everywhere.
 *
 * Each folder also has a switch for its MP4 recordings (Fizzy #3634), which
 * are transcribed with the organization's AI provider when it is on.
 */

import { useConfirmationAlert } from "@saas/shared/components/ConfirmationAlertProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Label } from "@ui/components/label";
import { Progress } from "@ui/components/progress";
import { Switch } from "@ui/components/switch";
import { formatDistanceToNow } from "date-fns";
import {
	AlertTriangleIcon,
	ExternalLinkIcon,
	FolderIcon,
	PlusIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConnectTranscriptFolderDialog } from "./ConnectTranscriptFolderDialog";

const POLL_WHILE_IMPORTING_MS = 5_000;
/**
 * A scheduled read can find new files or a stopped connection at any time, so
 * connected folders are read again slowly even when nothing is importing.
 */
const POLL_WHILE_CONNECTED_MS = 60_000;

export interface TranscriptFolderRow {
	id: string;
	driveId: string;
	itemId: string;
	name: string;
	webUrl: string | null;
	connectedByName: string | null;
	lastSyncAt: string | Date | null;
	lastSyncError: string | null;
	discoveryComplete: boolean;
	/** Whether this folder's MP4 recordings are transcribed. */
	transcribeRecordings: boolean;
	counts: {
		discovered: number;
		imported: number;
		skipped: number;
		failed: number;
		/** The failed files a reconnect tries again. */
		uncopied: number;
		inProgress: number;
		/** The folder's MP4 recordings, whatever became of them. */
		recordings: number;
	};
	problems: Array<{ name: string; status: string; reason: string | null }>;
}

/** Still finding files, or still importing them. */
export function isFolderImporting(folder: TranscriptFolderRow): boolean {
	return !folder.discoveryComplete || folder.counts.inProgress > 0;
}

/** The project's folders, read again while any of them is importing. */
export function useTranscriptFolders({
	projectId,
	organizationId,
}: {
	projectId: string;
	organizationId: string | null;
}) {
	const { data, isLoading } = useQuery({
		...orpc.projects.meetingTranscriptSync.listFolders.queryOptions({
			input: { projectId, organizationId },
		}),
		refetchInterval: (query) => {
			const folders = (query.state.data?.folders ??
				[]) as unknown as TranscriptFolderRow[];
			if (folders.some(isFolderImporting)) {
				return POLL_WHILE_IMPORTING_MS;
			}
			return folders.length > 0 ? POLL_WHILE_CONNECTED_MS : false;
		},
	});
	return {
		folders: (data?.folders ?? []) as unknown as TranscriptFolderRow[],
		isLoading,
	};
}

/** "12 found" while discovery is still going: the total is not final yet. */
export function describeFolderCounts(folder: TranscriptFolderRow): string {
	const { discovered, imported, skipped, failed, inProgress } = folder.counts;
	const found = folder.discoveryComplete
		? `${discovered} file${discovered === 1 ? "" : "s"}`
		: `${discovered} found so far`;
	return [
		found,
		`${imported} imported`,
		...(inProgress > 0 ? [`${inProgress} in progress`] : []),
		...(skipped > 0 ? [`${skipped} skipped`] : []),
		...(failed > 0 ? [`${failed} failed`] : []),
	].join(" · ");
}

/** How many recordings will be transcribed; nothing when none will be. */
export function describeRecordings(folder: TranscriptFolderRow): string | null {
	const { recordings } = folder.counts;
	if (!folder.transcribeRecordings || recordings === 0) {
		return null;
	}
	return `${recordings === 1 ? "1 recording" : `${recordings} recordings`} found. Transcripts will be generated from these MP4 files.`;
}

function FolderRow({
	folder,
	canEdit,
	onReconnect,
	onDisconnect,
	onSetRecordings,
}: {
	folder: TranscriptFolderRow;
	canEdit: boolean;
	onReconnect: (folder: TranscriptFolderRow) => void;
	onDisconnect: (folder: TranscriptFolderRow) => void;
	onSetRecordings: (
		folder: TranscriptFolderRow,
		enabled: boolean,
	) => Promise<void>;
}) {
	const [savingRecordings, setSavingRecordings] = useState(false);
	const recordingsLine = describeRecordings(folder);
	const recordingsSwitchId = `transcribe-recordings-${folder.id}`;
	const { discovered, imported, skipped, failed, uncopied } = folder.counts;
	const settled = imported + skipped + failed;
	const empty = folder.discoveryComplete && discovered === 0;
	// A stopped folder already offers the reconnect with its reason.
	const offerRetry = canEdit && uncopied > 0 && !folder.lastSyncError;

	return (
		<li className="space-y-2 p-3">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<FolderIcon
						aria-hidden="true"
						className="size-4 shrink-0 text-muted-foreground"
					/>
					<p className="truncate font-medium text-sm">
						{folder.name}
					</p>
					{folder.webUrl && (
						<a
							href={folder.webUrl}
							target="_blank"
							rel="noopener noreferrer"
							aria-label={`Open ${folder.name} in Microsoft 365`}
							className="text-muted-foreground hover:text-foreground"
						>
							<ExternalLinkIcon
								aria-hidden="true"
								className="size-3.5"
							/>
						</a>
					)}
				</div>
				{canEdit && (
					<Button
						variant="ghost"
						size="sm"
						onClick={() => onDisconnect(folder)}
					>
						Disconnect
					</Button>
				)}
			</div>

			{folder.lastSyncError && (
				<div
					role="alert"
					className="flex flex-wrap items-start gap-2 rounded border border-highlight/50 bg-highlight/10 px-3 py-2 text-sm"
				>
					<AlertTriangleIcon
						aria-hidden="true"
						className="mt-0.5 size-4 shrink-0 text-highlight"
					/>
					<p className="min-w-0 grow">{folder.lastSyncError}</p>
					{canEdit && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => onReconnect(folder)}
						>
							Reconnect
						</Button>
					)}
				</div>
			)}

			{empty ? (
				<p className="text-muted-foreground text-sm">
					No files in this folder yet. Supported transcripts added to
					it are imported automatically.
				</p>
			) : (
				<div className="space-y-1">
					<p className="text-muted-foreground text-sm">
						{describeFolderCounts(folder)}
					</p>
					{isFolderImporting(folder) && discovered > 0 && (
						<Progress
							value={(settled / discovered) * 100}
							aria-label={`Imported ${settled} of ${discovered}${folder.discoveryComplete ? "" : " found so far"}`}
						/>
					)}
				</div>
			)}

			{recordingsLine && (
				<p className="text-muted-foreground text-sm">
					{recordingsLine}
				</p>
			)}

			{canEdit && (
				<div className="flex items-center gap-2">
					<Switch
						id={recordingsSwitchId}
						checked={folder.transcribeRecordings}
						disabled={savingRecordings}
						onCheckedChange={async (enabled) => {
							setSavingRecordings(true);
							try {
								await onSetRecordings(folder, enabled);
							} finally {
								setSavingRecordings(false);
							}
						}}
					/>
					<Label htmlFor={recordingsSwitchId} className="font-normal">
						Transcribe MP4 recordings
					</Label>
				</div>
			)}

			{folder.problems.length > 0 && (
				<ul className="space-y-0.5 text-muted-foreground text-xs">
					{folder.problems.map((problem) => (
						<li key={`${problem.name}-${problem.status}`}>
							{problem.name}: {problem.reason ?? "not imported"}
						</li>
					))}
				</ul>
			)}

			{offerRetry && (
				<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
					<p className="min-w-0 grow">
						{uncopied === 1
							? "1 file could not be imported. Reconnect to read this folder as you and try it again."
							: `${uncopied} files could not be imported. Reconnect to read this folder as you and try them again.`}
					</p>
					<Button
						variant="outline"
						size="sm"
						onClick={() => onReconnect(folder)}
					>
						Reconnect
					</Button>
				</div>
			)}

			<p className="text-muted-foreground text-xs">
				{folder.connectedByName
					? `Read as ${folder.connectedByName}`
					: "Read as the person who connected it"}
				{folder.lastSyncAt
					? ` · checked ${formatDistanceToNow(new Date(folder.lastSyncAt), { addSuffix: true })}`
					: ""}
			</p>
		</li>
	);
}

export function TranscriptFolderSettings({
	projectId,
	organizationId,
	canEdit = true,
}: {
	projectId: string;
	organizationId: string | null;
	canEdit?: boolean;
}) {
	const queryClient = useQueryClient();
	const { confirm } = useConfirmationAlert();
	const [pickerOpen, setPickerOpen] = useState(false);
	const { folders, isLoading } = useTranscriptFolders({
		projectId,
		organizationId,
	});

	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: orpc.projects.meetingTranscriptSync.listFolders.key(),
		});

	const reconnect = async (folder: TranscriptFolderRow) => {
		try {
			await orpcClient.projects.meetingTranscriptSync.connectFolders({
				projectId,
				organizationId,
				folders: [
					{
						driveId: folder.driveId,
						itemId: folder.itemId,
						name: folder.name,
						webUrl: folder.webUrl,
					},
				],
			});
			toast.success(`${folder.name} reconnected`);
		} catch (error) {
			toast.error(
				error instanceof Error && error.message
					? error.message
					: `${folder.name} could not be reconnected.`,
			);
		}
		await refresh();
	};

	const setRecordings = async (
		folder: TranscriptFolderRow,
		enabled: boolean,
	) => {
		try {
			await orpcClient.projects.meetingTranscriptSync.setFolderRecordings(
				{
					projectId,
					organizationId,
					folderId: folder.id,
					enabled,
				},
			);
		} catch {
			toast.error(
				`Recording transcription could not be changed for ${folder.name}.`,
			);
		}
		await refresh();
	};

	const disconnect = (folder: TranscriptFolderRow) =>
		confirm({
			title: `Disconnect ${folder.name}?`,
			message:
				"No more files are imported from it. Transcripts already imported stay in the project.",
			confirmLabel: "Disconnect",
			destructive: true,
			onConfirm: async () => {
				try {
					await orpcClient.projects.meetingTranscriptSync.disconnectFolder(
						{
							projectId,
							organizationId,
							folderId: folder.id,
						},
					);
				} catch {
					toast.error(`${folder.name} could not be disconnected.`);
					return;
				}
				await refresh();
			},
		});

	return (
		<div className="space-y-3 border-t p-6">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0">
					<p className="font-medium text-foreground">
						OneDrive and SharePoint transcript folders
					</p>
					<p className="text-muted-foreground text-sm">
						Transcripts in a connected folder are imported, and so
						are new ones added to it.
					</p>
				</div>
				{canEdit && (
					<Button
						variant="outline"
						size="sm"
						onClick={() => setPickerOpen(true)}
					>
						<PlusIcon
							aria-hidden="true"
							className="mr-1.5 size-4"
						/>
						Connect folder
					</Button>
				)}
			</div>

			{folders.length > 0 ? (
				<ul className="divide-y rounded-lg border">
					{folders.map((folder) => (
						<FolderRow
							key={folder.id}
							folder={folder}
							canEdit={canEdit}
							onReconnect={reconnect}
							onDisconnect={disconnect}
							onSetRecordings={setRecordings}
						/>
					))}
				</ul>
			) : (
				!isLoading && (
					<p className="text-muted-foreground text-sm">
						No folders connected.
					</p>
				)
			)}

			{canEdit && (
				<ConnectTranscriptFolderDialog
					projectId={projectId}
					organizationId={organizationId}
					open={pickerOpen}
					onOpenChange={setPickerOpen}
				/>
			)}
		</div>
	);
}
