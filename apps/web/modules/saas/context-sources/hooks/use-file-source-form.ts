"use client";

import { resolveContextUploadMime } from "@repo/utils";
import { isValidExcalidrawContent } from "@repo/utils/attachment";
import { useLiveAnnouncer } from "@saas/shared/components/LiveAnnouncer";
import { useQueryClient } from "@tanstack/react-query";
import { type SetStateAction, useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { runSourceBatch } from "../lib/source-batch";
import type {
	ContextSourceAdded,
	ContextSourceSubmitAdapter,
} from "../lib/submit-adapter";

// Per-file upload state shared by project creation and the Context tab.
// Spec ref: 2026-05-23-unified-context-uploader-wizard/spec.md §7.1.
type FileUploadRowStatus =
	| "queued"
	| "uploading"
	| "processing"
	| "completed"
	| "failed";

export type UploadedFileRow = {
	id: string;
	file: File;
	name: string;
	size: number;
	/** What the browser claimed, or the octet-stream placeholder when it claimed nothing. */
	mimeType: string;
	status: FileUploadRowStatus;
	error?: string;
	/** A confirmed PUT in this project, with no acknowledgement of processing. */
	stored?: { projectId: string; contextId: string };
};

interface UseFileSourceFormOptions {
	projectId?: string;
	adapter: ContextSourceSubmitAdapter;
	/** Fires once per file that uploaded and started processing. */
	onSourceAdded?: (added: ContextSourceAdded) => void;
	/** Every queued file landed: close and reset the dialog. */
	onComplete: () => void;
}

/**
 * State and submit for the File tab. The tab body
 * (`FileSourceTabContent`) owns intake — the drop zone, the picker and the
 * gate that decides what may be queued — and writes rows through the setters
 * returned here; this hook uploads what was queued.
 */
export function useFileSourceForm({
	projectId,
	adapter,
	onSourceAdded,
	onComplete,
}: UseFileSourceFormOptions) {
	const queryClient = useQueryClient();

	// A single title applies to the entire batch.
	const [files, setFileRows] = useState<UploadedFileRow[]>([]);
	const [fileTitle, setFileTitle] = useState("");
	const [isDragOver, setIsDragOver] = useState(false);
	// Queue-time refusals insert a row that is *already* failed. A newly
	// inserted node is not an update to a live region, so screen readers stay
	// silent on it — this pre-mounted region is what carries the refusal.
	const { announcement, announce } = useLiveAnnouncer();
	const running = useRef(false);
	const [isBatchUploading, setIsBatchUploading] = useState(false);

	// A drop can land before React commits the loading state. Keep the queue
	// current even when the final upload settles in the same render batch.
	const filesRef = useRef(files);
	const setFiles = useCallback(
		(update: SetStateAction<UploadedFileRow[]>) => {
			const next =
				typeof update === "function"
					? update(filesRef.current)
					: update;
			filesRef.current = next;
			setFileRows(next);
		},
		[],
	);

	const putFile = async (row: UploadedFileRow) => {
		// Excalidraw content pre-check (#1942): advisory; the extractor
		// stores the raw JSON, so reject a malformed file before upload.
		if (row.name.toLowerCase().endsWith(".excalidraw")) {
			const text = await row.file.text();
			if (!isValidExcalidrawContent(text)) {
				throw new Error("The file is not a valid Excalidraw document.");
			}
		}

		// 1. Get signed upload URL
		const { signedUploadUrl, contextId, contentType } =
			await adapter.createUploadUrl({
				filename: row.name,
				mimeType: row.mimeType,
				size: row.size,
				...(fileTitle.trim() ? { title: fileTitle.trim() } : {}),
			});

		// 2. Upload file to storage.
		//
		// Send the type the server resolved rather than the
		// browser's placeholder, so the stored object's
		// Content-Type matches the row the server persisted. Falls
		// back to resolving locally so a new bundle talking to a
		// server that predates the field still stores the right
		// type. #2139.
		const uploadResponse = await fetch(signedUploadUrl, {
			method: "PUT",
			body: row.file,
			headers: {
				"Content-Type":
					contentType ??
					resolveContextUploadMime(row.mimeType, row.name),
			},
		});

		if (!uploadResponse.ok) {
			throw new Error("Failed to upload file to storage");
		}

		return contextId;
	};

	// A failed upload stays on its own row. A processing retry reuses
	// the confirmed storage write instead of uploading the file again.
	const runBatch = async (retryId?: string) => {
		if (running.current) {
			return;
		}
		const queueable = filesRef.current.filter((row) =>
			retryId
				? row.id === retryId &&
					row.status === "failed" &&
					projectId &&
					row.stored?.projectId === projectId
				: row.status === "queued",
		);
		if (queueable.length === 0) {
			toast.error("Please select a file");
			return;
		}

		// Rows the gate already refused. They never enter the fan-out, so they
		// never reach `failCount` — and without counting them here a batch of
		// one refused file plus one good upload closed the dialog and reset the
		// form, destroying a refusal the user may not have read. A refused file
		// keeps its row until the user deals with it, whatever its siblings did.
		const refusedCount = filesRef.current.filter(
			(row) => row.status === "failed" && row.id !== retryId,
		).length;

		running.current = true;
		setIsBatchUploading(true);

		// Per-row counters scoped to this submit. React state can't be read
		// synchronously after `setFiles` because the updates are batched, so
		// we tally success/failure in-closure to drive the final toast +
		// auto-close decision below.
		let successCount = 0;
		let failCount = 0;
		let unconfirmedCount = 0;

		await runSourceBatch(queueable, async (row) => {
			let contextId = retryId ? row.stored?.contextId : undefined;
			try {
				if (!contextId) {
					setFiles((prev) =>
						prev.map((item) =>
							item.id === row.id
								? { ...item, status: "uploading" }
								: item,
						),
					);
					contextId = await putFile(row);
				}
				// Flip to processing while the procedure runs.
				setFiles((prev) =>
					prev.map((r) =>
						r.id === row.id
							? { ...r, status: "processing" as const }
							: r,
					),
				);

				// 3. Trigger file processing
				await adapter.processFile({ contextId });

				setFiles((prev) =>
					prev.map((r) =>
						r.id === row.id
							? {
									...r,
									status: "completed" as const,
									stored: undefined,
									error: undefined,
								}
							: r,
					),
				);

				successCount++;
			} catch (error) {
				const stored =
					projectId && contextId
						? { projectId, contextId }
						: undefined;
				if (stored) {
					unconfirmedCount++;
				}
				const message = stored
					? "File saved. We couldn’t confirm processing. Retry or check its status in Context."
					: error instanceof Error && error.message
						? error.message
						: "Unknown error";
				setFiles((prev) =>
					prev.map((r) =>
						r.id === row.id
							? {
									...r,
									status: "failed" as const,
									stored,
									error: message,
								}
							: r,
					),
				);
				failCount++;
				return;
			}
			// A notification failure cannot turn an accepted start into a retry.
			try {
				onSourceAdded?.({ contextType: "FILE" });
			} catch {
				// Analytics is optional. Continue with the next file.
			}
		}).finally(() => {
			running.current = false;
			setIsBatchUploading(false);
		});

		// Branch on outcome: only auto-close + green toast when every row
		// succeeded. On any failure, keep the dialog open so the user can
		// read inline error messages on the failed rows and either remove
		// + retry them or close manually. Always invalidate the pending list
		// so successful rows surface immediately in the wizard cards (Group 8).
		queryClient.invalidateQueries({ queryKey: adapter.listQueryKey });

		if (unconfirmedCount > 0) {
			toast.warning(
				"Check the files marked for review. Saved files don’t need another upload.",
			);
		} else if (failCount === 0 && refusedCount === 0) {
			toast.success(
				retryId
					? "Processing started"
					: successCount === 1
						? "File uploaded"
						: `${successCount} files uploaded`,
			);
			// A file dropped while this batch was in flight is still `queued`
			// in the live queue even though this batch itself fully
			// succeeded — closing now would discard it with no error, toast,
			// or trace. Leave the dialog open so it gets its own submit.
			const hasUnresolved = filesRef.current.some(
				(row) => row.status === "queued" || row.status === "failed",
			);
			if (!hasUnresolved) {
				onComplete();
			}
		} else if (retryId) {
			toast.success("Processing started. Review the remaining files.");
		} else if (successCount > 0) {
			const unresolved = failCount + refusedCount;
			toast.warning(
				`${successCount} uploaded, ${unresolved} not uploaded — review the remaining items.`,
			);
		} else {
			toast.error(
				failCount === 1
					? "Upload failed — see error details on the row."
					: `All ${failCount} uploads failed — see error details on each row.`,
			);
		}
	};

	const reset = () => {
		setFiles([]);
		setFileTitle("");
		setIsBatchUploading(false);
	};

	// Submit-button disabled while *any* file row is mid-flight (uploading or
	// processing). Mirrors the old single-file `uploadStatus === "uploading"`
	// gate but generalized to a list. Spec §7.5.
	const hasInFlightFile = files.some(
		(row) => row.status === "uploading" || row.status === "processing",
	);

	return {
		files,
		setFiles,
		fileTitle,
		setFileTitle,
		isDragOver,
		setIsDragOver,
		announcement,
		announce,
		upload: () => runBatch(),
		retryProcessing: projectId
			? (rowId: string) => runBatch(rowId)
			: undefined,
		reset,
		isLoading: isBatchUploading || hasInFlightFile,
		/** Rows still waiting to upload — the File tab submits only these. */
		queueableCount: files.filter((row) => row.status === "queued").length,
	};
}

export type FileSourceForm = ReturnType<typeof useFileSourceForm>;
