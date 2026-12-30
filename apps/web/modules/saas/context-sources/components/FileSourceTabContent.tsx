"use client";

import {
	CONTEXT_UPLOAD_ACCEPT_ATTR,
	contextUploadConfigFor,
	resolveContextUploadCategory,
	resolveContextUploadMime,
	UPLOAD_SIZE_LIMITS,
} from "@repo/utils";
import {
	CONTEXT_UPLOAD_FORMATS_AND_LIMITS,
	oversizeReason,
	unsupportedTypeReason,
} from "@saas/projects/lib/context-upload-copy";
import { formatFileSize } from "@saas/projects/lib/instructions-file-size";
import { LiveAnnouncerRegion } from "@saas/shared/components/LiveAnnouncer";
import { TruncatedText } from "@shared/components/TruncatedText";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { cn } from "@ui/lib";
import {
	AlertCircleIcon,
	CheckCircleIcon,
	ChevronRightIcon,
	FileSpreadsheetIcon,
	FileTextIcon,
	ImageIcon,
	LoaderIcon,
	PlusCircleIcon,
	UploadCloudIcon,
	XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import type {
	FileSourceForm,
	UploadedFileRow,
} from "../hooks/use-file-source-form";

// Supported-format copy is derived from the shared vocabulary and lives in
// `@saas/projects/lib/context-upload-copy` — the wizard's own uploader renders
// the same sentences, and two derivations of one sentence is the drift a
// single derivation exists to prevent.

type FileSourceTabContentProps = {
	form: FileSourceForm;
	/** Company uploads always use the filename. */
	allowCustomTitle?: boolean;
	isLoading: boolean;
	/** Owner-only fields, rendered below the title (e.g. "Tag as Document"). */
	children?: ReactNode;
};

/**
 * The File tab body: drop zone, picker, per-file queue and title. Intake lives
 * here with the picker it serves — the `accept` attribute and the gate behind
 * it read one vocabulary (`@repo/utils` context-upload), so the picker never
 * offers a file the gate then refuses.
 */
export function FileSourceTabContent({
	form,
	allowCustomTitle = true,
	isLoading,
	children,
}: FileSourceTabContentProps) {
	const t = useTranslations("tooltips.contextSources");
	const labels = useTranslations("contextBrief");
	const browseRef = useRef<HTMLButtonElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const [skipped, setSkipped] = useState<File[]>([]);
	const {
		splitSelection,
		files,
		setFiles,
		fileTitle,
		setFileTitle,
		isDragOver,
		setIsDragOver,
		announcement,
		announce,
	} = form;

	// Drag and drop handlers
	const handleDragOver = useCallback(
		(e: React.DragEvent) => {
			e.preventDefault();
			e.stopPropagation();
			if (!isLoading && e.dataTransfer.types?.includes("Files")) {
				setIsDragOver(true);
			}
		},
		[isLoading, setIsDragOver],
	);

	const handleDragLeave = useCallback(
		(e: React.DragEvent) => {
			e.preventDefault();
			e.stopPropagation();
			if (
				e.relatedTarget instanceof Node &&
				e.currentTarget.contains(e.relatedTarget)
			) {
				return;
			}
			setIsDragOver(false);
		},
		[setIsDragOver],
	);

	// Convert a list of native `File` objects into validated row entries.
	//
	// The single funnel both the drop path and the picker path go through, so
	// the gates here are the gates for every way a file can enter the queue.
	// Files failing either gate are kept as `failed` rows so the user sees the
	// rejection inline rather than silently dropped (spec §7.1, decision Q12 —
	// rejected siblings must not block the batch), and each file is judged on
	// its own. Returns rows in the same order as the input so the user can
	// correlate the rejection with the file they just dropped.
	//
	// Two gates, type before size:
	//   1. Type — `contextUploadConfigFor` is the allowlist lookup, and
	//      `undefined` means this surface does not admit the type. Do NOT test
	//      the resolved MIME for null instead: the resolver hands back the
	//      caller's own value when nothing resolves, so it is never null. An
	//      unadvertised type used to queue as "Ready", enable the Upload
	//      button, and only be refused by the server's 400 after the round-trip.
	//   2. Size — against the limit the *resolved* category carries.
	const buildRowsFromFiles = useCallback(
		(picked: File[]): UploadedFileRow[] => {
			const refusals: string[] = [];
			const rows = picked.map((picked_file): UploadedFileRow => {
				const mimeType = picked_file.type || "application/octet-stream";
				const { resolvedMimeType, category } =
					resolveContextUploadCategory(mimeType, picked_file.name);
				const base = {
					id: `${Date.now()}-${Math.random().toString(36).slice(2)}-${picked_file.name}`,
					file: picked_file,
					name: picked_file.name,
					size: picked_file.size,
					mimeType,
				};

				if (!contextUploadConfigFor(resolvedMimeType)) {
					const reason = unsupportedTypeReason(
						picked_file.name,
						resolvedMimeType,
					);
					refusals.push(reason);
					return { ...base, status: "failed", error: reason };
				}

				const maxSize = UPLOAD_SIZE_LIMITS[category];
				if (picked_file.size > maxSize) {
					// Announced like the type refusal above: both are queue-time
					// refusals that insert an already-failed row, and assistive
					// technology does not reliably announce a newly inserted node.
					// Worded by the shared helper so this surface and the wizard
					// phrase an oversize file identically.
					const reason = oversizeReason(picked_file.name, maxSize);
					refusals.push(reason);
					return { ...base, status: "failed", error: reason };
				}

				return { ...base, status: "queued" };
			});

			// One announcement per batch, naming every file it refused.
			if (refusals.length > 0) {
				announce(refusals.join(" "));
			}

			return rows;
		},
		[announce],
	);

	const enqueue = useCallback(
		(picked: File[], allowCopies = false) => {
			if (isLoading || !picked.length) {
				return;
			}
			const { fresh, duplicates, replace } = allowCopies
				? { fresh: picked, duplicates: [], replace: new Set<string>() }
				: splitSelection(picked);
			setSkipped(duplicates);
			if (fresh.length) {
				const rows = buildRowsFromFiles(fresh);
				setFiles((prev) => [
					...prev.filter((row) => !replace.has(row.id)),
					...rows,
				]);
			}
		},
		[buildRowsFromFiles, isLoading, setFiles, splitSelection],
	);

	// Focus can still be on the dialog's close button or the File tab.
	// Never intercept other dialogs, editable fields or text-only paste.
	useEffect(() => {
		const input = inputRef.current;
		const dialog = input?.closest<HTMLElement>('[role="dialog"]');
		const target =
			dialog ?? input?.closest<HTMLElement>('[role="tabpanel"]');
		if (!target || isLoading) {
			return;
		}
		const onPaste = (event: ClipboardEvent) => {
			const files = event.clipboardData?.files;
			if (
				event.defaultPrevented ||
				!files?.length ||
				!(event.target instanceof Element) ||
				event.target.closest('[role="dialog"]') !== dialog ||
				event.target.closest(
					"input:not([type=file]),textarea,[contenteditable]",
				)
			) {
				return;
			}
			event.preventDefault();
			enqueue(Array.from(files));
		};
		target.addEventListener("paste", onPaste);
		return () => target.removeEventListener("paste", onPaste);
	}, [enqueue, isLoading]);

	const handleDrop = (e: React.DragEvent) => {
		e.preventDefault();
		e.stopPropagation();
		setIsDragOver(false);
		enqueue(Array.from(e.dataTransfer.files));
	};

	const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
		enqueue(Array.from(e.target.files ?? []));
		e.target.value = "";
	};

	const removeFileRow = useCallback(
		(id: string) => {
			setSkipped([]);
			setFiles((prev) => prev.filter((row) => row.id !== id));
		},
		[setFiles],
	);

	return (
		<div
			className="space-y-2"
			role="tabpanel"
			id="context-tabpanel-file"
			aria-labelledby="context-tab-file"
		>
			{/* Keep the queue itself a drop target after the first file. */}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: file drop zone uses drag events, not click; file input inside handles keyboard/click access */}
			<div
				className={cn(
					files.length
						? "space-y-1 rounded-lg"
						: "relative rounded-xl border border-dashed border-border bg-muted/40 hover:bg-muted/80 focus-within:ring-2 focus-within:ring-ring",
					"motion-safe:transition-colors",
					isDragOver && "ring-2 ring-ring bg-accent",
				)}
				onDragOver={handleDragOver}
				onDragLeave={handleDragLeave}
				data-file-dropzone=""
				onDrop={handleDrop}
			>
				<div
					className={cn(
						"flex items-center gap-2",
						files.length
							? "justify-between px-1"
							: "flex-col px-4 py-6 text-center",
					)}
				>
					{files.length ? (
						<>
							<p className="sr-only">Drop more files or browse</p>
							<p className="pl-1 text-sm text-muted-foreground tabular-nums">
								{files.length}{" "}
								{files.length === 1 ? "file" : "files"} selected
							</p>
						</>
					) : (
						<>
							<UploadCloudIcon
								aria-hidden
								className="size-6 text-muted-foreground"
							/>
							<p className="text-sm font-medium">
								{labels("dropOrPaste")}
							</p>
						</>
					)}
					<Button
						type="button"
						ref={browseRef}
						aria-description={t("browseFiles")}
						variant={files.length ? "ghost" : "outline"}
						size="sm"
						className={cn(
							"h-9 gap-2 rounded-lg px-3 font-normal",
							!files.length &&
								"static after:absolute after:inset-0 after:rounded-xl",
						)}
						onClick={() => inputRef.current?.click()}
						disabled={isLoading}
					>
						<PlusCircleIcon aria-hidden className="size-4" />
						{files.length ? "Add files" : "Browse Files"}
					</Button>
				</div>
				<input
					ref={inputRef}
					id="context-file-input"
					aria-label="Select files to upload"
					tabIndex={-1}
					type="file"
					className="sr-only"
					accept={CONTEXT_UPLOAD_ACCEPT_ATTR}
					multiple
					onChange={handleFileSelect}
					disabled={isLoading}
				/>

				<div
					className={
						skipped.length
							? "flex flex-wrap items-center justify-between gap-1 rounded-lg bg-muted px-2 py-1 text-xs"
							: "sr-only"
					}
				>
					<output>
						{skipped.length > 0 &&
							labels("duplicates", { count: skipped.length })}
					</output>
					{skipped.length > 0 && (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							disabled={isLoading}
							className="max-sm:min-h-11"
							onClick={() => {
								enqueue(skipped, true);
								browseRef.current?.focus();
							}}
						>
							{labels("addCopies")}
						</Button>
					)}
				</div>

				{files.length > 1 &&
					files.some((row) => row.status !== "queued") && (
						<BatchProgress files={files} />
					)}
				{files.length > 0 && (
					<ul
						tabIndex={-1}
						className="space-y-1"
						aria-label="Selected files"
					>
						{files.map((row) => (
							<FileQueueRow
								key={row.id}
								row={row}
								onRemove={removeFileRow}
								onRetry={
									form.canRetry(row)
										? form.retryProcessing
										: undefined
								}
								disabled={isLoading}
							/>
						))}
					</ul>
				)}
			</div>
			<details className="group/limits text-muted-foreground">
				<summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
					<ChevronRightIcon
						aria-hidden
						className="size-4 motion-safe:transition-transform group-open/limits:rotate-90"
					/>
					{labels("fileLimits")}
				</summary>
				<p className="px-2 pb-1 text-xs leading-5">
					{CONTEXT_UPLOAD_FORMATS_AND_LIMITS}
				</p>
			</details>
			{(allowCustomTitle || children) && (
				<details className="group/options border-t border-border mt-3 pt-2">
					<summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 py-2 text-sm text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
						<ChevronRightIcon
							aria-hidden
							className="size-4 motion-safe:transition-transform group-open/options:rotate-90"
						/>
						File options
						{fileTitle.trim() && (
							<span className="truncate text-xs">
								{fileTitle.trim()}
							</span>
						)}
					</summary>
					<div className="space-y-4 px-2 pt-2 pb-3">
						{allowCustomTitle && (
							<div>
								<Label htmlFor="file-title">
									Title (Optional)
								</Label>
								{files.length > 1 && (
									<p className="mt-1 text-xs text-muted-foreground">
										A title here applies to all files. Leave
										it blank to keep their names.
									</p>
								)}
								<Input
									id="file-title"
									placeholder={
										files.length === 1
											? files[0].name
											: "Leave blank to use filenames"
									}
									value={fileTitle}
									onChange={(e) =>
										setFileTitle(e.target.value)
									}
									disabled={isLoading}
									className="mt-2"
								/>
							</div>
						)}

						{children}
					</div>
				</details>
			)}
			{/* Mounted with the tab, before any file can be
			    picked, so a refusal written into it later reads
			    as an update to an existing live region rather
			    than an inserted node a screen reader would skip.
			    Last in the panel because `sr-only` is
			    position-absolute: `space-y-4` cannot give it a
			    visible gap here, whereas placing it first would
			    push the dropzone down by one step. */}
			<LiveAnnouncerRegion
				announcement={announcement}
				data-testid="context-upload-announcer"
			/>
		</div>
	);
}

