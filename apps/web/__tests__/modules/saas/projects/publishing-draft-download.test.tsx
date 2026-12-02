import { DraftDownloadDropdown } from "@saas/projects/components/publishing-suite/DraftDownloadDropdown";
import { embedPublishingAssetImages } from "@saas/projects/components/publishing-suite/publishing-export-images";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	openAsset: vi.fn(),
	renderPdf: vi.fn(),
	renderDocx: vi.fn(),
	download: vi.fn<(blob: Blob, filename: string) => void>(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: { publishingSuite: { openSupportingAsset: mocks.openAsset } },
	},
}));

vi.mock("@saas/projects/lib/markdown-to-document", () => ({
	renderMarkdownToPdf: mocks.renderPdf,
	renderMarkdownToDocx: mocks.renderDocx,
	triggerBlobDownload: mocks.download,
	toSlug: (name: string) => name,
}));

vi.mock("@ui/components/dropdown-menu", () => {
	const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
	return {
		DropdownMenu: Pass,
		DropdownMenuContent: Pass,
		DropdownMenuTrigger: Pass,
		DropdownMenuItem: ({
			children,
			onClick,
		}: {
			children?: ReactNode;
			onClick: () => void;
		}) => (
			<button type="button" onClick={onClick}>
				{children}
			</button>
		),
	};
});

const scope = {
	projectId: "synthetic-project",
	organizationId: "synthetic-org",
	topicId: "synthetic-topic",
};
const topicPath =
	"/app/test/projects/synthetic-project/publishing/synthetic-topic";
const imageId = "00000000-0000-4000-8000-000000000001";
const missingId = "00000000-0000-4000-8000-000000000002";
const originalUrl = window.location.href;
const png =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/0O7w1QAAAABJRU5ErkJggg==";

function reference(label: string, id: string, path = topicPath) {
	return `[${label}](${window.location.origin}${path}#confirmed-asset-${id})`;
}

function readBlob(blob: Blob) {
	return new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = reject;
		reader.readAsText(blob);
	});
}

function jpegWithMetadata() {
	const metadata = "\u0000".repeat(2048);
	const header = "\u00ff\u00d8\u00ff\u00e1\u0008\u0002" + metadata;
	const frame = atob("/9j/wAALCAcIDIABAREA/9k=").slice(2);
	return `data:image/jpeg;base64,${btoa(header + frame)}`;
}

beforeEach(() => {
	vi.resetAllMocks();
	window.history.replaceState(null, "", topicPath);
	mocks.renderPdf.mockResolvedValue(new Blob());
	mocks.renderDocx.mockResolvedValue(new Blob());
});

