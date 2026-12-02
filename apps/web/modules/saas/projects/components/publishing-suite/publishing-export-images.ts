import { readImageDimensions } from "../../lib/document-export-helpers";

const MAX_IMAGES = 6;
const MAX_BASE64_LENGTH = 4 * 1024 * 1024;
const MAX_JPEG_HEADER_CHARACTERS = 128 * 1024;
const MAX_SOURCE_DIMENSION = 6144;
const MAX_SOURCE_PIXELS = 16 * 1024 * 1024;
const MAX_CANVAS_DIMENSION = 1600;
const PNG_PREFIX = "data:image/png;base64,";
const RASTER_DATA_URL =
	/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const REFERENCE_LINE = /^\[([^[\]<>\\]+)\]\((https?:\/\/\S+)\)$/;
const ASSET_HASH =
	/^#confirmed-asset-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function readReference(line: string, topicUrl: string) {
	const [, label, href] = REFERENCE_LINE.exec(line) ?? [];
	if (!label || !href?.startsWith(topicUrl)) {
		return null;
	}
	const id = ASSET_HASH.exec(href.slice(topicUrl.length))?.[1]?.toLowerCase();
	return id ? { id, label } : null;
}

function withinSourceBounds(width: number, height: number) {
	return (
		width > 0 &&
		height > 0 &&
		Math.max(width, height) <= MAX_SOURCE_DIMENSION &&
		width * height <= MAX_SOURCE_PIXELS
	);
}

async function asPng(dataUrl: string) {
	if (dataUrl.length > MAX_BASE64_LENGTH + "data:image/jpeg;base64,".length) {
		return undefined;
	}
	const base64 = RASTER_DATA_URL.exec(dataUrl)?.[1];
	if (!base64 || base64.length > MAX_BASE64_LENGTH) {
		return undefined;
	}
	const dimensions = readImageDimensions(
		dataUrl,
		dataUrl.startsWith("data:image/jpeg;")
			? MAX_JPEG_HEADER_CHARACTERS
			: undefined,
	);
	if (
		!dimensions ||
		!withinSourceBounds(dimensions.width, dimensions.height)
	) {
		return undefined;
	}
	if (dataUrl.startsWith(PNG_PREFIX)) {
		return dataUrl;
	}

	const image = new Image();
	image.src = dataUrl;
	await image.decode();
	const { naturalWidth: width, naturalHeight: height } = image;
	if (!withinSourceBounds(width, height)) {
		return undefined;
	}
	const scale = Math.min(1, MAX_CANVAS_DIMENSION / Math.max(width, height));
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, Math.round(width * scale));
	canvas.height = Math.max(1, Math.round(height * scale));
	const context = canvas.getContext("2d");
	if (!context) {
		return undefined;
	}
	context.drawImage(image, 0, 0, canvas.width, canvas.height);
	const png = canvas.toDataURL("image/png");
	return png.startsWith(PNG_PREFIX) &&
		png.length <= MAX_BASE64_LENGTH + PNG_PREFIX.length
		? png
		: undefined;
}

/** Resolve stable topic links only in the temporary document rendering input. */
export async function embedPublishingAssetImages(
	markdown: string,
	topic: Pick<Location, "origin" | "pathname">,
	loadImage: (assetId: string) => Promise<string | undefined>,
	allowedImageSources?: Set<string>,
) {
	const topicUrl = `${topic.origin}${topic.pathname}`;
	const lines = markdown.split(/(\r?\n)/);
	const seen = new Set<string>();
	let fence: string | undefined;
	for (let index = 0; index < lines.length; index += 2) {
		const line = lines[index] ?? "";
		const [, marker, suffix] = FENCE_LINE.exec(line) ?? [];
		if (fence) {
			if (
				marker?.startsWith(fence.charAt(0)) &&
				marker.length >= fence.length &&
				!suffix?.trim()
			) {
				fence = undefined;
			}
			continue;
		}
		if (marker) {
			fence = marker;
			continue;
		}
		const reference = readReference(line, topicUrl);
		if (!reference || seen.has(reference.id)) {
			continue;
		}
		seen.add(reference.id);
		try {
			const image = await loadImage(reference.id);
			const png = image ? await asPng(image) : undefined;
			if (png) {
				allowedImageSources?.add(png);
				const newline = lines[index + 1] ?? "\n";
				lines[index] =
					`${line}${newline}${newline}![${reference.label}](${png})`;
			}
		} catch {
			// Keep the stable reference when the source cannot be exported.
		}
		if (seen.size >= MAX_IMAGES) {
			break;
		}
	}
	return lines.join("");
}
