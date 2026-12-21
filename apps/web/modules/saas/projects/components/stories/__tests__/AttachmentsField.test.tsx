import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { useRef } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

// `vitest.setup.ts` ships a global next-intl mock whose `useTranslations`
// returns `(key) => key`. AttachmentsField now consumes
// `projects.stories.create.attachments.*`, and the assertions below match
// against the rendered English strings (e.g. `/PNG · JPEG · GIF · WebP/`).
// Override the global mock with one that resolves keys via the English
// dictionary and interpolates `{name}` for the remove-button aria-label.
// `NextIntlClientProvider` remains a no-op pass-through (consistent with
// the global mock); tests wrap renders in it to mirror the production tree
// and to be forward-compatible with future provider-driven helpers.
vi.mock("next-intl", () => {
	const dictionary: Record<string, string> = {
		dropHint: "Drop images here",
		attachButton: "Attach images",
		limitsCaption: "PNG · JPEG · GIF · WebP · up to 5 MB each",
		removeAriaLabel: "Remove attachment {name}",
		dropzoneAriaLabel: "Attach images — drop here or press Enter to browse",
		"validationToast.unsupportedType":
			"Unsupported image type. Use PNG, JPEG, GIF, or WebP.",
		"validationToast.tooLarge": "File too large. Maximum size is 5 MB.",
		pasteHint: "or paste an image from the clipboard",
	};
	const interpolate = (
		template: string,
		params?: Record<string, unknown>,
	) => {
		if (!params) {
			return template;
		}
		return template.replace(/\{(\w+)\}/g, (_m, k: string) =>
			params[k] !== undefined ? String(params[k]) : `{${k}}`,
		);
	};
	return {
		useTranslations:
			(_namespace?: string) =>
			(key: string, params?: Record<string, unknown>) => {
				const template = dictionary[key];
				if (template) {
					return interpolate(template, params);
				}
				return interpolate(key, params);
			},
		useLocale: () => "en",
		useFormatter: () => ({
			dateTime: (d: Date) => d.toISOString(),
			number: (n: number) => String(n),
			relativeTime: (d: Date) => d.toISOString(),
		}),
		useMessages: () => ({}),
		NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
			children,
	};
});

// Pass-through by default; one paste test holds a compression open to prove
// that a second paste landing meanwhile is not lost.
vi.mock("../../../lib/image-upload-utils", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../../../lib/image-upload-utils")
		>();
	return {
		...actual,
		compressImageToBudget: vi.fn(actual.compressImageToBudget),
	};
});

import { NextIntlClientProvider } from "next-intl";
import { compressImageToBudget } from "../../../lib/image-upload-utils";
import { AttachmentsField } from "../AttachmentsField";

beforeAll(() => {
	(globalThis.URL.createObjectURL as unknown) = vi.fn(() => "blob:fake-url");
	(globalThis.URL.revokeObjectURL as unknown) = vi.fn();
});

function makeFile(name: string, type: string, sizeBytes = 1024): File {
	return new File([new Uint8Array(sizeBytes)], name, { type });
}

function renderWithI18n(ui: React.ReactElement) {
	return render(
		<NextIntlClientProvider locale="en" messages={{}}>
			{ui}
		</NextIntlClientProvider>,
	);
}

