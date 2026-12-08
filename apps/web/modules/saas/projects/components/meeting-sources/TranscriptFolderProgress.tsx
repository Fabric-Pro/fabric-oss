"use client";

/**
 * How the OneDrive folder imports are going, in the Meeting Digest and on the
 * Context tab (Fizzy #3507, FR15).
 *
 * A large folder imports in the background, and someone who connected it and
 * moved on should find out where it stands from either page. The totals stay
 * marked as found-so-far until the whole folder has been listed. A folder that
 * stopped says why, since its admins otherwise see only that nothing arrives.
 * One whose import ended with files that could not be copied says how many, to
 * people who can have them tried again. A file that was copied and could not be
 * read is not among them: its own row on the Context tab says why.
 */

import { Loader2Icon } from "lucide-react";
import { useEffect, useRef } from "react";
import {
	isFolderImporting,
	type TranscriptFolderRow,
	useTranscriptFolders,
} from "./TranscriptFolderSettings";

function describeImport(folder: TranscriptFolderRow): string {
	const { discovered, imported, skipped, failed } = folder.counts;
	const settled = imported + skipped + failed;
	return folder.discoveryComplete
		? `${folder.name}: ${settled} of ${discovered} files done`
		: `${folder.name}: ${settled} of ${discovered} found so far done, still looking for more`;
}

function describeUncopied(folder: TranscriptFolderRow): string {
	return folder.counts.uncopied === 1
		? `${folder.name}: 1 file could not be imported. Reconnect the folder to try it again.`
		: `${folder.name}: ${folder.counts.uncopied} files could not be imported. Reconnect the folder to try them again.`;
}

export function TranscriptFolderProgress({
	projectId,
	organizationId,
	onFinished,
	onImported,
	onReview,
}: {
	projectId: string;
	organizationId: string | null;
	/** Called when the last import finishes, so the page can refresh. */
	onFinished?: () => void;
	/**
	 * Called whenever more files have been imported, so a page listing them can
	 * show each as it lands rather than only when a large folder is done.
	 */
	onImported?: () => void;
	/**
	 * Opens the folder settings, where a folder can be reconnected. Left out
	 * for someone who may not.
	 */
	onReview?: () => void;
}) {
	const { folders } = useTranscriptFolders({ projectId, organizationId });
	const importing = folders.filter(isFolderImporting);
	const stopped = folders.filter((folder) => folder.lastSyncError);
	const uncopied = onReview
		? folders.filter(
				(folder) =>
					folder.counts.uncopied > 0 &&
					!folder.lastSyncError &&
					!isFolderImporting(folder),
			)
		: [];
	const attention = [
		...stopped.map((folder) => ({
			id: folder.id,
			text: `${folder.name}: ${folder.lastSyncError}`,
		})),
		...uncopied.map((folder) => ({
			id: folder.id,
			text: describeUncopied(folder),
		})),
	];

	const imported = folders.reduce(
		(sum, folder) => sum + folder.counts.imported,
		0,
	);
	const lastImported = useRef<number | null>(null);
	useEffect(() => {
		if (lastImported.current !== null && imported > lastImported.current) {
			onImported?.();
		}
		lastImported.current = imported;
	}, [imported, onImported]);

	const wasImporting = useRef(false);
	useEffect(() => {
		if (wasImporting.current && importing.length === 0) {
			onFinished?.();
		}
		wasImporting.current = importing.length > 0;
	}, [importing.length, onFinished]);

	if (importing.length === 0 && attention.length === 0) {
		return null;
	}

	return (
		<div className="space-y-1">
			{importing.length > 0 && (
				<output className="flex items-start gap-2 rounded border bg-muted/50 px-3 py-2 text-muted-foreground text-sm">
					<Loader2Icon
						aria-hidden="true"
						className="mt-0.5 size-4 shrink-0 animate-spin"
					/>
					<span>
						Importing from transcript folders.{" "}
						{importing.map(describeImport).join("; ")}.
					</span>
				</output>
			)}
			{attention.map(({ id, text }) => (
				<div
					key={id}
					role="alert"
					className="flex flex-wrap items-center justify-between gap-2 rounded border border-highlight/50 bg-highlight/10 px-3 py-2 text-sm"
				>
					<p>{text}</p>
					{onReview && (
						<button
							type="button"
							className="text-sm underline"
							onClick={onReview}
						>
							Review folders
						</button>
					)}
				</div>
			))}
		</div>
	);
}
