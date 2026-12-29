/**
 * Tests for `useUpdateDocumentWithContext` (Flow B — "Update using context").
 *
 * Covers the three hardening guards:
 *   1. `start()` treats a normalized-identical preview as a no-op: it stays in
 *      the "idle" phase, shows an info toast, and never applies a diff.
 *   2. `confirm()` honors the server's `applied: false` backstop with an info
 *      toast (not a phantom success) and exits to idle.
 *   3. `confirm()` refuses to save an empty markdown extraction against a
 *      non-empty baseline: no RPC, an error toast, and the review stays open.
 *
 * We mock the oRPC client and sonner; the two pure guards stay real (they only
 * wrap the canonical comparator). Translations resolve from the shipped
 * English, so what a person reads — a refused confirm included (Fizzy #2946)
 * — is asserted as such and a missing key fails here.
 */

import en from "@repo/i18n/translations/en.json";
import { act, renderHook } from "@testing-library/react";
import type { useEditor } from "@tiptap/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockUpdateWithContext, mockToast } = vi.hoisted(() => ({
	mockUpdateWithContext: vi.fn(),
	mockToast: { info: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			documents: {
				updateWithContext: (input: unknown) =>
					mockUpdateWithContext(input),
			},
		},
	},
}));

vi.mock("sonner", () => ({ toast: mockToast }));

vi.mock("next-intl", async () => {
	const messages = (await import("@repo/i18n/translations/en.json")).default;
	const resolve = (path: string): string => {
		const value = path
			.split(".")
			.reduce<unknown>(
				(node, key) =>
					node && typeof node === "object"
						? (node as Record<string, unknown>)[key]
						: undefined,
				messages,
			);
		if (typeof value !== "string") {
			throw new Error(`missing translation: ${path}`);
		}
		return value;
	};
	// One translator per namespace, stable across renders like next-intl's.
	const translators = new Map<
		string,
		(key: string, values?: Record<string, unknown>) => string
	>();
	return {
		useTranslations: (namespace: string) => {
			let t = translators.get(namespace);
			if (!t) {
				t = (key, values) => {
					let out = resolve(`${namespace}.${key}`);
					for (const [name, value] of Object.entries(values ?? {})) {
						out = out.replaceAll(`{${name}}`, String(value));
					}
					return out;
				};
				translators.set(namespace, t);
			}
			return t;
		},
	};
});

const COPY = en.projects.updateWithContext;
const REFUSAL_COPY = en.projects.documentWriteRefusal;

/** A refusal shaped like the client's thrown oRPC error. */
function refusal(code: string, dataCode?: string, message = "server words") {
	return Object.assign(new Error(message), {
		code,
		...(dataCode ? { data: { code: dataCode } } : {}),
	});
}

import { useUpdateDocumentWithContext } from "@saas/projects/components/documents/useUpdateDocumentWithContext";

type EditorLike = ReturnType<typeof useEditor>;

function setup(
	resolveBase?: () =>
		| { version: number; contentHash: string }
		| null
		| undefined
		| "unavailable",
	{
		heldElsewhere,
		beforePreview,
	}: { heldElsewhere?: () => boolean; beforePreview?: () => void } = {},
) {
	const setEditable = vi.fn();
	const setContent = vi.fn();
	const editor = {
		setEditable,
		commands: { setContent },
	} as unknown as EditorLike;
	const getEditorMarkdownForSave = vi.fn((_editor: EditorLike | null) => "");
	const fromMarkdown = vi.fn((md: string) => `html:${md}`);
	const diffPartialText = vi.fn(
		(baseline: string, next: string) => `diff:${baseline}=>${next}`,
	);
	const onSaved = vi.fn();

	const { result } = renderHook(() =>
		useUpdateDocumentWithContext({
			projectId: "p1",
			documentId: "d1",
			organizationId: null,
			editor,
			getEditorMarkdownForSave,
			fromMarkdown,
			diffPartialText,
			onSaved,
			resolveBase,
			heldElsewhere,
			beforePreview,
		}),
	);

	return {
		result,
		setEditable,
		setContent,
		getEditorMarkdownForSave,
		diffPartialText,
		onSaved,
	};
}

beforeEach(() => {
	mockUpdateWithContext.mockReset();
	mockToast.info.mockReset();
	mockToast.success.mockReset();
	mockToast.error.mockReset();
});

