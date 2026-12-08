import { ONEDRIVE_TRANSCRIPT_PROVIDER } from "@repo/utils";

/**
 * The line under "Meeting Transcripts" in the Context tab: how these transcripts
 * got here. #2170, #1877 and #3507 each add a way in that is not a sync, and
 * calling one "synced" hides the only fact that matters about it.
 */
export function transcriptProvenanceLabel(counts: {
	total: number;
	imported: number;
	uploaded: number;
	/** Imported from a connected OneDrive folder (#3507). */
	fromOneDrive?: number;
	/** Imported from a connected SharePoint folder (#3507). */
	fromSharePoint?: number;
}): string {
	const { total, imported, uploaded } = counts;
	const fromOneDrive = counts.fromOneDrive ?? 0;
	const fromSharePoint = counts.fromSharePoint ?? 0;
	if (uploaded === total && total > 0) {
		return "Uploaded as files";
	}
	if (fromOneDrive === total && total > 0) {
		return "Imported from OneDrive folders";
	}
	if (fromSharePoint === total && total > 0) {
		return "Imported from SharePoint folders";
	}
	if (imported === total && total > 0) {
		return "Added from a personal calendar";
	}

	const synced = total - imported - uploaded - fromOneDrive - fromSharePoint;
	return [
		...(synced > 0 ||
		imported + uploaded + fromOneDrive + fromSharePoint === 0
			? ["Synced from Microsoft Teams"]
			: []),
		...(imported > 0 ? [`${imported} added from a personal calendar`] : []),
		...(uploaded > 0 ? [`${uploaded} uploaded as files`] : []),
		...(fromOneDrive > 0
			? [`${fromOneDrive} imported from OneDrive folders`]
			: []),
		...(fromSharePoint > 0
			? [`${fromSharePoint} imported from SharePoint folders`]
			: []),
	].join(" · ");
}

/**
 * Where a transcript imported from a connected folder came from, for its
 * label; null for one that was not. A SharePoint library is read like a
 * OneDrive, so both carry the folder provider, and the drive kind tells them
 * apart. An import from before it was recorded has no drive kind and is shown
 * as OneDrive; a few of those, made from SharePoint between #2260 and this
 * change, are therefore labeled OneDrive.
 */
export function transcriptFolderSource(context: {
	metadata?: unknown;
}): "OneDrive" | "SharePoint" | null {
	const metadata = context.metadata as {
		provider?: string;
		driveProvider?: string;
	} | null;
	if (metadata?.provider !== ONEDRIVE_TRANSCRIPT_PROVIDER) {
		return null;
	}
	return metadata.driveProvider === "sharepoint" ? "SharePoint" : "OneDrive";
}
