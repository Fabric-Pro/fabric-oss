"use client";

import { ORPCError } from "@orpc/client";
import {
	ATTACHMENT_ACCEPT_ATTR,
	EXCALIDRAW_MIME,
	extensionForMime,
	humanFileSize,
	isVideoMime,
} from "@repo/utils/attachment";
import {
	isAiContextEligibleAttachmentMime,
	STORY_ATTACHMENT_AI_CONTEXT_MIME_TYPES,
} from "@repo/utils/story-attachment-ai-context";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@ui/components/dialog";
import {
	FileVideoIcon,
	LockIcon,
	PaperclipIcon,
	PencilRulerIcon,
	TrashIcon,
	UnlockIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import {
	AttachmentValidationError,
	type StoryAttachmentDto,
	uploadStoryAttachment,
} from "../../../lib/attachment-upload-utils";
import type { UserStory } from "../../../lib/stories/types";
import {
	storyAttachmentsQueryKey,
	storyAttachmentsQueryOptions,
} from "../../../lib/story-attachments-query";

/** The designation that makes a file readable by the AI. */
const CONTEXT_ONLY_DESIGNATION = "UNLOCKED" as const;

/** Display names for the PM server keys that can own an attachment. */
const SOURCE_TOOL_LABELS: Record<string, string> = {
	"azure-devops": "ADO",
	jira: "Jira",
	fizzy: "Fizzy",
};

function sourceToolLabel(sourceTool: string | null): string | null {
	if (!sourceTool) {
		return null;
	}
	// `sourceTool` is a free-form `String?` column, so a plain index read
	// (`SOURCE_TOOL_LABELS[sourceTool]`) walks the prototype chain: a value of
	// "constructor" or "toString" resolves to an inherited builtin instead of
	// `undefined`, and `??` never falls back — the badge would render a
	// stringified function. `Object.hasOwn` restricts the lookup to the
	// object's own keys.
	return Object.hasOwn(SOURCE_TOOL_LABELS, sourceTool)
		? SOURCE_TOOL_LABELS[sourceTool]
		: sourceTool;
}

/**
 * A Fabric-origin row is implicitly promoted. Only a PM_SYNCED row with no
 * `promotedAt` is the read-only, promotable state (Fizzy #1746, AC-7).
 */
function isUnpromotedInbound(a: {
	source: "FABRIC" | "PM_SYNCED";
	promotedAt: Date | string | null;
}): boolean {
	return a.source === "PM_SYNCED" && a.promotedAt == null;
}

/**
 * Human-facing summary of what the resolver will actually extract, derived
 * from the resolver's own set. The hand-written version drifted — it omitted
 * .xlsx after spreadsheets became eligible, telling users the AI could not
 * read a file it could. #1684.
 */
const CONTEXT_ONLY_READABLE_FORMATS =
	STORY_ATTACHMENT_AI_CONTEXT_MIME_TYPES.map((mime) => extensionForMime(mime))
		.filter((ext): ext is string => ext !== null)
		.map((ext) => `.${ext}`)
		.join(", ");

// Download URLs are signed for 1 h (list-attachments); re-sign before playing
// from a list older than this so the player never gets an expired link.
const DOWNLOAD_URL_REFRESH_MS = 50 * 60 * 1000;

/** One file in flight, or failed and waiting for a retry. */
type PendingUpload = {
	key: number;
	file: File;
	percent: number;
	error: string | null;
	/** False when the file itself was refused, so sending it again cannot help. */
	retryable: boolean;
	contextOnly: boolean;
};

/**
 * A rejection of the file itself — the client pre-check, or the server's
 * BAD_REQUEST (type, size, per-feature cap) — fails the same way every time.
 * Network drops, expired upload URLs and SERVICE_UNAVAILABLE are transient.
 */
const isRetryableUploadError = (e: unknown) =>
	!(e instanceof AttachmentValidationError) &&
	!(e instanceof ORPCError && e.code === "BAD_REQUEST");

// MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED; the global is absent in jsdom.
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

const PLAYBACK_FAILURE_MESSAGE = {
	unsupported:
		"This video can't be played in your browser. Download it to watch it locally.",
	unavailable:
		"This video couldn't be loaded. The file may be unavailable; try downloading it or reopening the feature.",
} as const;

/**
 * Plays a video attachment from its signed download URL. When the element
 * fires `error`, the dialog says why (format the browser can't decode vs. a
 * file it couldn't load) and keeps the Download link as the fallback rather
 * than leaving a dead player.
 */
function VideoPlayerDialog({
	attachment,
	onClose,
}: {
	attachment: StoryAttachmentDto | null;
	onClose: () => void;
}) {
	const [failure, setFailure] = useState<
		keyof typeof PLAYBACK_FAILURE_MESSAGE | null
	>(null);
	// Radix links a DialogDescription automatically; with none rendered,
	// `undefined` tells it there is deliberately no description.
	const describedBy = failure ? {} : { "aria-describedby": undefined };
	return (
		<Dialog
			open={attachment !== null}
			onOpenChange={(open) => {
				if (!open) {
					setFailure(null);
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-3xl" {...describedBy}>
				<DialogTitle className="truncate pr-6">
					{attachment?.filename}
				</DialogTitle>
				{failure ? (
					<DialogDescription>
						{PLAYBACK_FAILURE_MESSAGE[failure]}
					</DialogDescription>
				) : (
					attachment?.downloadUrl && (
						// biome-ignore lint/a11y/useMediaCaption: user-uploaded screen recordings have no caption track
						<video
							key={attachment.id}
							src={attachment.downloadUrl}
							controls
							autoPlay
							playsInline
							preload="metadata"
							onError={(e) =>
								setFailure(
									e.currentTarget.error?.code ===
										MEDIA_ERR_SRC_NOT_SUPPORTED
										? "unsupported"
										: "unavailable",
								)
							}
							className="max-h-[70vh] w-full rounded-md bg-black"
						/>
					)
				)}
				{attachment?.downloadUrl && (
					<a
						href={attachment.downloadUrl}
						className="text-primary text-sm underline"
					>
						Download {attachment.filename}
					</a>
				)}
			</DialogContent>
		</Dialog>
	);
}

type Props = {
	story: UserStory;
	projectId: string;
	organizationId: string | null;
	canEdit: boolean;
};

export function AttachmentsTab({
	story,
	projectId,
	organizationId,
	canEdit,
}: Props) {
	const qc = useQueryClient();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [error, setError] = useState<string | null>(null);
	const [lockedPromptId, setLockedPromptId] = useState<string | null>(null);
	// IDs with a promote in flight. There is ONE shared `promoteMutation`
	// instance, and TanStack Query v5's MutationObserver re-points
	// `mutation.variables` to the newest call — so `promoteMutation.variables
	// === a.id` looks per-row but isn't: promoting row A then row B before A
	// returns makes A's guard go false while A is still in flight. A `Set`
	// (not a single id) is required because two rows can be genuinely
	// in-flight at once. Fizzy #1746.
	const [promotingIds, setPromotingIds] = useState<Set<string>>(new Set());

	const queryKey = storyAttachmentsQueryKey(
		projectId,
		story.id,
		organizationId,
	);
	const listQuery = useQuery(
		storyAttachmentsQueryOptions({
			projectId,
			storyId: story.id,
			organizationId,
		}),
	);
	const attachments: StoryAttachmentDto[] = listQuery.data?.attachments ?? [];

	// Opt-in per upload, defaulting off. `designation` governs deletion as well
	// as AI visibility, so defaulting this on would quietly strip new files of
	// the delete protection LOCKED gives them — an unrelated behavior change
	// riding along with an AI feature. The user says which they want instead.
	const [uploadAsContextOnly, setUploadAsContextOnly] = useState(false);

	// Per-file upload state: a percent while in flight (a large video can take
	// minutes), an error with a Retry button after a failure.
	const [uploads, setUploads] = useState<PendingUpload[]>([]);
	const nextUploadKey = useRef(0);
	// A snapshot, not an id: a background list refetch re-signs every URL, and
	// following it would restart the video mid-playback.
	const [playing, setPlaying] = useState<StoryAttachmentDto | null>(null);

	const play = async (a: StoryAttachmentDto) => {
		if (Date.now() - listQuery.dataUpdatedAt < DOWNLOAD_URL_REFRESH_MS) {
			setPlaying(a);
			return;
		}
		const { data } = await listQuery.refetch();
		setPlaying(data?.attachments.find((x) => x.id === a.id) ?? a);
	};

	const patchUpload = (key: number, patch: Partial<PendingUpload> | null) =>
		setUploads((prev) =>
			patch === null
				? prev.filter((u) => u.key !== key)
				: prev.map((u) => (u.key === key ? { ...u, ...patch } : u)),
		);

	// The designation is captured when the file is first picked, so a retry
	// keeps it even if the checkbox has been toggled since.
	const runUpload = async (
		key: number,
		file: File,
		contextOnly: boolean,
	): Promise<void> => {
		try {
			// Every attempt mints a fresh presigned URL inside
			// uploadStoryAttachment, so a retry never reuses an expired one.
			await uploadStoryAttachment({
				file,
				projectId,
				userStoryId: story.id,
				organizationId,
				// Omitted => server default LOCKED (protected asset).
				...(contextOnly
					? { designation: CONTEXT_ONLY_DESIGNATION }
					: {}),
				onProgress: (percent) => patchUpload(key, { percent }),
			});
			patchUpload(key, null);
			await qc.invalidateQueries({ queryKey });
		} catch (e) {
			patchUpload(key, {
				error: e instanceof Error ? e.message : "Upload failed",
				retryable: isRetryableUploadError(e),
			});
		}
	};

	const startUpload = (file: File) => {
		const key = nextUploadKey.current++;
		const contextOnly = uploadAsContextOnly;
		setUploads((prev) => [
			...prev,
			{
				key,
				file,
				percent: 0,
				error: null,
				retryable: true,
				contextOnly,
			},
		]);
		void runUpload(key, file, contextOnly);
	};

	const retryUpload = (u: PendingUpload) => {
		patchUpload(u.key, { percent: 0, error: null });
		void runUpload(u.key, u.file, u.contextOnly);
	};

	const removeMutation = useMutation({
		mutationFn: async (attachmentId: string) => {
			await orpcClient.projects.stories.removeAttachment({
				projectId,
				userStoryId: story.id,
				organizationId,
				attachmentId,
			});
			await qc.invalidateQueries({ queryKey });
		},
		onError: (e) =>
			setError(e instanceof Error ? e.message : "Remove failed"),
	});

	const toggleMutation = useMutation({
		mutationFn: async (vars: {
			attachmentId: string;
			designation: "LOCKED" | "UNLOCKED";
		}) => {
			await orpcClient.projects.stories.setAttachmentDesignation({
				projectId,
				userStoryId: story.id,
				organizationId,
				...vars,
			});
			await qc.invalidateQueries({ queryKey });
		},
	});

	const promoteMutation = useMutation({
		mutationFn: async (attachmentId: string) => {
			await orpcClient.projects.stories.promoteAttachment({
				projectId,
				userStoryId: story.id,
				organizationId,
				attachmentId,
			});
		},
		onSuccess: () => setError(null),
		onError: (e) =>
			setError(e instanceof Error ? e.message : "Promote failed"),
		// Runs on BOTH success and failure. The invalidate used to sit after
		// the awaited call inside `mutationFn`, so a rejection threw past it
		// and the row kept rendering a stale, re-clickable Promote button
		// forever. `onSettled` always runs.
		onSettled: (_data, _error, attachmentId) => {
			qc.invalidateQueries({ queryKey });
			setPromotingIds((prev) => {
				if (!prev.has(attachmentId)) {
					return prev;
				}
				const next = new Set(prev);
				next.delete(attachmentId);
				return next;
			});
		},
	});

	const handleFiles = (files: FileList | null) => {
		setError(null);
		if (!files) {
			return;
		}
		for (const file of Array.from(files)) {
			startUpload(file);
		}
	};

	const handleRemove = (a: StoryAttachmentDto) => {
		if (a.designation === "LOCKED") {
			setLockedPromptId(a.id);
			return;
		}
		removeMutation.mutate(a.id);
	};

	return (
		<div className="space-y-4">
			<p className="app-editorial-label">
				Attachments ({attachments.length})
			</p>

			{canEdit && (
				<div
					role="button"
					tabIndex={0}
					aria-label="Drag files here or use the Browse button to upload"
					onClick={() => fileInputRef.current?.click()}
					onDragOver={(e) => e.preventDefault()}
					onDrop={(e) => {
						e.preventDefault();
						handleFiles(e.dataTransfer.files);
					}}
					onKeyDown={(e) => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault();
							fileInputRef.current?.click();
						}
					}}
					className="rounded-lg border border-dashed border-border/60 bg-muted/40 p-4 text-center text-muted-foreground text-sm"
				>
					Drag &amp; drop files here, or{" "}
					<Button
						type="button"
						variant="link"
						className="h-auto p-0"
						onClick={(e) => {
							e.stopPropagation();
							fileInputRef.current?.click();
						}}
					>
						Browse
					</Button>
					<input
						ref={fileInputRef}
						type="file"
						multiple
						accept={ATTACHMENT_ACCEPT_ATTR}
						className="sr-only"
						onChange={(e) => {
							handleFiles(e.target.files);
							e.target.value = "";
						}}
					/>
				</div>
			)}

			{canEdit && (
				<label className="flex items-start gap-2 text-muted-foreground text-xs">
					<input
						type="checkbox"
						checked={uploadAsContextOnly}
						onChange={(e) =>
							setUploadAsContextOnly(e.target.checked)
						}
						className="mt-0.5 shrink-0"
					/>
					<span>
						Upload as{" "}
						<span className="font-medium text-foreground">
							Context only
						</span>{" "}
						— the AI reads these files. They can also be deleted
						without unlocking. Text formats only ({" "}
						{CONTEXT_ONLY_READABLE_FORMATS}).
					</span>
				</label>
			)}

			<div aria-live="polite" className="space-y-1">
				{uploads.map((u) =>
					u.error ? (
						<p
							key={u.key}
							className="flex items-center gap-2 text-destructive text-xs"
						>
							<span className="min-w-0 flex-1 truncate">
								{u.file.name}: {u.error}
							</span>
							{u.retryable && (
								<Button
									type="button"
									variant="link"
									className="h-auto p-0 text-xs"
									aria-label={`Retry uploading ${u.file.name}`}
									onClick={() => retryUpload(u)}
								>
									Retry
								</Button>
							)}
							<Button
								type="button"
								variant="link"
								className="h-auto p-0 text-muted-foreground text-xs"
								aria-label={`Dismiss ${u.file.name}`}
								onClick={() => patchUpload(u.key, null)}
							>
								Dismiss
							</Button>
						</p>
					) : (
						<p
							key={u.key}
							className="truncate text-muted-foreground text-xs"
						>
							Uploading {u.file.name}… {u.percent}%
						</p>
					),
				)}
				{error && <p className="text-destructive text-xs">{error}</p>}
			</div>

			{attachments.length === 0 ? (
				<p className="text-muted-foreground text-sm">No attachments.</p>
			) : (
				<ul className="space-y-2">
					{attachments.map((a) => (
						<li
							key={a.id}
							className="flex items-center gap-2 text-sm"
						>
							{a.mimeType === EXCALIDRAW_MIME ? (
								<PencilRulerIcon
									className="size-4 shrink-0 text-primary"
									aria-hidden
								/>
							) : isVideoMime(a.mimeType) ? (
								<FileVideoIcon
									className="size-4 shrink-0 text-primary"
									aria-hidden
								/>
							) : (
								<PaperclipIcon
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden
								/>
							)}
							<span className="min-w-0 flex-1 truncate">
								{isVideoMime(a.mimeType) && a.downloadUrl ? (
									<button
										type="button"
										onClick={() => void play(a)}
										aria-label={`Play ${a.filename}`}
										className="text-left underline-offset-2 hover:underline"
									>
										{a.filename}
									</button>
								) : (
									a.filename
								)}
								{/*
								 * Keyed on `source === "PM_SYNCED"`, the SAME
								 * column `isUnpromotedInbound` reads — not on
								 * `sourceTool` alone. Once outbound push (PR 2)
								 * stamps `sourceTool` on a Fabric upload it just
								 * pushed, a bare `sourceTool` check would label a
								 * file the user uploaded in Fabric "From Jira".
								 *
								 * No `title` here: the visible text alone carries
								 * the un-promoted/promoted distinction ("From X"
								 * vs "Originally from X"). A `title` duplicating
								 * that text would make a screen reader announce
								 * the same provenance twice (label + title).
								 */}
								{a.source === "PM_SYNCED" &&
									sourceToolLabel(a.sourceTool) && (
										<span className="ml-2 rounded bg-muted px-1.5 py-0.5 align-middle text-[10px] text-muted-foreground">
											{isUnpromotedInbound(a)
												? `From ${sourceToolLabel(a.sourceTool)}`
												: `Originally from ${sourceToolLabel(a.sourceTool)}`}
										</span>
									)}
								{a.mimeType === EXCALIDRAW_MIME && (
									<span className="ml-2 rounded bg-muted px-1.5 py-0.5 align-middle text-[10px] text-muted-foreground uppercase tracking-wide">
										Excalidraw
									</span>
								)}
								{/*
								 * State, not just an icon. The lock glyph's
								 * aria-label names the ACTION ("Lock notes.md"),
								 * so without this a context-only file and a
								 * protected one differ only by a glyph — which
								 * fails the not-by-colour-alone bar and tells a
								 * screen-reader user nothing about which files
								 * the AI can see.
								 */}
								{a.designation === "UNLOCKED" && (
									<span className="ml-2 rounded bg-muted px-1.5 py-0.5 align-middle text-[10px] text-muted-foreground">
										Context only
									</span>
								)}
								{/*
								 * Marked context-only, but nothing extracts text
								 * from this format — so the AI never receives it.
								 * Without saying so, the badge above promises
								 * something the pipeline does not deliver, and the
								 * user believes the model read their screenshot.
								 */}
								{a.designation === "UNLOCKED" &&
									!isAiContextEligibleAttachmentMime(
										a.mimeType,
									) && (
										<span className="ml-2 rounded bg-muted px-1.5 py-0.5 align-middle text-[10px] text-muted-foreground">
											Not read by AI
										</span>
									)}
							</span>
							<span className="shrink-0 text-muted-foreground text-xs">
								{humanFileSize(a.sizeBytes)}
							</span>
							{a.downloadUrl ? (
								<a
									href={a.downloadUrl}
									className="shrink-0 text-primary text-xs underline"
									aria-label={`Download ${a.filename}`}
								>
									Download
								</a>
							) : (
								<span className="shrink-0 text-destructive text-xs">
									Unavailable
								</span>
							)}
							{canEdit && isUnpromotedInbound(a) && (
								<Button
									variant="outline"
									size="sm"
									className="shrink-0"
									// `mutate()` returns void, so Button's default
									// autoLoading (which only engages for a
									// promise-returning onClick) never fires here.
									// Explicit disabled matches the convention used
									// for mutate()-backed buttons elsewhere (e.g.
									// DiagramsList's create button) — without it a
									// double-click sends a second promote that the
									// backend's `promotedAt: null` filter turns into
									// a spurious NOT_FOUND. Fizzy #1746.
									//
									// Tracked in the `promotingIds` component state,
									// NOT `promoteMutation.variables` — there is one
									// shared mutation instance, and TanStack Query
									// re-points `variables` to the newest call, so a
									// `variables === a.id` check goes false for row
									// A the moment row B is promoted while A is
									// still in flight.
									disabled={promotingIds.has(a.id)}
									onClick={() => {
										setPromotingIds((prev) =>
											new Set(prev).add(a.id),
										);
										promoteMutation.mutate(a.id);
									}}
								>
									Promote
								</Button>
							)}
							{canEdit && !isUnpromotedInbound(a) && (
								<>
									<button
										type="button"
										// `aria-pressed` carries the STATE; the
										// label carries the action. Without it a
										// screen reader hears only "Lock notes.md"
										// and cannot tell whether the file is
										// currently context-only or protected.
										aria-pressed={
											a.designation === "UNLOCKED"
										}
										aria-label={
											a.designation === "LOCKED"
												? `Unlock ${a.filename}`
												: `Lock ${a.filename}`
										}
										onClick={() =>
											toggleMutation.mutate({
												attachmentId: a.id,
												designation:
													a.designation === "LOCKED"
														? "UNLOCKED"
														: "LOCKED",
											})
										}
										className="shrink-0 text-muted-foreground hover:text-foreground"
									>
										{a.designation === "LOCKED" ? (
											<LockIcon className="size-4" />
										) : (
											<UnlockIcon className="size-4" />
										)}
									</button>
									<button
										type="button"
										aria-label={`Remove ${a.filename}`}
										onClick={() => handleRemove(a)}
										className="shrink-0 text-muted-foreground hover:text-destructive"
									>
										<TrashIcon className="size-4" />
									</button>
								</>
							)}
							{lockedPromptId === a.id && (
								<span className="shrink-0 text-highlight text-xs">
									Unlock this file before removing it
								</span>
							)}
						</li>
					))}
				</ul>
			)}

			<VideoPlayerDialog
				attachment={playing}
				onClose={() => setPlaying(null)}
			/>
		</div>
	);
}