describe("useUpdateDocumentWithContext.start()", () => {
	it("treats a normalized-identical preview as a no-op — info toast, no diff, editor unlocked", async () => {
		const { result, setEditable, setContent, getEditorMarkdownForSave } =
			setup();
		getEditorMarkdownForSave.mockReturnValue("# Doc\n\nBody.");
		// Server flags relevant context, but the proposed content differs only
		// in trailing whitespace — the canonical comparator collapses it to a
		// no-op.
		mockUpdateWithContext.mockResolvedValueOnce({
			hasRelevantContext: true,
			summary: "",
			needsHumanResolution: false,
			proposedContent: "# Doc  \n\nBody.   ",
			documentVersion: 2,
		});

		await act(async () => {
			await result.current.start();
		});

		expect(mockToast.info).toHaveBeenCalledTimes(1);
		expect(setContent).not.toHaveBeenCalled();
		expect(result.current.showingDiff).toBe(false);
		expect(result.current.isActive).toBe(false);
		// Editor was locked during the RPC then unlocked on the no-op exit.
		expect(setEditable).toHaveBeenLastCalledWith(true);
	});

	it("enters the diff phase for a real change", async () => {
		const { result, setContent, getEditorMarkdownForSave } = setup();
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		mockUpdateWithContext.mockResolvedValueOnce({
			previewSources: [{ label: "Meeting", date: null }],
			hasRelevantContext: true,
			summary: "",
			needsHumanResolution: false,
			proposedContent: "# Doc — with a real added sentence.",
			documentVersion: 4,
		});

		await act(async () => {
			await result.current.start();
		});

		expect(result.current.preview?.sources).toEqual([
			{ label: "Meeting", date: null },
		]);
		expect(result.current.showingDiff).toBe(true);
		expect(setContent).toHaveBeenCalledTimes(1);
		expect(mockToast.info).not.toHaveBeenCalled();
	});
});

describe("useUpdateDocumentWithContext.confirm()", () => {
	async function enterDiffPhase(
		result: ReturnType<typeof setup>["result"],
		getEditorMarkdownForSave: ReturnType<
			typeof setup
		>["getEditorMarkdownForSave"],
		baseline: string,
	) {
		// Read before the preview is drafted, and again before it goes in.
		getEditorMarkdownForSave
			.mockReturnValueOnce(baseline)
			.mockReturnValueOnce(baseline);
		mockUpdateWithContext.mockResolvedValueOnce({
			hasRelevantContext: true,
			summary: "",
			needsHumanResolution: false,
			proposedContent: `${baseline} — changed`,
			documentVersion: 4,
		});
		await act(async () => {
			await result.current.start();
		});
		expect(result.current.showingDiff).toBe(true);
	}

	it("honors applied:false with an info toast and exits to idle", async () => {
		const { result, getEditorMarkdownForSave } = setup();
		await enterDiffPhase(result, getEditorMarkdownForSave, "# Doc");

		// Confirm extraction succeeds (non-empty); server reports a no-op save.
		getEditorMarkdownForSave.mockReturnValueOnce("# Doc — changed");
		mockUpdateWithContext.mockResolvedValueOnce({
			applied: false,
			summary: "No changes were applied — matches current.",
			documentVersion: 4,
			document: { version: 4 },
		});

		await act(async () => {
			await result.current.confirm();
		});

		expect(mockToast.info).toHaveBeenCalledTimes(1);
		expect(mockToast.success).not.toHaveBeenCalled();
		expect(result.current.showingDiff).toBe(false);
		expect(result.current.isActive).toBe(false);
	});

	it("shows a version-bearing success toast on applied:true", async () => {
		const { result, getEditorMarkdownForSave } = setup();
		await enterDiffPhase(result, getEditorMarkdownForSave, "# Doc");

		getEditorMarkdownForSave.mockReturnValueOnce("# Doc — changed");
		mockUpdateWithContext.mockResolvedValueOnce({
			applied: true,
			summary: "Context update applied successfully.",
			documentVersion: 5,
			document: { version: 5 },
		});

		await act(async () => {
			await result.current.confirm();
		});

		expect(mockToast.success).toHaveBeenCalledTimes(1);
		expect(mockToast.success.mock.calls[0][0]).toContain("v5");
		expect(mockToast.success).toHaveBeenCalledWith(
			COPY.applied.replace("{version}", "5"),
		);
		expect(mockToast.info).not.toHaveBeenCalled();
	});

	it("ignores repeated actions before the pending confirmation re-renders", async () => {
		const { result, getEditorMarkdownForSave, setContent, onSaved } =
			setup();
		await enterDiffPhase(result, getEditorMarkdownForSave, "# Doc");
		getEditorMarkdownForSave.mockReturnValue("# Reviewed");
		const pending = Promise.withResolvers<{
			applied: boolean;
			documentVersion: number;
		}>();
		mockUpdateWithContext.mockReturnValue(pending.promise);
		setContent.mockClear();

		await act(async () => {
			const review = result.current;
			const save = review.confirm();
			void review.confirm();
			review.reject();
			review.withdraw();
			review.reassert();
			void review.start();
			expect(mockUpdateWithContext).toHaveBeenCalledTimes(2);
			expect(setContent).not.toHaveBeenCalled();
			pending.resolve({ applied: true, documentVersion: 5 });
			await save;
		});
		expect(onSaved).toHaveBeenCalledTimes(1);
		expect(setContent).toHaveBeenCalledExactlyOnceWith("html:# Reviewed");
	});

	it("refuses to save an empty extraction — no RPC, error toast, stays in diff", async () => {
		const { result, getEditorMarkdownForSave } = setup();
		await enterDiffPhase(result, getEditorMarkdownForSave, "# Doc");
		// One RPC so far (the preview).
		expect(mockUpdateWithContext).toHaveBeenCalledTimes(1);

		// Extraction fails on confirm — returns "" against a non-empty baseline.
		getEditorMarkdownForSave.mockReturnValueOnce("");

		await act(async () => {
			await result.current.confirm();
		});

		expect(mockToast.error).toHaveBeenCalledTimes(1);
		// No phase-2 RPC was issued.
		expect(mockUpdateWithContext).toHaveBeenCalledTimes(1);
		// Review remains recoverable.
		expect(result.current.showingDiff).toBe(true);
	});
});