afterEach(() => {
	window.history.replaceState(null, "", originalUrl);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("Publishing working draft image export", () => {
	it("renders an unreviewed direct image as text without fetching it", async () => {
		const renderer = await vi.importActual<
			typeof import("@saas/projects/lib/markdown-to-document")
		>("@saas/projects/lib/markdown-to-document");
		const network = vi.fn();
		vi.stubGlobal("fetch", network);
		const markdown =
			"# Draft\n\n![Outside image](https://example.com/unreviewed.png)";
		const policy = { allowedImageSources: new Set<string>() };
		await expect(
			renderer.renderMarkdownToPdf(markdown, policy),
		).resolves.toBeInstanceOf(Blob);
		await expect(
			renderer.renderMarkdownToDocx(markdown, "Draft", policy),
		).resolves.toBeInstanceOf(Blob);
		expect(network).not.toHaveBeenCalled();
	});

	it("resolves confirmed image bytes only for PDF and Word", async () => {
		const image = reference("Approved screenshot", imageId);
		const missing = reference("Unavailable screenshot", missingId);
		const unreviewed =
			"![Direct image](https://example.com/unreviewed.png)";
		const markdown = `# Script\n\n${image}\n\n${missing}\n\n${unreviewed}`;
		const rendered = [
			"# Script",
			image,
			`![Approved screenshot](${png})`,
			missing,
			unreviewed,
		].join("\n\n");
		mocks.openAsset.mockImplementation(async ({ assetId }) => {
			if (assetId === missingId) {
				throw new Error("Asset unavailable");
			}
			return { downloadUrl: null, imageDataUrl: png };
		});
		render(
			<DraftDownloadDropdown
				markdown={markdown}
				filename="walkthrough"
				supportingAssetScope={scope}
			/>,
		);
		const user = userEvent.setup();

		await user.click(
			screen.getByRole("button", { name: "Markdown (.md)" }),
		);
		const [file, filename] = mocks.download.mock.calls[0];
		expect(filename).toBe("walkthrough.md");
		expect(await readBlob(file)).toBe(markdown);
		expect(mocks.openAsset).not.toHaveBeenCalled();

		await user.click(screen.getByRole("button", { name: "PDF (.pdf)" }));
		await waitFor(() =>
			expect(mocks.renderPdf).toHaveBeenCalledExactlyOnceWith(rendered, {
				allowedImageSources: new Set([png]),
			}),
		);
		expect(mocks.openAsset).toHaveBeenNthCalledWith(1, {
			...scope,
			assetId: imageId,
			purpose: "export-image",
		});
		expect(mocks.openAsset).toHaveBeenNthCalledWith(2, {
			...scope,
			assetId: missingId,
			purpose: "export-image",
		});

		await user.click(screen.getByRole("button", { name: "Word (.docx)" }));
		await waitFor(() =>
			expect(mocks.renderDocx).toHaveBeenCalledExactlyOnceWith(
				rendered,
				"walkthrough",
				{ allowedImageSources: new Set([png]) },
			),
		);
		expect(mocks.openAsset).toHaveBeenCalledTimes(4);
	});

	it("skips unrelated links and fences and caps image requests", async () => {
		const first = reference("Preview", imageId);
		const wrongTopic = reference(
			"Other topic",
			missingId,
			`${topicPath}-elsewhere`,
		);
		const references = [
			`[Other origin](https://other.invalid${topicPath}#confirmed-asset-${missingId})`,
			wrongTopic,
			`An inline ${reference("other image", missingId)} in prose.`,
			"````md",
			"```",
			reference("Inside code", missingId),
			"````",
			"~~~text",
			reference("Inside tilde fence", missingId),
			"~~~",
			first,
			first,
		];
		for (let index = 3; index <= 9; index++) {
			const id = `00000000-0000-4000-8000-00000000000${index}`;
			references.push(reference(`Image ${index}`, id));
		}
		const markdown = references.join("\r\n");
		const load = vi.fn(async (id: string) =>
			id === imageId ? png : undefined,
		);

		const result = await embedPublishingAssetImages(
			markdown,
			window.location,
			load,
		);

		expect(load).toHaveBeenCalledTimes(6);
		expect(load).not.toHaveBeenCalledWith(missingId);
		expect(result).toBe(
			markdown.replace(first, `${first}\r\n\r\n![Preview](${png})`),
		);
	});

	it("keeps the reference when raster dimensions are too large", async () => {
		const oversizedJpeg = "data:image/jpeg;base64,/9j/wAALCCAAYAABAREA/9k=";
		const markdown = reference("Large image", imageId);
		const browserImage = vi.fn();
		vi.stubGlobal("Image", browserImage);

		await expect(
			embedPublishingAssetImages(
				markdown,
				window.location,
				async () => oversizedJpeg,
			),
		).resolves.toBe(markdown);
		expect(browserImage).not.toHaveBeenCalled();
	});

	it.each([
		["JPEG with metadata", jpegWithMetadata()],
		[
			"lossy WebP",
			"data:image/webp;base64,UklGRhYAAABXRUJQVlA4IAoAAAAwAQCdASqADAgH",
		],
		[
			"lossless WebP",
			"data:image/webp;base64,UklGRhEAAABXRUJQVlA4TAUAAAAvf8zBAQ==",
		],
		[
			"extended WebP",
			"data:image/webp;base64,UklGRhYAAABXRUJQVlA4WAoAAAAAAAAAfwwABwcA",
		],
	])("converts %s into a bounded PNG", async (_format, source) => {
		const decode = vi.fn(async () => {});
		class RasterImage {
			naturalWidth = 3200;
			naturalHeight = 1800;
			decode = decode;
		}
		const drawImage = vi.fn();
		const canvas = document.createElement("canvas");
		Object.defineProperty(canvas, "getContext", {
			value: () => ({ drawImage }),
		});
		vi.stubGlobal("Image", RasterImage);
		vi.spyOn(document, "createElement").mockReturnValue(canvas);
		const encode = vi.spyOn(canvas, "toDataURL").mockReturnValue(png);
		const markdown = reference("Screenshot", imageId);

		await expect(
			embedPublishingAssetImages(
				markdown,
				window.location,
				async () => source,
			),
		).resolves.toBe(`${markdown}\n\n![Screenshot](${png})`);
		expect(decode).toHaveBeenCalledTimes(1);
		expect(drawImage).toHaveBeenCalledWith(
			expect.any(RasterImage),
			0,
			0,
			1600,
			900,
		);
		expect(encode).toHaveBeenCalledWith("image/png");
	});
});
