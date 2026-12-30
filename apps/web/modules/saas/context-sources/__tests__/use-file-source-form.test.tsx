/**
 * Tests for the File tab's in-flight guard: a file dropped onto the zone
 * while a batch is uploading must not queue silently and must not be
 * discarded by that batch's own auto-close. Two layers are pinned
 * separately since the fix touches both:
 *   - the component gate in `FileSourceTabContent` (drop/select ignored
 *     while `isLoading`);
 *   - the hook's own defense in `useFileSourceForm` (don't auto-close over
 *     a row that landed after the settled batch's own snapshot).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import { FileSourceTabContent } from "../components/FileSourceTabContent";
import {
	type FileSourceForm,
	type UploadedFileRow,
	useFileSourceForm,
} from "../hooks/use-file-source-form";
import type { ContextSourceSubmitAdapter } from "../lib/submit-adapter";

const LIST_KEY = ["stub-owner", "sources"];

function makeFile(name: string, type: string, sizeBytes = 1024): File {
	return new File([new Uint8Array(sizeBytes)], name, { type });
}

function makeRow(
	name: string,
	status: UploadedFileRow["status"],
): UploadedFileRow {
	return {
		id: name,
		file: makeFile(name, "application/pdf"),
		name,
		size: 1024,
		mimeType: "application/pdf",
		status,
	};
}

function newQueryClient() {
	return new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	Object.defineProperty(globalThis, "fetch", {
		writable: true,
		configurable: true,
		value: vi.fn(async () => new Response(null, { status: 200 })),
	});
});

describe("FileSourceTabContent — drop/select gated while a batch is in flight", () => {
	function Harness({
		adapter,
		onComplete,
	}: {
		adapter: ContextSourceSubmitAdapter;
		onComplete: () => void;
	}) {
		const form = useFileSourceForm({ adapter, onComplete });
		return (
			<>
				<FileSourceTabContent form={form} isLoading={form.isLoading} />
				{/* Stands in for ContextSourceSubmitFooter's "Upload" button —
				    only the tab body's own drop gate is under test here. */}
				<button
					type="button"
					disabled={form.isLoading}
					onClick={() => form.upload()}
				>
					trigger-upload
				</button>
			</>
		);
	}

	it("ignores a file dropped onto the zone while an earlier file is still uploading", async () => {
		const user = userEvent.setup();
		let resolveCreateUploadUrl:
			| ((value: { signedUploadUrl: string; contextId: string }) => void)
			| undefined;
		const adapter: ContextSourceSubmitAdapter = {
			createUploadUrl: vi.fn(
				() =>
					new Promise((resolve) => {
						resolveCreateUploadUrl = resolve;
					}),
			),
			processFile: vi.fn(async () => undefined),
			processLink: vi.fn(async () => undefined),
			createText: vi.fn(async () => undefined),
			listQueryKey: LIST_KEY,
		};
		const onComplete = vi.fn();
		const { container } = render(
			<QueryClientProvider client={newQueryClient()}>
				<Harness adapter={adapter} onComplete={onComplete} />
			</QueryClientProvider>,
		);

		const input = document.getElementById(
			"context-file-input",
		) as HTMLInputElement;
		await user.upload(input, makeFile("a.pdf", "application/pdf"));
		await user.click(
			screen.getByRole("button", { name: "trigger-upload" }),
		);

		// The batch is now mid-flight — createUploadUrl is pending, so
		// isLoading is true and the dropzone must ignore an incoming file.
		await waitFor(() => expect(adapter.createUploadUrl).toHaveBeenCalled());
		const dropzone = container.querySelector<HTMLElement>(
			"[data-file-dropzone]",
		);
		if (!dropzone) {
			throw new Error("dropzone not found");
		}
		fireEvent.drop(dropzone, {
			dataTransfer: { files: [makeFile("b.pdf", "application/pdf")] },
		});

		expect(screen.queryByText("b.pdf")).not.toBeInTheDocument();

		resolveCreateUploadUrl?.({
			signedUploadUrl: "https://storage.example.com/put/a.pdf",
			contextId: "ctx-a",
		});
		await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
	});
});