describe("useUpdateDocumentWithContext — the confirm names the preview's base (Fizzy #2946)", () => {
	const PREVIEW = {
		hasRelevantContext: true,
		summary: "",
		needsHumanResolution: false,
		proposedContent: "# Doc — with a real added sentence.",
		documentVersion: 4,
	};

	it("sends the base read when the preview started, not one read at confirm", async () => {
		let current = { version: 4, contentHash: "hash-at-preview" };
		const { result, getEditorMarkdownForSave } = setup(() => current);
		getEditorMarkdownForSave
			.mockReturnValueOnce("# Doc")
			.mockReturnValueOnce("# Doc");
		mockUpdateWithContext.mockResolvedValueOnce(PREVIEW);
		await act(async () => {
			await result.current.start();
		});
		// Someone saved while the review was open: the confirm must still
		// name the body its preview was drafted from.
		current = { version: 5, contentHash: "hash-of-a-later-save" };

		getEditorMarkdownForSave.mockReturnValueOnce("# Doc — changed");
		mockUpdateWithContext.mockResolvedValueOnce({
			applied: true,
			summary: "",
			documentVersion: 5,
		});
		await act(async () => {
			await result.current.confirm();
		});

		expect(mockUpdateWithContext).toHaveBeenLastCalledWith(
			expect.objectContaining({
				preview: false,
				expectedVersion: 4,
				expectedContentHash: "hash-at-preview",
			}),
		);
	});

	it("sends no base when saves name none", async () => {
		const { result, getEditorMarkdownForSave } = setup(() => undefined);
		getEditorMarkdownForSave
			.mockReturnValueOnce("# Doc")
			.mockReturnValueOnce("# Doc");
		mockUpdateWithContext.mockResolvedValueOnce(PREVIEW);
		await act(async () => {
			await result.current.start();
		});
		getEditorMarkdownForSave.mockReturnValueOnce("# Doc — changed");
		mockUpdateWithContext.mockResolvedValueOnce({
			applied: true,
			summary: "",
			documentVersion: 5,
		});
		await act(async () => {
			await result.current.confirm();
		});

		const confirmInput = mockUpdateWithContext.mock.calls[1][0];
		expect(confirmInput).not.toHaveProperty("expectedVersion");
		expect(confirmInput).not.toHaveProperty("expectedContentHash");
	});

	it("does not start a preview while the room has no base yet", async () => {
		const { result, setEditable, getEditorMarkdownForSave } = setup(
			() => "unavailable",
		);
		getEditorMarkdownForSave.mockReturnValueOnce("# Doc");

		await act(async () => {
			await result.current.start();
		});

		expect(mockUpdateWithContext).not.toHaveBeenCalled();
		expect(mockToast.info).toHaveBeenCalledTimes(1);
		expect(setEditable).not.toHaveBeenCalled();
		expect(result.current.isActive).toBe(false);
	});
});