// One file is counted only once its upload and processing request
// have settled. This is deliberately separate from search indexing.
function BatchProgress({ files }: { files: UploadedFileRow[] }) {
	const saved = files.filter((row) => row.status === "completed").length;
	const failed = files.filter((row) => row.status === "failed").length;
	const remaining = files.length - saved - failed;
	return (
		<div className="space-y-1.5">
			<output className="flex flex-wrap justify-between gap-1 text-xs tabular-nums text-muted-foreground">
				<span>
					{saved} of {files.length} uploaded
				</span>
				{failed > 0 && (
					<span className="text-highlight-ink">
						{failed} {failed === 1 ? "needs" : "need"} review
					</span>
				)}
				{remaining > 0 && <span>{remaining} remaining</span>}
			</output>
			<progress
				aria-label="Files handled"
				className="block h-1 w-full appearance-none overflow-hidden rounded-full bg-muted accent-foreground [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-foreground [&::-moz-progress-bar]:bg-foreground"
				value={saved + failed}
				max={files.length}
			/>
		</div>
	);
}

// File type icons
function getFileIcon(mimeType: string) {
	if (mimeType.includes("image")) {
		return ImageIcon;
	}
	if (
		mimeType.includes("spreadsheet") ||
		mimeType.includes("csv") ||
		mimeType.includes("excel")
	) {
		return FileSpreadsheetIcon;
	}
	return FileTextIcon;
}