describe("useFileSourceForm — auto-close after a batch settles clean", () => {
	function HookHarness({
		adapter,
		onComplete,
		formRef,
	}: {
		adapter: ContextSourceSubmitAdapter;
		onComplete: () => void;
		formRef: { current: FileSourceForm | null };
	}) {
		const form = useFileSourceForm({ adapter, onComplete });
		formRef.current = form;
		return <FileSourceTabContent form={form} isLoading={form.isLoading} />;
	}

	it.each(["project", "company"])(
		"keeps a %s transfer tied to its owner and discards a rejected signature",
		async (kind) => {
			const adapter: ContextSourceSubmitAdapter = {
				createUploadUrl: vi.fn(async () => ({
					signedUploadUrl: "https://storage.example.com/upload",
					contextId: "ctx",
				})),
				processFile: vi.fn(),
				processLink: vi.fn(),
				createText: vi.fn(),
				listQueryKey: LIST_KEY,
			};
			const client = newQueryClient();
			let form!: FileSourceForm;
			function Owner({ org }: { org: string }) {
				form = useFileSourceForm({
					adapter,
					...(kind === "company"
						? { companyOrganizationId: org }
						: { projectId: org }),
					onComplete: vi.fn(),
				});
				return (
					<FileSourceTabContent
						form={form}
						isLoading={form.isLoading}
					/>
				);
			}
			const view = (org: string) => (
				<QueryClientProvider client={client}>
					<Owner org={org} />
				</QueryClientProvider>
			);
			const { rerender } = render(view("org-a"));
			vi.mocked(fetch)
				.mockResolvedValueOnce(new Response(null, { status: 429 }))
				.mockResolvedValueOnce(new Response(null, { status: 503 }))
				.mockResolvedValueOnce(new Response(null, { status: 403 }));
			await act(async () => {
				form.setFiles([makeRow("notes.pdf", "queued")]);
				await form.upload();
			});
			expect(form.canRetry(form.files[0])).toBe(true);
			rerender(view("org-b"));
			expect(form.canRetry(form.files[0])).toBe(false);
			await act(async () => {
				await form.retryProcessing?.("notes.pdf");
			});
			expect(fetch).toHaveBeenCalledTimes(2);
			rerender(view("org-a"));
			await act(async () => {
				await form.retryProcessing?.("notes.pdf");
			});
			expect(form.canRetry(form.files[0])).toBe(false);
			expect(fetch).toHaveBeenCalledTimes(3);
			expect(adapter.createUploadUrl).toHaveBeenCalledTimes(1);
			expect(adapter.processFile).not.toHaveBeenCalled();
		},
	);

	it("bounds the full file pipeline and leaves waiting rows queued across duplicate submits", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const adapter: ContextSourceSubmitAdapter = {
			createUploadUrl: vi.fn(
				async ({ filename }: { filename: string }) => ({
					signedUploadUrl: `https://storage.example.com/put/${filename}`,
					contextId: filename,
				}),
			),
			processFile: vi.fn(async ({ contextId }: { contextId: string }) => {
				await gate;
				if (contextId === "7.pdf") {
					throw new Error("Processing failed");
				}
			}),
			processLink: vi.fn(),
			createText: vi.fn(),
			listQueryKey: LIST_KEY,
		};
		const client = newQueryClient();
		const invalidate = vi.spyOn(client, "invalidateQueries");
		const onComplete = vi.fn();
		const formRef: { current: FileSourceForm | null } = { current: null };
		render(
			<QueryClientProvider client={client}>
				<HookHarness
					adapter={adapter}
					onComplete={onComplete}
					formRef={formRef}
				/>
			</QueryClientProvider>,
		);
		const rows = Array.from({ length: 50 }, (_, i) =>
			makeRow(`${i}.pdf`, "queued"),
		);
		let done: Promise<void> | undefined;
		await act(async () => {
			formRef.current?.setFiles(rows);
			done = formRef.current?.upload();
			await formRef.current?.upload();
		});
		expect(adapter.createUploadUrl).toHaveBeenCalledTimes(4);
		expect(adapter.processFile).toHaveBeenCalledTimes(4);
		expect(formRef.current?.queueableCount).toBe(46);
		expect(screen.getAllByLabelText("Queued")).toHaveLength(46);
		expect(
			screen.getByRole("button", { name: "Remove 49.pdf" }),
		).toBeDisabled();
		await act(async () => {
			release();
			await done;
		});
		expect(adapter.createUploadUrl).toHaveBeenCalledTimes(50);
		expect(adapter.processFile).toHaveBeenCalledTimes(50);
		expect(formRef.current?.files[7].status).toBe("failed");
		expect(
			formRef.current?.files.filter((row) => row.status === "completed"),
		).toHaveLength(49);
		expect(formRef.current?.isLoading).toBe(false);
		expect(invalidate).toHaveBeenCalledTimes(1);
		expect(onComplete).not.toHaveBeenCalled();
	});

	it("does not close the dialog when a row lands after the settled batch's own snapshot", async () => {
		const adapter: ContextSourceSubmitAdapter = {
			createUploadUrl: vi.fn(async () => ({
				signedUploadUrl: "https://storage.example.com/put/a.pdf",
				contextId: "ctx-a",
			})),
			processFile: vi.fn(async () => undefined),
			processLink: vi.fn(async () => undefined),
			createText: vi.fn(async () => undefined),
			listQueryKey: LIST_KEY,
		};
		const onComplete = vi.fn();
		const formRef: { current: FileSourceForm | null } = { current: null };
		render(
			<QueryClientProvider client={newQueryClient()}>
				<HookHarness
					adapter={adapter}
					onComplete={onComplete}
					formRef={formRef}
				/>
			</QueryClientProvider>,
		);

		await act(async () => {
			formRef.current?.setFiles([makeRow("a.pdf", "queued")]);
		});

		// Start the batch, then — before any of its awaits resolve — inject the
		// row a drop landed mid-flight. `upload()`'s own `files` closure
		// snapshotted only "a.pdf"; the live queue (what the component gate
		// reads from on its next render) now also has "b.pdf".
		let uploadDone: Promise<void> | undefined;
		await act(async () => {
			uploadDone = formRef.current?.upload();
			formRef.current?.setFiles((prev) => [
				...prev,
				makeRow("b.pdf", "queued"),
			]);
			await uploadDone;
		});

		expect(onComplete).not.toHaveBeenCalled();
		expect(
			formRef.current?.files.find((row) => row.name === "b.pdf")?.status,
		).toBe("queued");
	});
});