describe("useUpdateDocumentWithContext — refusals in the reader's words (Fizzy #2946)", () => {
	const PREVIEW = {
		hasRelevantContext: true,
		summary: "",
		needsHumanResolution: false,
		proposedContent: "# Doc — with a real added sentence.",
		documentVersion: 4,
	};

	it.each([
		[
			"a run writing the document",
			refusal(
				"CONFLICT",
				"DOCUMENT_GENERATION_IN_PROGRESS",
				"A generation run is writing this document; try again when it finishes.",
			),
			REFUSAL_COPY.runLive,
		],
		[
			"a save since the preview",
			refusal(
				"CONFLICT",
				undefined,
				"The document changed while the update was being applied. Try again.",
			),
			REFUSAL_COPY.changedMeanwhile,
		],
		[
			"a page too old to name its base",
			refusal(
				"PRECONDITION_FAILED",
				"DOCUMENT_SAVE_BASE_REQUIRED",
				"This editor is out of date, so your changes were not saved. Reload the page to keep editing.",
			),
			REFUSAL_COPY.baseRequired,
		],
		[
			"anything else",
			refusal("INTERNAL_SERVER_ERROR", undefined, "socket hang up"),
			REFUSAL_COPY.failed,
		],
	])(
		"tells a confirm refused by %s, and keeps the review open",
		async (_label, error, expected) => {
			const { result, getEditorMarkdownForSave } = setup(() => ({
				version: 4,
				contentHash: "hash-at-preview",
			}));
			getEditorMarkdownForSave
				.mockReturnValueOnce("# Doc")
				.mockReturnValueOnce("# Doc");
			mockUpdateWithContext.mockResolvedValueOnce(PREVIEW);
			await act(async () => {
				await result.current.start();
			});
			getEditorMarkdownForSave.mockReturnValueOnce("# Doc — changed");
			mockUpdateWithContext.mockRejectedValueOnce(error);

			await act(async () => {
				await result.current.confirm();
			});

			expect(mockToast.error).toHaveBeenCalledTimes(1);
			expect(mockToast.error).toHaveBeenCalledWith(expected);
			expect(mockToast.error).not.toHaveBeenCalledWith(error.message);
			expect(result.current.showingDiff).toBe(true);
			expect(result.current.isApplying).toBe(false);
		},
	);

	it.each([
		[
			"context search unavailable",
			refusal(
				"SERVICE_UNAVAILABLE",
				"CONTEXT_SEARCH_UNAVAILABLE",
				"Unavailable",
			),
			COPY.contextUnavailable,
		],
		[
			"no AI provider for the organization",
			refusal(
				"INTERNAL_SERVER_ERROR",
				"AI_PROVIDER_NOT_CONFIGURED",
				"No AI provider is configured for this organization. Add one in AI settings, then try again.",
			),
			COPY.aiProviderMissing,
		],
		[
			"a document too large for the model's output",
			refusal(
				"INTERNAL_SERVER_ERROR",
				"CONTEXT_UPDATE_TRUNCATED",
				"The document is too large for the configured AI model's output limit — the update was truncated before completion. Try a model with a larger output limit or split the document.",
			),
			COPY.documentTooLarge,
		],
		[
			"a model call that failed",
			refusal(
				"INTERNAL_SERVER_ERROR",
				"CONTEXT_UPDATE_FAILED",
				"The AI could not complete the update — the model call failed. This is not an AI-settings problem; try again, and if it keeps happening check the provider's status.",
			),
			COPY.modelCallFailed,
		],
		[
			"a client-document Proposal, changed from the chat instead (Fizzy #2946)",
			refusal(
				"PRECONDITION_FAILED",
				"PROPOSAL_USE_CHAT_OR_REGENERATE",
				"This Proposal is changed from the chat or regenerated.",
			),
			COPY.useChatOrRegenerate,
		],
	])(
		"tells a preview refused by %s with what resolves it, in the reader's words",
		async (_label, error, expected) => {
			const { result, getEditorMarkdownForSave } = setup();
			getEditorMarkdownForSave.mockReturnValueOnce("# Doc");
			mockUpdateWithContext.mockRejectedValueOnce(error);

			await act(async () => {
				await result.current.start();
			});

			expect(mockToast.error).toHaveBeenCalledTimes(1);
			expect(mockToast.error).toHaveBeenCalledWith(expected);
			expect(mockToast.error).not.toHaveBeenCalledWith(error.message);
			expect(result.current.isActive).toBe(false);
		},
	);

	it.each([
		["no code", undefined],
		["a code it does not know", "SOME_FUTURE_CODE"],
	])(
		"tells a preview that failed with %s as a failure to draft, not the server's words",
		async (_label, dataCode) => {
			const { result, setEditable, getEditorMarkdownForSave } = setup();
			getEditorMarkdownForSave.mockReturnValueOnce("# Doc");
			const error = refusal(
				"INTERNAL_SERVER_ERROR",
				dataCode,
				"Provider timeout after 30000ms",
			);
			mockUpdateWithContext.mockRejectedValueOnce(error);

			await act(async () => {
				await result.current.start();
			});

			expect(mockToast.error).toHaveBeenCalledWith(COPY.previewFailed);
			expect(mockToast.error).not.toHaveBeenCalledWith(error.message);
			expect(result.current.isActive).toBe(false);
			expect(setEditable).toHaveBeenLastCalledWith(true);
		},
	);

	it("says its own messages in the reader's locale", async () => {
		const { result, getEditorMarkdownForSave } = setup(() => "unavailable");
		getEditorMarkdownForSave.mockReturnValueOnce("# Doc");
		await act(async () => {
			await result.current.start();
		});
		expect(mockToast.info).toHaveBeenCalledWith(COPY.syncing);
	});

	it("names the loading stage in the reader's locale", async () => {
		const { result, getEditorMarkdownForSave } = setup();
		getEditorMarkdownForSave.mockReturnValueOnce("# Doc");
		mockUpdateWithContext.mockReturnValueOnce(new Promise(() => {}));

		await act(async () => {
			void result.current.start();
		});

		expect(result.current.isLoading).toBe(true);
		expect(result.current.loadingStage).toBe(COPY.loadingStage.scanning);
	});
});

