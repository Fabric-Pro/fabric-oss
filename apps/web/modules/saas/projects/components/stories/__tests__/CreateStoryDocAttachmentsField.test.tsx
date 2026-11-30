import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

// Resolve the `projects.stories.create.docAttachments.*` keys from the shipped
// English file, so the caption and the refusal tested are the ones users read.
vi.mock("next-intl", async () => {
	const { default: en } = await import("@repo/i18n/translations/en.json");
	const { validationToast, ...labels } =
		en.projects.stories.create.docAttachments;
	const dictionary: Record<string, string> = {
		...labels,
		"validationToast.unsupportedType": validationToast.unsupportedType,
		"validationToast.tooLarge": validationToast.tooLarge,
	};
	const interpolate = (t: string, p?: Record<string, unknown>) =>
		!p
			? t
			: t.replace(/\{(\w+)\}/g, (_m, k: string) =>
					p[k] !== undefined ? String(p[k]) : `{${k}}`,
				);
	return {
		useTranslations:
			(_ns?: string) =>
			(key: string, params?: Record<string, unknown>) => {
				const t = dictionary[key];
				return t ? interpolate(t, params) : interpolate(key, params);
			},
		useLocale: () => "en",
		NextIntlClientProvider: ({ children }: { children: React.ReactNode }) =>
			children,
	};
});

import type { PendingDocAttachment } from "../../../lib/text-attachment-validation";
import { CreateStoryDocAttachmentsField } from "../CreateStoryDocAttachmentsField";

const DOCX =
	"application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function makeFile(name: string, type: string, sizeBytes = 1024): File {
	const f = new File([""], name, { type });
	Object.defineProperty(f, "size", { value: sizeBytes });
	return f;
}
function pending(name: string, type = DOCX): PendingDocAttachment {
	return { file: makeFile(name, type), designation: "UNLOCKED" };
}

describe("CreateStoryDocAttachmentsField", () => {
	it("renders the caption when empty", () => {
		render(
			<CreateStoryDocAttachmentsField items={[]} onChange={vi.fn()} />,
		);
		expect(
			screen.getByText(/PDF · DOCX · XLSX · MD · TXT · EXCALIDRAW/),
		).toBeInTheDocument();
	});

	it("adds a picked .pdf with the default Context only designation", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		render(
			<CreateStoryDocAttachmentsField
				items={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		await userEvent.upload(
			screen.getByTestId("doc-attachments-field-input"),
			makeFile("brief.pdf", "application/pdf"),
		);
		expect(onValidationError).not.toHaveBeenCalled();
		const next = onChange.mock.calls[0][0] as PendingDocAttachment[];
		expect(next.map((p) => [p.file.name, p.designation])).toEqual([
			["brief.pdf", "UNLOCKED"],
		]);
	});

	it("adds a dropped .pdf", () => {
		const onChange = vi.fn();
		render(
			<CreateStoryDocAttachmentsField items={[]} onChange={onChange} />,
		);
		fireEvent.drop(screen.getByTestId("doc-attachments-field-dropzone"), {
			dataTransfer: {
				files: [makeFile("brief.pdf", "application/pdf")],
				types: ["Files"],
			},
		});
		const next = onChange.mock.calls[0][0] as PendingDocAttachment[];
		expect(next.map((p) => p.file.name)).toEqual(["brief.pdf"]);
	});

	it("adds a picked .docx with the default Context only designation", async () => {
		const onChange = vi.fn();
		render(
			<CreateStoryDocAttachmentsField items={[]} onChange={onChange} />,
		);
		const input = screen.getByTestId(
			"doc-attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(input, makeFile("spec.docx", DOCX), {
			applyAccept: false,
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		const next = onChange.mock.calls[0][0] as PendingDocAttachment[];
		expect(next).toHaveLength(1);
		expect(next[0].file.name).toBe("spec.docx");
		expect(next[0].designation).toBe("UNLOCKED");
	});

	it("adds a picked .xlsx — spreadsheets reach ticket AI context now", async () => {
		// The reported gap: xlsx could be attached as a general asset but not as
		// context. Enabling it means the context field admits it too.
		const XLSX =
			"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
		const onChange = vi.fn();
		render(
			<CreateStoryDocAttachmentsField items={[]} onChange={onChange} />,
		);
		const input = screen.getByTestId(
			"doc-attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(input, makeFile("budget.xlsx", XLSX), {
			applyAccept: false,
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		const next = onChange.mock.calls[0][0] as PendingDocAttachment[];
		expect(next).toHaveLength(1);
		expect(next[0].file.name).toBe("budget.xlsx");
		expect(next[0].designation).toBe("UNLOCKED");
	});

	it("rejects an unsupported type (csv) without calling onChange", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		render(
			<CreateStoryDocAttachmentsField
				items={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		const input = screen.getByTestId(
			"doc-attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(input, makeFile("a.csv", "text/csv"), {
			applyAccept: false,
		});
		expect(onChange).not.toHaveBeenCalled();
		expect(onValidationError).toHaveBeenCalledWith(
			"Unsupported file type — use PDF, DOCX, XLSX, MD, TXT, or EXCALIDRAW.",
		);
	});

	it("rejects an oversized file (over 25 MB)", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		render(
			<CreateStoryDocAttachmentsField
				items={[]}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		const input = screen.getByTestId(
			"doc-attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(
			input,
			makeFile("big.txt", "text/plain", 26 * 1024 * 1024),
			{ applyAccept: false },
		);
		expect(onChange).not.toHaveBeenCalled();
		expect(onValidationError).toHaveBeenCalledWith(
			expect.stringMatching(/File too large/),
		);
	});

	it("accepts more than 10 files (no client-side count cap)", async () => {
		const onChange = vi.fn();
		const onValidationError = vi.fn();
		const items = Array.from({ length: 10 }, (_, i) =>
			pending(`f${i}.docx`),
		);
		render(
			<CreateStoryDocAttachmentsField
				items={items}
				onChange={onChange}
				onValidationError={onValidationError}
			/>,
		);
		const input = screen.getByTestId(
			"doc-attachments-field-input",
		) as HTMLInputElement;
		await userEvent.upload(input, makeFile("f11.docx", DOCX), {
			applyAccept: false,
		});
		// The 11th valid file is accepted — the server's 20-per-story default
		// is authoritative, not a client cap.
		expect(onValidationError).not.toHaveBeenCalled();
		expect(onChange).toHaveBeenCalledTimes(1);
		const next = onChange.mock.calls[0][0] as PendingDocAttachment[];
		expect(next).toHaveLength(11);
		expect(next[10].file.name).toBe("f11.docx");
	});

	it("removes a pending file", async () => {
		const onChange = vi.fn();
		const items = [pending("a.docx"), pending("b.txt", "text/plain")];
		render(
			<CreateStoryDocAttachmentsField
				items={items}
				onChange={onChange}
			/>,
		);
		const removeButtons = screen.getAllByLabelText(/Remove attachment/i);
		await userEvent.click(removeButtons[0]);
		const next = onChange.mock.calls[0][0] as PendingDocAttachment[];
		expect(next.map((p) => p.file.name)).toEqual(["b.txt"]);
	});

	it("dropzone is keyboard-reachable (role=button, tabIndex=0, aria-label)", () => {
		render(
			<CreateStoryDocAttachmentsField items={[]} onChange={vi.fn()} />,
		);
		const dz = screen.getByTestId("doc-attachments-field-dropzone");
		expect(dz).toHaveAttribute("role", "button");
		expect(dz).toHaveAttribute("tabindex", "0");
		expect(dz).toHaveAttribute("aria-label");
	});
});
