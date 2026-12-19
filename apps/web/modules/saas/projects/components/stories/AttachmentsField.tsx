"use client";

import { extensionForMime } from "@repo/utils/attachment";
import { XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	compressImageToBudget,
	validateImageFile,
} from "../../lib/image-upload-utils";
import { AttachmentDropzone } from "./AttachmentDropzone";

const SUPPORTED_IMAGE_MIMES = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // matches validateImageFile
// Clipboards name a screenshot `image.png` (or `blob`, or nothing), so two
// pastes would collide. Anything else is a real file name and is kept.
const GENERIC_CLIPBOARD_NAME = /^((image|blob|untitled)(\.\w+)?)?$/i;

function nameForPastedImage(file: File, sequence: number): File {
	if (!GENERIC_CLIPBOARD_NAME.test(file.name)) {
		return file;
	}
	const extension = extensionForMime(file.type) ?? "png";
	return new File(
		[file],
		`pasted-image-${Date.now()}-${sequence}.${extension}`,
		{
			type: file.type,
			lastModified: file.lastModified,
		},
	);
}

export interface AttachmentsFieldProps {
	files: File[];
	onChange: (next: File[]) => void;
	onValidationError?: (message: string) => void;
	disabled?: boolean;
	/**
	 * Element whose `paste` events add clipboard images, e.g. the dialog that
	 * holds this field. Without it, paste is not wired and no hint is shown.
	 */
	pasteTargetRef?: RefObject<HTMLElement | null>;
	/**
	 * Told when images start and stop being shrunk. A file still being shrunk
	 * is not in `files` yet, so the caller should hold its submit until idle.
	 */
	onBusyChange?: (busy: boolean) => void;
}

function Thumb({
	file,
	onRemove,
	disabled,
}: {
	file: File;
	onRemove: () => void;
	disabled?: boolean;
}) {
	const t = useTranslations("projects.stories.create.attachments");
	const url = useMemo(() => URL.createObjectURL(file), [file]);
	useEffect(() => () => URL.revokeObjectURL(url), [url]);

	return (
		<div className="relative size-20 overflow-hidden rounded-md border border-border bg-muted">
			<img src={url} alt={file.name} className="size-full object-cover" />
			<button
				type="button"
				disabled={disabled}
				onClick={onRemove}
				aria-label={t("removeAriaLabel", { name: file.name })}
				className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-background/90 text-foreground shadow-sm hover:bg-background"
			>
				<XIcon className="size-3" />
			</button>
		</div>
	);
}