describe("useFileSourceForm — the title the person typed", () => {
	function makeAdapter() {
		return {
			createUploadUrl: vi.fn(async () => ({
				signedUploadUrl: "https://storage.example.com/put/a.pdf",
				contextId: "ctx-a",
			})),
			processFile: vi.fn(async () => undefined),
			processLink: vi.fn(async () => undefined),
			createText: vi.fn(async () => undefined),
			listQueryKey: LIST_KEY,
		} satisfies ContextSourceSubmitAdapter;
	}

	function HookHarness({
		adapter,
		formRef,
	}: {
		adapter: ContextSourceSubmitAdapter;
		formRef: { current: FileSourceForm | null };
	}) {
		formRef.current = useFileSourceForm({
			adapter,
			onComplete: vi.fn(),
		});
		return null;
	}

	async function submit(title: string) {
		const adapter = makeAdapter();
		const formRef: { current: FileSourceForm | null } = { current: null };
		render(
			<QueryClientProvider client={newQueryClient()}>
				<HookHarness adapter={adapter} formRef={formRef} />
			</QueryClientProvider>,
		);
		await act(async () => {
			formRef.current?.setFiles([
				makeRow("a.pdf", "queued"),
				makeRow("b.pdf", "queued"),
			]);
			formRef.current?.setFileTitle(title);
		});
		await act(async () => {
			await formRef.current?.upload();
		});
		return adapter;
	}

	it("sends it with every queued file", async () => {
		const adapter = await submit("  Quarterly notes ");

		expect(adapter.createUploadUrl).toHaveBeenCalledTimes(2);
		for (const [file] of adapter.createUploadUrl.mock.calls as unknown as [
			{ title?: string },
		][]) {
			expect(file.title).toBe("Quarterly notes");
		}
	});

	it("sends none when the title was left blank", async () => {
		const adapter = await submit("   ");

		for (const [file] of adapter.createUploadUrl.mock.calls as unknown as [
			{ title?: string },
		][]) {
			expect(file).not.toHaveProperty("title");
		}
	});
});