describe("useUpdateDocumentWithContext while another tab reviews an assistant proposal (Fizzy #2946)", () => {
	const PREVIEW_NONE = {
		hasRelevantContext: false,
		summary: "",
		needsHumanResolution: false,
		proposedContent: null,
		documentVersion: 4,
	};
	const PREVIEW = {
		hasRelevantContext: true,
		summary: "",
		needsHumanResolution: false,
		proposedContent: "# Doc — with a real added sentence.",
		documentVersion: 4,
	};

	it("drops a preview that answers once that review began: nothing goes into the editor, it stays locked, and it is said", async () => {
		let held = false;
		const beforePreview = vi.fn();
		const { result, setEditable, setContent, getEditorMarkdownForSave } =
			setup(undefined, { heldElsewhere: () => held, beforePreview });
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		let answer: (value: typeof PREVIEW) => void = () => {};
		mockUpdateWithContext.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);

		let started: Promise<void> | undefined;
		act(() => {
			started = result.current.start();
		});
		expect(setEditable).toHaveBeenLastCalledWith(false);
		held = true;
		await act(async () => {
			answer(PREVIEW);
			await started;
		});

		expect(setContent).not.toHaveBeenCalled();
		expect(beforePreview).not.toHaveBeenCalled();
		expect(setEditable).not.toHaveBeenCalledWith(true);
		expect(result.current.isActive).toBe(false);
		expect(mockToast.info).toHaveBeenCalledWith(COPY.heldElsewhere);
	});

	it("leaves the editor locked when a preview with nothing to change answers once that review began", async () => {
		let held = false;
		const { result, setEditable, getEditorMarkdownForSave } = setup(
			undefined,
			{ heldElsewhere: () => held },
		);
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		let answer: (value: unknown) => void = () => {};
		mockUpdateWithContext.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		let started: Promise<void> | undefined;
		act(() => {
			started = result.current.start();
		});
		held = true;
		await act(async () => {
			answer({ ...PREVIEW_NONE });
			await started;
		});
		expect(setEditable).not.toHaveBeenCalledWith(true);
		expect(result.current.isActive).toBe(false);
	});

	it("does not start while that review holds the editor", async () => {
		const { result, setEditable } = setup(undefined, {
			heldElsewhere: () => true,
		});
		await act(async () => {
			await result.current.start();
		});
		expect(mockUpdateWithContext).not.toHaveBeenCalled();
		expect(setEditable).not.toHaveBeenCalled();
		expect(mockToast.info).toHaveBeenCalledWith(COPY.heldElsewhere);
	});

	it("says it is under review before its diff goes in", async () => {
		const beforePreview = vi.fn();
		const { result, setContent, getEditorMarkdownForSave } = setup(
			undefined,
			{ heldElsewhere: () => false, beforePreview },
		);
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		mockUpdateWithContext.mockResolvedValueOnce(PREVIEW);
		await act(async () => {
			await result.current.start();
		});
		expect(beforePreview).toHaveBeenCalledTimes(1);
		expect(setContent).toHaveBeenCalledTimes(1);
		expect(beforePreview.mock.invocationCallOrder[0]).toBeLessThan(
			setContent.mock.invocationCallOrder[0] ?? 0,
		);
	});

	it("holds its confirm and its reject while that review holds the editor, and answers once it is over", async () => {
		let held = false;
		const { result, setContent, getEditorMarkdownForSave } = setup(
			undefined,
			{ heldElsewhere: () => held },
		);
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		mockUpdateWithContext.mockResolvedValueOnce(PREVIEW);
		await act(async () => {
			await result.current.start();
		});
		expect(result.current.showingDiff).toBe(true);
		expect(setContent).toHaveBeenCalledTimes(1);

		held = true;
		getEditorMarkdownForSave.mockReturnValue(PREVIEW.proposedContent);
		await act(async () => {
			await result.current.confirm();
		});
		act(() => {
			result.current.reject();
		});
		expect(mockUpdateWithContext).toHaveBeenCalledTimes(1);
		expect(setContent).toHaveBeenCalledTimes(1);
		expect(result.current.showingDiff).toBe(true);
		expect(mockToast.info).toHaveBeenCalledWith(COPY.heldElsewhere);

		held = false;
		act(() => {
			result.current.reject();
		});
		expect(setContent).toHaveBeenCalledTimes(2);
		expect(result.current.isActive).toBe(false);
	});
});

