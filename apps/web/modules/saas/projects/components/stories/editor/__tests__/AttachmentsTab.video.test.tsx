import { ORPCError } from "@orpc/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentValidationError } from "../../../../lib/attachment-upload-utils";
import type { UserStory } from "../../../../lib/stories/types";
import { AttachmentsTab } from "../AttachmentsTab";

// Fizzy #1646: video attachments play in a dialog, uploads show progress, and
// a failed upload can be retried.

const { uploadStoryAttachment, listAttachments } = vi.hoisted(() => ({
	uploadStoryAttachment: vi.fn(),
	listAttachments: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { stories: { listAttachments } } },
}));

vi.mock("../../../../lib/attachment-upload-utils", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../../../lib/attachment-upload-utils")
		>();
	return { ...actual, uploadStoryAttachment };
});

const row = (over: Record<string, unknown>) => ({
	designation: "LOCKED",
	source: "FABRIC",
	sourceTool: null,
	promotedAt: null,
	externalAuthor: null,
	externalCreatedAt: null,
	createdAt: new Date(0),
	sizeBytes: 4096,
	...over,
});

const wrap = (ui: React.ReactNode) => (
	<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>
);
const props = {
	story: { id: "s1", description: "" } as unknown as UserStory,
	projectId: "p1",
	organizationId: null as string | null,
};

beforeEach(() => {
	vi.clearAllMocks();
	listAttachments.mockResolvedValue({
		attachments: [
			row({
				id: "v1",
				filename: "repro.mp4",
				mimeType: "video/mp4",
				downloadUrl: "https://dl/v1",
			}),
			row({
				id: "d1",
				filename: "spec.pdf",
				mimeType: "application/pdf",
				downloadUrl: "https://dl/d1",
			}),
		],
	});
});