describe("AttachmentsField", () => {
	it("renders a caption when empty and no thumbnails", () => {
		renderWithI18n(<AttachmentsField files={[]} onChange={vi.fn()} />);
		expect(
			screen.getByText(/PNG · JPEG · GIF · WebP · up to 5 MB/i),
		).toBeInTheDocument();
		expect(screen.queryAllByRole("img")).toHaveLength(0);
	});

	it("renders one thumbnail per file in order", () => {
		const a = makeFile("a.png", "image/png");
		const b = makeFile("b.png", "image/png");
		renderWithI18n(<AttachmentsField files={[a, b]} onChange={vi.fn()} />);
		const imgs = screen.getAllByRole("img");
		expect(imgs).toHaveLength(2);
		expect(imgs[0]).toHaveAttribute("alt", "a.png");
		expect(imgs[1]).toHaveAttribute("alt", "b.png");
	});

	it("calls onChange with the picked file via the file picker", async () => {
		const onChange = vi.fn();
		renderWithI18n(<AttachmentsField files={[]} onChange={onChange} />);
		const input = screen.getByTestId(
			"attachments-field-input",
		) as HTMLInputElement;
		const file = makeFile("a.png", "image/png");
		await userEvent.upload(input, file);
		expect(onChange).toHaveBeenCalledWith([file]);
	});

	it("rejects unsupported MIME with a validation callback (does not call onChange)", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		renderWithI18n(
			<AttachmentsField
				files={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		const input = screen.getByTestId(
			"attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(input, makeFile("a.bmp", "image/bmp"), {
			applyAccept: false,
		});
		expect(onChange).not.toHaveBeenCalled();
		expect(onValidationError).toHaveBeenCalledWith(
			expect.stringMatching(/Unsupported image type/),
		);
	});

	it("rejects oversized files", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		renderWithI18n(
			<AttachmentsField
				files={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		const input = screen.getByTestId(
			"attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(
			input,
			makeFile("big.png", "image/png", 6 * 1024 * 1024),
		);
		expect(onChange).not.toHaveBeenCalled();
		expect(onValidationError).toHaveBeenCalledWith(
			expect.stringMatching(/File too large/),
		);
	});

	it("removes a file when the user clicks ✕", async () => {
		const a = makeFile("a.png", "image/png");
		const b = makeFile("b.png", "image/png");
		const onChange = vi.fn();
		renderWithI18n(<AttachmentsField files={[a, b]} onChange={onChange} />);
		const removeButtons = screen.getAllByLabelText(/Remove attachment/i);
		await userEvent.click(removeButtons[0]);
		expect(onChange).toHaveBeenCalledWith([b]);
	});

	it("accepts a drop with multiple images", async () => {
		const onChange = vi.fn();
		renderWithI18n(<AttachmentsField files={[]} onChange={onChange} />);
		const dropzone = screen.getByTestId("attachments-field-dropzone");
		const dt = new DataTransfer();
		dt.items.add(makeFile("a.png", "image/png"));
		dt.items.add(makeFile("b.png", "image/png"));
		fireEvent.drop(dropzone, { dataTransfer: dt });
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		const accepted = onChange.mock.calls[0][0] as File[];
		expect(accepted.map((f) => f.name)).toEqual(["a.png", "b.png"]);
	});

	it("dropzone is keyboard-reachable (role=button, tabIndex=0, aria-label)", () => {
		renderWithI18n(<AttachmentsField files={[]} onChange={vi.fn()} />);
		const dz = screen.getByTestId("attachments-field-dropzone");
		expect(dz).toHaveAttribute("role", "button");
		expect(dz).toHaveAttribute("tabindex", "0");
		expect(dz).toHaveAttribute("aria-label");
	});

	it("opens the file picker when the dropzone receives Enter via keyboard", async () => {
		const onChange = vi.fn();
		renderWithI18n(<AttachmentsField files={[]} onChange={onChange} />);
		const dz = screen.getByTestId("attachments-field-dropzone");
		const input = screen.getByTestId(
			"attachments-field-input",
		) as HTMLInputElement;

		const clickSpy = vi.spyOn(input, "click");
		dz.focus();
		await userEvent.keyboard("{Enter}");
		expect(clickSpy).toHaveBeenCalledTimes(1);
	});

	it("dropzone is not focusable when disabled (tabIndex=-1)", () => {
		renderWithI18n(
			<AttachmentsField files={[]} onChange={vi.fn()} disabled />,
		);
		const dz = screen.getByTestId("attachments-field-dropzone");
		expect(dz).toHaveAttribute("tabindex", "-1");
	});
});

// jsdom has no real ClipboardEvent payload, so attach one by hand.
function makePasteEvent(files: File[], text = ""): Event {
	const event = new Event("paste", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "clipboardData", {
		value: {
			files: Object.assign([...files], {
				item: (i: number) => files[i] ?? null,
			}),
			getData: (format: string) => (format === "text/plain" ? text : ""),
		},
	});
	return event;
}

function PasteHarness(
	props: Omit<
		React.ComponentProps<typeof AttachmentsField>,
		"pasteTargetRef"
	>,
) {
	const ref = useRef<HTMLDivElement>(null);
	return (
		<div ref={ref}>
			<textarea data-testid="paste-text" />
			<AttachmentsField {...props} pasteTargetRef={ref} />
		</div>
	);
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function paste(files: File[], text = ""): Event {
	const event = makePasteEvent(files, text);
	fireEvent(screen.getByTestId("paste-text"), event);
	return event;
}

describe("AttachmentsField paste", () => {
	it("adds a pasted image and takes over the paste", async () => {
		const onChange = vi.fn();
		renderWithI18n(<PasteHarness files={[]} onChange={onChange} />);
		const event = paste([makeFile("shot.png", "image/png")]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		expect(
			(onChange.mock.calls[0][0] as File[]).map((f) => f.name),
		).toEqual(["shot.png"]);
		expect(event.defaultPrevented).toBe(true);
	});

	it("appends a second paste to the first", async () => {
		const onChange = vi.fn();
		const { rerender } = renderWithI18n(
			<PasteHarness files={[]} onChange={onChange} />,
		);
		paste([makeFile("a.png", "image/png")]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		const first = onChange.mock.calls[0][0] as File[];
		rerender(
			<NextIntlClientProvider locale="en" messages={{}}>
				<PasteHarness files={first} onChange={onChange} />
			</NextIntlClientProvider>,
		);
		paste([makeFile("b.png", "image/png")]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
		expect(
			(onChange.mock.calls[1][0] as File[]).map((f) => f.name),
		).toEqual(["a.png", "b.png"]);
	});

	it("reports busy within the paste event itself, before any re-render", async () => {
		const mocked = vi.mocked(compressImageToBudget);
		let release: (() => void) | undefined;
		mocked.mockImplementationOnce(
			(file: File) =>
				new Promise((resolve) => {
					release = () => resolve({ file, withinBudget: true });
				}) as ReturnType<typeof compressImageToBudget>,
		);
		const onBusyChange = vi.fn();
		renderWithI18n(
			<PasteHarness
				files={[]}
				onChange={vi.fn()}
				onBusyChange={onBusyChange}
			/>,
		);
		// Dispatched outside act on purpose: a busy report deferred to an
		// effect would not have run yet when the next click arrives.
		screen
			.getByTestId("paste-text")
			.dispatchEvent(makePasteEvent([makeFile("now.png", "image/png")]));
		expect(onBusyChange).toHaveBeenLastCalledWith(true);
		await act(async () => {
			release?.();
			await flush();
		});
		expect(onBusyChange).toHaveBeenLastCalledWith(false);
	});

	it("keeps a reopened field busy when a shrink from before closing finishes", async () => {
		const mocked = vi.mocked(compressImageToBudget);
		const releases: Array<() => void> = [];
		const hold = (file: File) =>
			new Promise((resolve) => {
				releases.push(() => resolve({ file, withinBudget: true }));
			}) as ReturnType<typeof compressImageToBudget>;
		mocked.mockImplementationOnce(hold).mockImplementationOnce(hold);
		const onBusyChange = vi.fn();
		const first = renderWithI18n(
			<PasteHarness
				files={[]}
				onChange={vi.fn()}
				onBusyChange={onBusyChange}
			/>,
		);
		paste([makeFile("before-close.png", "image/png")]);
		await waitFor(() => expect(releases).toHaveLength(1));
		first.unmount();
		renderWithI18n(
			<PasteHarness
				files={[]}
				onChange={vi.fn()}
				onBusyChange={onBusyChange}
			/>,
		);
		paste([makeFile("after-reopen.png", "image/png")]);
		await waitFor(() => expect(releases).toHaveLength(2));
		expect(onBusyChange).toHaveBeenLastCalledWith(true);
		await act(async () => {
			releases[0]();
			await flush();
		});
		expect(onBusyChange).toHaveBeenLastCalledWith(true);
		await act(async () => {
			releases[1]();
			await flush();
		});
		expect(onBusyChange).toHaveBeenLastCalledWith(false);
	});

	it("drops an image that finishes shrinking after the field is closed", async () => {
		const mocked = vi.mocked(compressImageToBudget);
		let release: (() => void) | undefined;
		mocked.mockImplementationOnce(
			(file: File) =>
				new Promise((resolve) => {
					release = () => resolve({ file, withinBudget: true });
				}) as ReturnType<typeof compressImageToBudget>,
		);
		const onChange = vi.fn();
		const { unmount } = renderWithI18n(
			<PasteHarness files={[]} onChange={onChange} />,
		);
		paste([makeFile("late.png", "image/png")]);
		await waitFor(() => expect(release).toBeDefined());
		unmount();
		release?.();
		await act(async () => {
			await flush();
		});
		expect(onChange).not.toHaveBeenCalled();
	});

	it("keeps both images when a paste lands while the first is still compressing", async () => {
		const mocked = vi.mocked(compressImageToBudget);
		let release: (() => void) | undefined;
		mocked.mockImplementationOnce(
			(file: File) =>
				new Promise((resolve) => {
					release = () => resolve({ file, withinBudget: true });
				}) as ReturnType<typeof compressImageToBudget>,
		);
		const onChange = vi.fn();
		renderWithI18n(<PasteHarness files={[]} onChange={onChange} />);
		paste([makeFile("slow.png", "image/png")]);
		await waitFor(() => expect(release).toBeDefined());
		paste([makeFile("fast.png", "image/png")]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		release?.();
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
		expect(
			(onChange.mock.calls[1][0] as File[]).map((f) => f.name),
		).toEqual(["fast.png", "slow.png"]);
	});

	it("stays busy until the last of two overlapping pastes has been shrunk", async () => {
		const mocked = vi.mocked(compressImageToBudget);
		const releases: Array<() => void> = [];
		const hold = (file: File) =>
			new Promise((resolve) => {
				releases.push(() => resolve({ file, withinBudget: true }));
			}) as ReturnType<typeof compressImageToBudget>;
		mocked.mockImplementationOnce(hold).mockImplementationOnce(hold);
		const onBusyChange = vi.fn();
		const onChange = vi.fn();
		renderWithI18n(
			<PasteHarness
				files={[]}
				onChange={onChange}
				onBusyChange={onBusyChange}
			/>,
		);
		paste([makeFile("one.png", "image/png")]);
		paste([makeFile("two.png", "image/png")]);
		await waitFor(() => expect(releases).toHaveLength(2));
		expect(onBusyChange).toHaveBeenLastCalledWith(true);
		releases[0]();
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		await act(async () => {});
		expect(onBusyChange).toHaveBeenLastCalledWith(true);
		releases[1]();
		await waitFor(() =>
			expect(onBusyChange).toHaveBeenLastCalledWith(false),
		);
	});

	it("gives two separate pastes of a generic name different names", async () => {
		const onChange = vi.fn();
		const { rerender } = renderWithI18n(
			<PasteHarness files={[]} onChange={onChange} />,
		);
		paste([makeFile("image.png", "image/png")]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		const first = onChange.mock.calls[0][0] as File[];
		rerender(
			<NextIntlClientProvider locale="en" messages={{}}>
				<PasteHarness files={first} onChange={onChange} />
			</NextIntlClientProvider>,
		);
		paste([makeFile("image.png", "image/png")]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
		const [a, b] = (onChange.mock.calls[1][0] as File[]).map((f) => f.name);
		expect(a).not.toBe(b);
	});

	it("rejects an oversized pasted image with the same message as a drop", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		renderWithI18n(
			<PasteHarness
				files={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		paste([makeFile("big.png", "image/png", 6 * 1024 * 1024)]);
		await waitFor(() =>
			expect(onValidationError).toHaveBeenCalledWith(
				expect.stringMatching(/File too large/),
			),
		);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("rejects an unsupported pasted image type", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		renderWithI18n(
			<PasteHarness
				files={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		paste([makeFile("old.bmp", "image/bmp")]);
		await waitFor(() =>
			expect(onValidationError).toHaveBeenCalledWith(
				expect.stringMatching(/Unsupported image type/),
			),
		);
		expect(onChange).not.toHaveBeenCalled();
	});

	it("leaves a text-only paste alone", async () => {
		const onChange = vi.fn();
		renderWithI18n(<PasteHarness files={[]} onChange={onChange} />);
		const event = paste([], "hello");
		await flush();
		expect(onChange).not.toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(false);
	});

	it("lets the text of a mixed paste through and adds the image", async () => {
		const onChange = vi.fn();
		renderWithI18n(<PasteHarness files={[]} onChange={onChange} />);
		const event = paste([makeFile("cells.png", "image/png")], "A1\tB1");
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		expect(event.defaultPrevented).toBe(false);
	});

	it("ignores a paste while disabled", async () => {
		const onChange = vi.fn();
		renderWithI18n(
			<PasteHarness files={[]} onChange={onChange} disabled />,
		);
		const event = paste([makeFile("shot.png", "image/png")]);
		await flush();
		expect(onChange).not.toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(false);
	});

	it("ignores a paste of non-image files only", async () => {
		const onChange = vi.fn();
		renderWithI18n(<PasteHarness files={[]} onChange={onChange} />);
		const event = paste([makeFile("notes.pdf", "application/pdf")]);
		await flush();
		expect(onChange).not.toHaveBeenCalled();
		expect(event.defaultPrevented).toBe(false);
	});

	it("gives generic clipboard names a unique generated name and keeps real names", async () => {
		const onChange = vi.fn();
		renderWithI18n(<PasteHarness files={[]} onChange={onChange} />);
		paste([
			makeFile("image.png", "image/png"),
			makeFile("image.jpeg", "image/jpeg"),
			makeFile("", "image/png"),
			makeFile("photo.png", "image/png"),
		]);
		await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
		const names = (onChange.mock.calls[0][0] as File[]).map((f) => f.name);
		expect(names[0]).toMatch(/^pasted-image-\d+-\d+\.png$/);
		expect(names[1]).toMatch(/^pasted-image-\d+-\d+\.jpg$/);
		expect(names[2]).toMatch(/^pasted-image-\d+-\d+\.png$/);
		expect(names[3]).toBe("photo.png");
		expect(new Set(names).size).toBe(4);
	});

	it("shows the paste hint as part of the dropzone's description only when paste is wired", () => {
		const { unmount } = renderWithI18n(
			<AttachmentsField files={[]} onChange={vi.fn()} />,
		);
		expect(
			screen.queryByText("or paste an image from the clipboard"),
		).not.toBeInTheDocument();
		unmount();
		renderWithI18n(<PasteHarness files={[]} onChange={vi.fn()} />);
		expect(
			screen.getByTestId("attachments-field-dropzone"),
		).toHaveAccessibleDescription("or paste an image from the clipboard");
	});
});