describe("useUpdateDocumentWithContext when the body changed while its preview was drafted (Fizzy #2946)", () => {
	it("drops the preview, keeps what changed, unlocks the editor and says so", async () => {
		const { result, setEditable, setContent, getEditorMarkdownForSave } =
			setup();
		// Read when the preview is asked for, then — a colleague's line has
		// reached the editor meanwhile — before it would go in.
		getEditorMarkdownForSave
			.mockReturnValueOnce("# Doc")
			.mockReturnValueOnce("# Doc\n\nA colleague's line.");
		mockUpdateWithContext.mockResolvedValueOnce({
			hasRelevantContext: true,
			summary: "",
			needsHumanResolution: false,
			proposedContent: "# Doc — with a real added sentence.",
			documentVersion: 4,
		});

		await act(async () => {
			await result.current.start();
		});

		expect(setContent).not.toHaveBeenCalled();
		expect(result.current.isActive).toBe(false);
		expect(setEditable).toHaveBeenLastCalledWith(true);
		expect(mockToast.info).toHaveBeenCalledWith(COPY.changedMeanwhile);
	});
});

describe("useUpdateDocumentWithContext when a review begun at the same moment elsewhere settles it (Fizzy #2946)", () => {
	const PREVIEW = {
		hasRelevantContext: true,
		summary: "",
		needsHumanResolution: false,
		proposedContent: "# Doc — with a real added sentence.",
		documentVersion: 4,
	};

	it("withdraws without writing the editor, the review that holds being the other one's", async () => {
		const { result, setContent, getEditorMarkdownForSave } = setup();
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		mockUpdateWithContext.mockResolvedValueOnce(PREVIEW);
		await act(async () => {
			await result.current.start();
		});
		expect(setContent).toHaveBeenCalledTimes(1);

		act(() => {
			result.current.withdraw();
		});
		expect(result.current.isActive).toBe(false);
		expect(setContent).toHaveBeenCalledTimes(1);
	});

	it("puts its diff in again while it shows one, and the body it drafts from while it drafts", async () => {
		const {
			result,
			setContent,
			diffPartialText,
			getEditorMarkdownForSave,
		} = setup();
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		let answer: (value: typeof PREVIEW) => void = () => {};
		mockUpdateWithContext.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		let started: Promise<void> | undefined;
		act(() => {
			started = result.current.start();
		});
		act(() => {
			result.current.reassert();
		});
		expect(setContent).toHaveBeenLastCalledWith("html:# Doc");

		await act(async () => {
			answer(PREVIEW);
			await started;
		});
		setContent.mockClear();
		act(() => {
			result.current.reassert();
		});
		expect(diffPartialText).toHaveBeenLastCalledWith(
			"# Doc",
			PREVIEW.proposedContent,
			true,
		);
		expect(setContent).toHaveBeenCalledWith(
			`html:diff:# Doc=>${PREVIEW.proposedContent}`,
		);
	});
});