describe("AttachmentsTab video attachments", () => {
	it("opens a video in a player dialog fed by the download URL", async () => {
		render(wrap(<AttachmentsTab {...props} canEdit={false} />));
		fireEvent.click(
			await screen.findByRole("button", { name: "Play repro.mp4" }),
		);
		const dialog = await screen.findByRole("dialog");
		const video = dialog.querySelector("video");
		expect(video).toHaveAttribute("src", "https://dl/v1");
		expect(video).toHaveAttribute("controls");
		// Download stays available inside the dialog as the fallback.
		expect(
			within(dialog).getByRole("link", { name: /download repro\.mp4/i }),
		).toHaveAttribute("href", "https://dl/v1");
	});

	it.each([
		["an unsupported format", 4, /can't be played in your browser/i],
		["a file that can't be loaded", 2, /couldn't be loaded/i],
	])("shows a fallback message for %s", async (_label, code, message) => {
		render(wrap(<AttachmentsTab {...props} canEdit={false} />));
		fireEvent.click(
			await screen.findByRole("button", { name: "Play repro.mp4" }),
		);
		const dialog = await screen.findByRole("dialog");
		const video = dialog.querySelector("video");
		if (!video) {
			throw new Error("video element missing");
		}
		Object.defineProperty(video, "error", { value: { code } });
		fireEvent.error(video);
		expect(await within(dialog).findByText(message)).toBeInTheDocument();
		expect(dialog.querySelector("video")).toBeNull();
		expect(
			within(dialog).getByRole("link", { name: /download repro\.mp4/i }),
		).toBeInTheDocument();
	});

	it("re-signs an old list's download URL before playing", async () => {
		render(wrap(<AttachmentsTab {...props} canEdit={false} />));
		const play = await screen.findByRole("button", {
			name: "Play repro.mp4",
		});
		listAttachments.mockResolvedValue({
			attachments: [
				row({
					id: "v1",
					filename: "repro.mp4",
					mimeType: "video/mp4",
					downloadUrl: "https://dl/v1-fresh",
				}),
			],
		});
		const now = Date.now();
		const clock = vi
			.spyOn(Date, "now")
			.mockReturnValue(now + 51 * 60 * 1000);
		try {
			fireEvent.click(play);
			const dialog = await screen.findByRole("dialog");
			expect(dialog.querySelector("video")).toHaveAttribute(
				"src",
				"https://dl/v1-fresh",
			);
		} finally {
			clock.mockRestore();
		}
	});

	it("does not offer playback for non-video files", async () => {
		render(wrap(<AttachmentsTab {...props} canEdit={false} />));
		await screen.findByText("spec.pdf");
		expect(
			screen.queryByRole("button", { name: /play spec\.pdf/i }),
		).not.toBeInTheDocument();
	});

	it("shows per-file upload progress while the upload is in flight", async () => {
		let finish: () => void = () => {};
		uploadStoryAttachment.mockImplementationOnce(
			({ onProgress }: { onProgress: (p: number) => void }) => {
				onProgress(42);
				return new Promise<void>((resolve) => {
					finish = resolve;
				});
			},
		);
		const { container } = render(
			wrap(<AttachmentsTab {...props} canEdit={true} />),
		);
		await screen.findByText("spec.pdf");
		const input = container.querySelector(
			'input[type="file"]',
		) as HTMLInputElement;
		fireEvent.change(input, {
			target: {
				files: [new File(["x"], "clip.mp4", { type: "video/mp4" })],
			},
		});
		expect(
			await screen.findByText("Uploading clip.mp4… 42%"),
		).toBeInTheDocument();
		finish();
		await waitFor(() =>
			expect(screen.queryByText(/clip\.mp4/)).not.toBeInTheDocument(),
		);
	});

	it.each([
		[
			"the client size pre-check",
			() => new AttachmentValidationError("File must be at most 200MB"),
		],
		[
			"a server BAD_REQUEST",
			() =>
				new ORPCError("BAD_REQUEST", {
					message: "File size must be at most 200MB",
				}),
		],
	])(
		"offers no Retry when %s refuses the file",
		async (_label, makeError) => {
			uploadStoryAttachment.mockRejectedValueOnce(makeError());
			const { container } = render(
				wrap(<AttachmentsTab {...props} canEdit={true} />),
			);
			await screen.findByText("spec.pdf");
			const input = container.querySelector(
				'input[type="file"]',
			) as HTMLInputElement;
			fireEvent.change(input, {
				target: {
					files: [new File(["x"], "huge.mp4", { type: "video/mp4" })],
				},
			});
			expect(
				await screen.findByText(/huge\.mp4: .*at most 200MB/),
			).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: /retry uploading/i }),
			).not.toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Dismiss huge.mp4" }),
			).toBeInTheDocument();
		},
	);

	it("lets a failed upload be retried with the same file", async () => {
		uploadStoryAttachment.mockImplementationOnce(
			async ({ onProgress }: { onProgress: (p: number) => void }) => {
				onProgress(42);
				throw new Error("Network error");
			},
		);
		uploadStoryAttachment.mockImplementationOnce(async () => ({}));

		const { container } = render(
			wrap(<AttachmentsTab {...props} canEdit={true} />),
		);
		await screen.findByText("spec.pdf");
		const input = container.querySelector(
			'input[type="file"]',
		) as HTMLInputElement;
		const file = new File(["x"], "clip.mp4", { type: "video/mp4" });
		fireEvent.change(input, { target: { files: [file] } });

		fireEvent.click(
			await screen.findByRole("button", {
				name: "Retry uploading clip.mp4",
			}),
		);
		await waitFor(() =>
			expect(uploadStoryAttachment).toHaveBeenCalledTimes(2),
		);
		expect(uploadStoryAttachment.mock.calls[1][0].file).toBe(file);
		await waitFor(() =>
			expect(screen.queryByText(/clip\.mp4/)).not.toBeInTheDocument(),
		);
	});
});
