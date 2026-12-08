/**
 * The meeting transcript files a project accepts (Fizzy #1877).
 *
 * A separate vocabulary from `context-upload`, on purpose: that list is about
 * documents, and neither `.vtt` nor a 25 MB limit belongs on it. Every surface
 * that names a format or a limit reads it from here, for the reason given in
 * docs/solutions/conventions/accept-and-validation-share-one-vocabulary.md.
 */

export const TRANSCRIPT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** `metadata.provider` on the context row of an uploaded transcript. */
export const UPLOADED_TRANSCRIPT_PROVIDER = "file-upload";

/**
 * `metadata.provider` on the context row of a transcript imported from a
 * connected OneDrive folder (Fizzy #3507). The file is read the way an upload
 * is, so the same limits and formats apply.
 */
export const ONEDRIVE_TRANSCRIPT_PROVIDER = "onedrive-folder";

/**
 * A transcript context whose file goes through the upload's ingest, whichever
 * way the file arrived. A retry must send both kinds back there.
 */
export function isTranscriptFileProvider(provider: unknown): boolean {
	return (
		provider === UPLOADED_TRANSCRIPT_PROVIDER ||
		provider === ONEDRIVE_TRANSCRIPT_PROVIDER
	);
}

/**
 * Shown before a folder connection completes, in the card's own words. A
 * folder connected now transcribes its MP4 recordings too (Fizzy #3634), and
 * the person connecting it is told so here.
 */
export const TRANSCRIPT_FOLDER_IMPORT_DISCLOSURE =
	"Existing and future supported transcripts in these folders will be imported. MP4 recordings are transcribed with your organization's AI provider.";

/**
 * The end of a meeting recording's name in a connected folder (Fizzy #3634),
 * for a database query matching it case-insensitively.
 */
export const TRANSCRIPT_RECORDING_NAME_SUFFIX = ".mp4";

/**
 * A meeting recording a connected folder transcribes rather than reads: an
 * MP4 file, whatever the case of its extension.
 */
export function isTranscriptRecording(filename: string): boolean {
	return (
		filename.length > TRANSCRIPT_RECORDING_NAME_SUFFIX.length &&
		filename.toLowerCase().endsWith(TRANSCRIPT_RECORDING_NAME_SUFFIX)
	);
}

export const TRANSCRIPT_UPLOAD_FORMATS = {
	txt: "text/plain",
	vtt: "text/vtt",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	md: "text/markdown",
} as const;

export type TranscriptUploadFormat = keyof typeof TRANSCRIPT_UPLOAD_FORMATS;

const EXTENSIONS = Object.keys(TRANSCRIPT_UPLOAD_FORMATS).map(
	(format) => `.${format}`,
);

/** ".txt, .vtt, .docx, .md", for messages. */
export const TRANSCRIPT_UPLOAD_FORMAT_LIST: string = EXTENSIONS.join(", ");

/** ".txt,.vtt,.docx,.md", for a file input's `accept`. */
export const TRANSCRIPT_UPLOAD_ACCEPT_ATTR: string = EXTENSIONS.join(",");

/**
 * The format of a file, from its name alone. A browser reports nothing useful
 * for `.vtt`, so the reported MIME type is not consulted. Null when the name
 * has no extension or one this surface does not accept.
 */
export function transcriptUploadFormatOf(
	filename: string,
): TranscriptUploadFormat | null {
	const dot = filename.lastIndexOf(".");
	if (dot <= 0) {
		return null;
	}
	const extension = filename.slice(dot + 1).toLowerCase();
	// `hasOwn`, not `in`: "standup.constructor" would otherwise pass as a format.
	return Object.hasOwn(TRANSCRIPT_UPLOAD_FORMATS, extension)
		? (extension as TranscriptUploadFormat)
		: null;
}