describe("useUpdateDocumentWithContext — a withdrawn preview's answer (Fizzy #2946)", () => {
	const answerFor = (proposedContent: string) => ({
		hasRelevantContext: true,
		summary: "",
		needsHumanResolution: false,
		proposedContent,
		documentVersion: 4,
	});

	function deferred() {
		let resolve: (value: unknown) => void = () => {};
		const promise = new Promise((done) => {
			resolve = done;
		});
		return { promise, resolve };
	}

	it("goes nowhere when it answers after the review was withdrawn, the body unchanged", async () => {
		const beforePreview = vi.fn();
		const { result, setContent, getEditorMarkdownForSave } = setup(
			undefined,
			{ beforePreview },
		);
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		const first = deferred();
		mockUpdateWithContext.mockReturnValueOnce(first.promise);
		let started: Promise<void> | undefined;
		act(() => {
			started = result.current.start();
		});
		act(() => {
			result.current.withdraw();
		});
		await act(async () => {
			first.resolve(answerFor("# Doc — first."));
			await started;
		});

		expect(setContent).not.toHaveBeenCalled();
		expect(beforePreview).not.toHaveBeenCalled();
		expect(result.current.isActive).toBe(false);
		expect(mockToast.info).not.toHaveBeenCalled();
	});

	it("says nothing and leaves a later request alone when a withdrawn one fails", async () => {
		const { result, setEditable, getEditorMarkdownForSave } = setup();
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		const first = deferred();
		mockUpdateWithContext
			.mockReturnValueOnce(
				first.promise.then(() => {
					throw refusal("INTERNAL_SERVER_ERROR");
				}),
			)
			.mockReturnValueOnce(new Promise(() => {}));
		let firstStarted: Promise<void> | undefined;
		act(() => {
			firstStarted = result.current.start();
		});
		act(() => {
			result.current.withdraw();
		});
		act(() => {
			void result.current.start();
		});
		setEditable.mockClear();
		await act(async () => {
			first.resolve(undefined);
			await firstStarted;
		});
		expect(mockToast.error).not.toHaveBeenCalled();
		expect(setEditable).not.toHaveBeenCalled();
		expect(result.current.isLoading).toBe(true);
	});

	it("leaves only a later request's preview, never the two mixed", async () => {
		const {
			result,
			setContent,
			diffPartialText,
			getEditorMarkdownForSave,
		} = setup();
		getEditorMarkdownForSave.mockReturnValue("# Doc");
		const first = deferred();
		const second = deferred();
		mockUpdateWithContext
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		let firstStarted: Promise<void> | undefined;
		let secondStarted: Promise<void> | undefined;
		act(() => {
			firstStarted = result.current.start();
		});
		act(() => {
			result.current.withdraw();
		});
		act(() => {
			secondStarted = result.current.start();
		});
		await act(async () => {
			first.resolve(answerFor("# Doc — first."));
			await firstStarted;
		});
		expect(setContent).not.toHaveBeenCalled();
		expect(result.current.isLoading).toBe(true);

		await act(async () => {
			second.resolve(answerFor("# Doc — second."));
			await secondStarted;
		});
		expect(setContent).toHaveBeenCalledTimes(1);
		expect(diffPartialText).toHaveBeenLastCalledWith(
			"# Doc",
			"# Doc — second.",
			true,
		);
		expect(result.current.showingDiff).toBe(true);
		expect(result.current.preview?.proposedContent).toBe("# Doc — second.");
	});
});

it.each(["preview", "discard", "destroy", "unmount", "confirm"])(
	"do not write after loss of edit access or teardown during %s",
	async (kind) => {
		const commands = { setContent: vi.fn() };
		const editor = {
			setEditable: vi.fn(),
			commands,
			isDestroyed: false,
		} as unknown as EditorLike;
		const beforePreview = vi.fn();
		const pending = Promise.withResolvers<Record<string, unknown>>();
		mockUpdateWithContext.mockReturnValueOnce(pending.promise);
		const { result, rerender, unmount } = renderHook(
			({ canEdit }) =>
				useUpdateDocumentWithContext({
					canEdit,
					projectId: "p1",
					documentId: "d1",
					organizationId: "example-org",
					editor,
					fromMarkdown: (x) => x,
					getEditorMarkdownForSave: () => "# Original",
					diffPartialText: (_base, next) => next,
					onSaved: vi.fn(),
					beforePreview,
				}),
			{ initialProps: { canEdit: true } },
		);
		await act(async () => {
			void result.current.start();
		});
		if (kind === "preview") {
			rerender({ canEdit: false });
		}
		if (kind === "unmount") {
			unmount();
		}
		if (kind === "destroy") {
			Object.assign(editor as object, { isDestroyed: true });
		}
		await act(async () => {
			pending.resolve({
				hasRelevantContext: true,
				summary: "Update",
				proposedContent: "# Updated",
				needsHumanResolution: false,
				documentVersion: 1,
			});
		});
		if (kind === "discard" || kind === "confirm") {
			expect(result.current.showingDiff).toBe(true);
			commands.setContent.mockClear();
			rerender({ canEdit: false });
			if (kind === "discard") {
				act(() => {
					result.current.reject();
				});
			} else {
				await act(async () => {
					await result.current.confirm();
				});
			}
			expect(result.current.showingDiff).toBe(true);
			expect(mockUpdateWithContext).toHaveBeenCalledTimes(1);
		} else {
			expect.soft(beforePreview).not.toHaveBeenCalled();
		}
		expect(commands.setContent).not.toHaveBeenCalled();
	},
);