export function AttachmentsField({
	files,
	onChange,
	onValidationError,
	disabled,
	pasteTargetRef,
	onBusyChange,
}: AttachmentsFieldProps) {
	const t = useTranslations("projects.stories.create.attachments");
	// A count, not a flag: a paste can start an accept while another is still
	// shrinking, and the first to finish must not report the field idle.
	const [shrinkingCount, setShrinkingCount] = useState(0);
	const compressing = shrinkingCount > 0;
	// The caller hears about busy changes in the same event that caused them,
	// not from a later effect, so a click right after a paste already sees
	// Create held.
	const shrinkingRef = useRef(0);
	// An accept still shrinking when the dialog closes must neither write its
	// stale file set into the parent's next draft nor report idle over a
	// reopened dialog's own paste.
	const mountedRef = useRef(true);
	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);
	const adjustShrinking = useCallback(
		(delta: number) => {
			shrinkingRef.current += delta;
			if (!mountedRef.current) {
				return;
			}
			setShrinkingCount(shrinkingRef.current);
			onBusyChange?.(shrinkingRef.current > 0);
		},
		[onBusyChange],
	);
	// Closing the dialog mid-shrink unmounts the field; do not leave the
	// caller's submit held.
	useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

	// Accepting a file is asynchronous now (images are shrunk to the provider's
	// budget first), so two drops can overlap. Both would close over the same
	// `files` prop and the slower one would call `onChange` with a snapshot
	// taken before the faster one landed, silently erasing an attachment the
	// user already saw appear. The ref is claimed synchronously at the moment we
	// hand a new array to `onChange`, so a later-resolving accept appends to the
	// real current set rather than to whatever it captured on its own render.
	const latestFilesRef = useRef(files);
	useEffect(() => {
		// Keep in step with changes the parent makes on its own (a removal).
		latestFilesRef.current = files;
	}, [files]);

	const acceptFiles = useCallback(
		async (picked: File[]) => {
			const accepted: File[] = [];
			for (const f of picked) {
				const v = validateImageFile(f);
				if (!v.valid) {
					if (!onValidationError) {
						continue;
					}
					// Localize based on the failure mode. We re-check the same
					// conditions validateImageFile uses so the i18n keys are
					// wired correctly (it returns English strings).
					if (!SUPPORTED_IMAGE_MIMES.has(f.type)) {
						onValidationError(t("validationToast.unsupportedType"));
					} else if (f.size > MAX_IMAGE_BYTES) {
						onValidationError(t("validationToast.tooLarge"));
					} else if (v.error) {
						onValidationError(v.error);
					}
					continue;
				}

				// Shrink to the provider's ENCODED-size budget before accepting.
				// Passing the raw file through only looks fine: base64 adds a
				// third, so an image inside the 5 MB upload cap can still be
				// refused by the model — and that refusal surfaces much later,
				// as a failed AI request with no actionable message.
				adjustShrinking(1);
				let shaped: File;
				let withinBudget: boolean;
				try {
					({ file: shaped, withinBudget } =
						await compressImageToBudget(f));
				} finally {
					adjustShrinking(-1);
				}
				if (!withinBudget) {
					// An animated GIF is never re-encoded — that would drop the
					// animation — so it gets its own message rather than one
					// claiming a compression attempt that never happened.
					onValidationError?.(
						f.type === "image/gif"
							? t("validationToast.gifTooLargeForAi")
							: t("validationToast.tooLargeForAi"),
					);
					continue;
				}
				accepted.push(shaped);
			}
			if (accepted.length > 0 && mountedRef.current) {
				const next = [...latestFilesRef.current, ...accepted];
				// Claim the new set before yielding, so an accept still in
				// flight appends to this rather than to its own stale capture.
				latestFilesRef.current = next;
				onChange(next);
			}
		},
		[adjustShrinking, onChange, onValidationError, t],
	);

	// Read through a ref so the listener is registered once per target rather
	// than on every render (`onValidationError` is usually an inline arrow).
	const pasteStateRef = useRef({ acceptFiles, disabled });
	useEffect(() => {
		pasteStateRef.current = { acceptFiles, disabled };
	});
	const pastedCountRef = useRef(0);

	useEffect(() => {
		const target = pasteTargetRef?.current;
		if (!target) {
			return;
		}
		const handlePaste = (event: ClipboardEvent) => {
			// Not gated on compression: a paste has no visible disabled state,
			// and acceptFiles already appends overlapping accepts safely.
			if (pasteStateRef.current.disabled || !event.clipboardData) {
				return;
			}
			const images = Array.from(event.clipboardData.files).filter((f) =>
				f.type.startsWith("image/"),
			);
			if (images.length === 0) {
				return;
			}
			// Text copied alongside an image (a document, spreadsheet cells)
			// still pastes into the focused field; only an image-only paste is
			// taken over.
			if (!event.clipboardData.getData("text/plain")) {
				event.preventDefault();
			}
			const firstSequence = pastedCountRef.current + 1;
			pastedCountRef.current += images.length;
			void pasteStateRef.current.acceptFiles(
				images.map((f, i) => nameForPastedImage(f, firstSequence + i)),
			);
		};
		target.addEventListener("paste", handlePaste);
		return () => target.removeEventListener("paste", handlePaste);
	}, [pasteTargetRef]);

	return (
		<div className="space-y-2">
			<AttachmentDropzone
				testId="attachments-field"
				accept="image/png,image/jpeg,image/gif,image/webp"
				ariaLabel={t("dropzoneAriaLabel")}
				dropHint={t("dropHint")}
				pasteHint={pasteTargetRef ? t("pasteHint") : undefined}
				attachButton={t("attachButton")}
				limitsCaption={
					compressing ? t("compressing") : t("limitsCaption")
				}
				// Held closed while an image is being shrunk. Without this the
				// zone looks idle during a multi-second canvas re-encode, and a
				// user who reasonably concludes the drop missed and drops again
				// is exactly the overlap the ref above has to absorb.
				disabled={disabled || compressing}
				onFiles={acceptFiles}
			/>

			{files.length > 0 && (
				<div className="grid grid-cols-[repeat(auto-fill,minmax(5rem,1fr))] gap-2">
					{files.map((f, i) => (
						<Thumb
							key={`${f.name}-${i}-${f.size}`}
							file={f}
							disabled={disabled}
							onRemove={() => {
								const next = [...files];
								next.splice(i, 1);
								onChange(next);
							}}
						/>
					))}
				</div>
			)}
		</div>
	);
}