// ── File queue row ────────────────────────────────────
//
// Per-file row in the multi-file upload list. Surfaces filename + size +
// status pill + a remove button. Status copy maps:
//   - queued       → "Ready" before submit, "Queued" while waiting
//   - uploading    → "Uploading…"
//   - processing   → "Processing…"
//   - completed    → "Done"
//   - failed       → "Failed: {error}"
//
// Accessibility:
//   - Each row is a list item with the file's name as its accessible name.
//   - The remove button carries `aria-label="Remove {filename}"`.
//   - The status pill carries an `aria-label` mirroring the visible text so
//     screen readers announce state transitions ("Uploading", "Done", etc.).
//
type FileQueueRowProps = {
	onRetry?: (id: string) => Promise<void>;
	row: UploadedFileRow;
	onRemove: (id: string) => void;
	disabled: boolean;
};

// Each upload changes just its own row. Keep the rest of the list stable.
const FileQueueRow = memo(function FileQueueRow({
	row,
	onRemove,
	onRetry,
	disabled,
}: FileQueueRowProps) {
	// Pick the icon from the resolved type, not the browser's claim: an untyped
	// file carries the octet-stream placeholder, which would show every one of
	// them as a generic document. #2139.
	const FileTypeIcon = getFileIcon(
		resolveContextUploadMime(row.mimeType, row.name),
	);
	const sizeLabel = formatFileSize(row.size);

	const isInFlight =
		row.status === "uploading" || row.status === "processing";

	const isFailed = row.status === "failed";

	const pillText: string = (() => {
		switch (row.status) {
			case "queued":
				return disabled ? "Queued" : "Ready";
			case "uploading":
				return "Uploading…";
			case "processing":
				return "Processing…";
			case "completed":
				return "Done";
			case "failed":
				// Marker only. The reason renders on its own line below the
				// filename — see the error paragraph in the content column.
				return row.stored ? "Review" : "Failed";
		}
	})();

	const labels = useTranslations("contextBrief");
	const retryLabel = row.stored ? "Retry processing" : labels("retryUpload");
	const failureReason = row.error ?? "Unknown error";

	// SR-visible state. Mirrors the visible pill copy so screen readers do
	// not need to parse the icon-color combination.
	const pillAriaLabel = pillText;

	return (
		<li
			data-testid={`file-queue-row-${row.id}`}
			className="group/row flex flex-wrap items-center gap-x-2.5 rounded-lg px-1 py-1 hover:bg-muted/60 focus-within:bg-muted/60 motion-safe:transition-colors"
		>
			<div
				className={cn(
					"grid size-9 shrink-0 place-items-center rounded-lg bg-muted",
					isFailed ? "text-destructive" : "text-muted-foreground",
				)}
			>
				<FileTypeIcon className="size-4" aria-hidden />
			</div>
			<div className="min-w-0 flex-1">
				<TruncatedText
					as="p"
					text={row.name}
					className="font-normal text-sm leading-5 text-foreground"
				/>
				<p className="text-xs text-muted-foreground">{sizeLabel}</p>
			</div>

			<output
				aria-label={pillAriaLabel}
				className={cn(
					"inline-flex shrink-0 items-center gap-1.5 text-xs",
					row.status === "queued" && !disabled && "sr-only",
					isFailed
						? "text-destructive"
						: row.status === "completed"
							? "text-success"
							: "text-muted-foreground",
				)}
			>
				{isInFlight ? (
					<LoaderIcon className="size-3 motion-safe:animate-spin" />
				) : row.status === "completed" ? (
					<CheckCircleIcon className="size-3" />
				) : isFailed ? (
					<AlertCircleIcon className="size-3" />
				) : null}
				<span>{pillText}</span>
			</output>

			<Button
				variant="ghost"
				size="sm"
				onClick={() => onRemove(row.id)}
				disabled={disabled && (isInFlight || row.status === "queued")}
				aria-label={`Remove ${row.name}`}
				className="size-10 shrink-0 rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground sm:size-8"
			>
				<XIcon className="size-4" aria-hidden="true" />
			</Button>
			{isFailed ? (
				<div className="w-full min-w-0 px-1 pb-1 [overflow-wrap:anywhere]">
					<p className="mt-1 text-destructive text-xs">
						{failureReason}
					</p>
					{onRetry && (
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="mt-2 max-sm:min-h-11"
							disabled={disabled}
							aria-label={`${retryLabel} ${row.name}`}
							onClick={async (event) => {
								const list = event.currentTarget.closest("ul");
								await onRetry(row.id);
								requestAnimationFrame(() => {
									if (
										list?.isConnected &&
										document.activeElement === document.body
									) {
										list.focus({ preventScroll: true });
									}
								});
							}}
						>
							{retryLabel}
						</Button>
					)}
				</div>
			) : null}
		</li>
	);
});