it.each([
	"replace",
	"pause",
	"stale-confirm",
	"stale-reject",
	"stale-reassert",
	"returns-false",
	"throws",
	"switch-on-failure",
])("keeps the review bound to its live document during %s", async (kind) => {
	const build = () => ({
		commands: { setContent: vi.fn() },
		setEditable: vi.fn(),
		isEditable: true,
		isDestroyed: false,
	});
	const first = build();
	const second = build();
	const onSaved = vi.fn();
	const refresh = vi.fn();
	let content = "# Original";
	const { result, rerender, unmount } = renderHook(
		({ editor, documentId, canEdit }) =>
			useUpdateDocumentWithContext({
				editor: editor as unknown as EditorLike,
				projectId: "proj",
				documentId,
				organizationId: "example-org",
				canEdit,
				onSaved,
				onCommitted: () => refresh(documentId),
				fromMarkdown: (x) => x,
				getEditorMarkdownForSave: () => content,
				diffPartialText: (_base, next) => `diff:${next}`,
			}),
		{ initialProps: { editor: first, documentId: "doc", canEdit: true } },
	);
	mockUpdateWithContext.mockResolvedValueOnce({
		hasRelevantContext: true,
		summary: "update",
		proposedContent: "# New content",
		needsHumanResolution: false,
		documentVersion: 1,
	});
	await act(async () => {
		await result.current.start();
	});
	expect(result.current.showingDiff).toBe(true);
	content = "# Reviewed";
	first.commands.setContent.mockClear();
	const current = result.current;
	if (
		kind === "returns-false" ||
		kind === "throws" ||
		kind === "switch-on-failure"
	) {
		first.commands.setContent.mockImplementationOnce(() => {
			if (kind === "throws") {
				throw new Error("schema");
			}
			return false;
		});
		mockUpdateWithContext.mockResolvedValueOnce({
			documentVersion: 2,
			applied: true,
		});
		await act(async () => {
			await current.confirm();
		});
		expect(refresh).toHaveBeenCalledOnce();
		expect(result.current.needsRestore).toBe(true);
		expect(result.current.isActive).toBe(true);
		expect(result.current.isApplyingNow()).toBe(true);
		expect(first.setEditable).toHaveBeenLastCalledWith(false, false);
		expect(onSaved).not.toHaveBeenCalled();
		const retry = result.current.retryRestore;
		if (kind === "switch-on-failure") {
			rerender({ editor: second, documentId: "next", canEdit: true });
			act(() => retry());
			expect(result.current.isActive).toBe(false);
			expect(second.commands.setContent).not.toHaveBeenCalled();
			expect(first.commands.setContent).toHaveBeenCalledOnce();
			return;
		}
		rerender({ editor: first, documentId: "doc", canEdit: false });
		act(() => retry());
		expect(first.commands.setContent).toHaveBeenCalledOnce();
		rerender({ editor: first, documentId: "doc", canEdit: true });
		expect(first.commands.setContent).toHaveBeenCalledOnce();
		await act(async () => {
			current.reject();
			await current.confirm();
			retry();
		});
		expect(onSaved).toHaveBeenCalledWith(2, "# Reviewed");
		expect(refresh).toHaveBeenCalledOnce();
		expect(mockUpdateWithContext).toHaveBeenCalledTimes(2);
		expect(result.current.isActive).toBe(false);
		expect(first.setEditable).toHaveBeenLastCalledWith(true, false);
		act(() => retry());
		expect(onSaved).toHaveBeenCalledOnce();
		return;
	}
	if (kind.startsWith("stale")) {
		unmount();
		mockUpdateWithContext.mockResolvedValueOnce({
			documentVersion: 2,
			applied: true,
		});
		await act(async () => {
			if (kind === "stale-confirm") {
				await current.confirm();
			}
			if (kind === "stale-reject") {
				current.reject();
			}
			if (kind === "stale-reassert") {
				current.reassert();
			}
		});
		expect(mockUpdateWithContext).toHaveBeenCalledTimes(1);
		expect(first.commands.setContent).not.toHaveBeenCalled();
		return;
	}
	const sent = Promise.withResolvers<Record<string, unknown>>();
	mockUpdateWithContext.mockReturnValueOnce(sent.promise);
	await act(async () => {
		void current.confirm();
	});
	expect(result.current.isApplyingNow()).toBe(true);
	if (kind === "replace") {
		rerender({ editor: second, documentId: "next", canEdit: true });
		expect.soft(result.current.isApplyingNow()).toBe(false);
	} else {
		rerender({ editor: first, documentId: "doc", canEdit: false });
	}
	await act(async () => {
		sent.resolve({ documentVersion: 2, applied: true });
	});
	expect(refresh).toHaveBeenCalledExactlyOnceWith("doc");
	if (kind === "pause") {
		expect(onSaved).not.toHaveBeenCalled();
		expect(first.commands.setContent).not.toHaveBeenCalled();
		rerender({ editor: first, documentId: "doc", canEdit: true });
		expect(first.commands.setContent).toHaveBeenCalledOnce();
		expect(onSaved).toHaveBeenCalledWith(2, "# Reviewed");
		expect(result.current.isActive).toBe(false);
		expect(mockUpdateWithContext).toHaveBeenCalledTimes(2);
	} else {
		expect(first.commands.setContent).not.toHaveBeenCalled();
		expect(second.commands.setContent).not.toHaveBeenCalled();
		expect(result.current.isActive).toBe(false);
		expect(onSaved).not.toHaveBeenCalled();
	}
});
