import en from "@repo/i18n/translations/en.json";
import { DiffReviewBar } from "@saas/projects/components/DiffReviewBar";
import { useUpdateDocumentWithContext } from "@saas/projects/components/documents/useUpdateDocumentWithContext";
import { diffPartialText, fromMarkdown } from "@saas/projects/lib/diff-utils";
import {
	acceptChange,
	findReviewChanges,
} from "@saas/projects/lib/editor-diff-marks";
import { getEditorMarkdownForSave } from "@saas/projects/lib/editor-markdown-save";
import { createCollaborativeExtensions } from "@saas/projects/lib/tiptap-extensions";
import { advancedExtensions } from "@saas/projects/lib/tiptap-extensions-advanced";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
	within,
} from "@testing-library/react";
import { Editor } from "@tiptap/react";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

const { update, onSaved } = vi.hoisted(() => ({
	update: vi.fn(),
	onSaved: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { documents: { updateWithContext: update } } },
}));
vi.mock("@saas/projects/hooks/useDocumentAssistantHistory", () => ({
	useRecordDocumentAssistantDiffOutcome: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("sonner", () => ({
	toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
const labels = en.tooltips.documentEditor;
vi.mock("next-intl", () => ({
	useTranslations: (ns: string) => (key: string) =>
		ns === "tooltips.documentEditor"
			? ((labels as Record<string, string>)[key] ?? key)
			: key,
}));

const base = "## Scope\n\nPlan the release.\n\nEnd of scope.";
const proposed =
	"## Scope\n\nPlan the release.\n\nVerify inventory.\n\nEnd of scope.";
let editor: Editor;

function Review() {
	const review = useUpdateDocumentWithContext({
		projectId: "project-example",
		documentId: "doc-example",
		organizationId: "org-example",
		editor,
		getEditorMarkdownForSave,
		fromMarkdown,
		diffPartialText,
		onSaved,
		resolveBase: () => ({ version: 4, contentHash: "baseline" }),
	});
	return review.showingDiff ? (
		<DiffReviewBar
			editor={editor}
			isApplying={review.isApplying}
			onAcceptAll={review.confirm}
			onRejectAll={review.reject}
		/>
	) : (
		<button type="button" onClick={review.start}>
			Update using context
		</button>
	);
}

beforeEach(async () => {
	update.mockReset().mockResolvedValueOnce({
		hasRelevantContext: true,
		summary: "Updated",
		needsHumanResolution: false,
		proposedContent: proposed,
		documentVersion: 4,
	});
	onSaved.mockReset();
	editor = new Editor({
		element: document.body.appendChild(document.createElement("div")),
		extensions: advancedExtensions,
		content: fromMarkdown(base),
	});
	render(<Review />);
	fireEvent.click(screen.getByText("Update using context"));
	await screen.findByText("1 change");
	expect(editor.getHTML()).toContain("<ins");
});
afterEach(() => {
	cleanup();
	editor.view.dom.parentElement?.remove();
	editor.destroy();
});

describe("Reviewing an update using project context", () => {
	it("finishes as a rejection without writing after Undo returns to the original proposal", () => {
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		act(() => {
			editor.commands.undo();
		});
		fireEvent.click(screen.getByRole("button", { name: labels.reject }));
		expect(screen.getByText(labels.allRejected)).toBeVisible();
		fireEvent.keyDown(
			screen.getByRole("button", { name: labels.finishReview }),
			{ key: "Escape" },
		);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(update).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Update using context")).toBeVisible();
	});
	it("does not warn when discarding after undoing the only decision", () => {
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		act(() => {
			editor.commands.undo();
		});
		fireEvent.click(screen.getByRole("button", { name: labels.rejectAll }));
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(screen.getByText("Update using context")).toBeVisible();
	});
	it("reviews each wording replacement in one step and keeps the highlight out of saved content", async () => {
		update.mockResolvedValueOnce({ applied: true, documentVersion: 5 });
		const draft = "The red car.\n\nAnother test.";
		const next = "The blue car.\n\nAnother item.";
		act(() => {
			editor.commands.setContent(
				fromMarkdown(diffPartialText(draft, next, true)),
			);
		});
		const highlighted = () =>
			Array.from(
				editor.view.dom.querySelectorAll("[data-current-edit]"),
				(span) => span.textContent,
			).join("");
		expect(screen.getByText("2 changes")).toBeInTheDocument();
		expect(highlighted()).toMatch(/red.*blue/);
		expect(editor.getHTML()).not.toContain("data-current-edit");
		const accept = screen.getByRole("button", { name: labels.approve });
		fireEvent.keyDown(accept, { key: "Enter", altKey: true, repeat: true });
		expect(highlighted()).toMatch(/red.*blue/);
		fireEvent.click(accept);
		expect(highlighted()).toMatch(/test.*item/);
		expect(editor.getText()).not.toContain("red");
		fireEvent.keyDown(accept, { key: "Escape" });
		const dialog = screen.getByRole("alertdialog");
		fireEvent.keyDown(dialog, { key: "Escape" });
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(highlighted()).toMatch(/test.*item/);
		act(() => {
			editor.commands.undo();
		});
		expect(highlighted()).toMatch(/red.*blue/);
		act(() => {
			editor.commands.redo();
		});
		expect(highlighted()).toMatch(/test.*item/);
		act(() => {
			editor.commands.undo();
		});
		expect(highlighted()).toMatch(/red.*blue/);
		fireEvent.click(screen.getByRole("button", { name: labels.reject }));
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		expect(highlighted()).toBe("");
		expect(update).toHaveBeenCalledTimes(1);
		fireEvent.keyDown(
			screen.getByRole("button", { name: labels.finishReview }),
			{ ctrlKey: true, key: "Enter" },
		);
		await screen.findByText("Update using context");
		expect(update.mock.calls[1][0].confirmedContent).toBe(
			"The red car.\n\nAnother item.",
		);
	});
	it("can finish and save after accepting the last highlight without saving early", async () => {
		update.mockResolvedValueOnce({ applied: true, documentVersion: 5 });
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		expect(getEditorMarkdownForSave(editor)).toBe(proposed);
		expect(update).toHaveBeenCalledTimes(1);
		fireEvent.click(
			screen.getByRole("button", { name: labels.finishReview }),
		);
		await screen.findByText("Update using context");
		expect(update).toHaveBeenLastCalledWith(
			expect.objectContaining({
				preview: false,
				confirmedContent: proposed,
				expectedVersion: 4,
				expectedContentHash: "baseline",
			}),
		);
		expect(onSaved).toHaveBeenCalledWith(5, proposed);
	});
	it("follows Undo, direct removal and Redo without saving", () => {
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		expect(
			screen.getByRole("button", { name: labels.finishReview }),
		).toBeInTheDocument();
		act(() => {
			editor.commands.undo();
		});
		expect(editor.getHTML()).toContain("<ins");
		expect(
			screen.queryByRole("button", { name: labels.finishReview }),
		).toBeNull();
		expect(screen.getByText("1 change")).toBeInTheDocument();
		act(() => {
			editor.commands.redo();
		});
		expect(
			screen.getByRole("button", { name: labels.finishReview }),
		).toBeInTheDocument();
		act(() => {
			editor.commands.undo();
		});
		act(() => {
			editor.commands.setContent(fromMarkdown(base));
		});
		expect(
			screen.getByRole("button", { name: labels.finishReview }),
		).toBeInTheDocument();
		expect(update).toHaveBeenCalledTimes(1);
	});
	it("saves only the accepted changes from a mixed review", async () => {
		update.mockResolvedValueOnce({ applied: true, documentVersion: 5 });
		act(() => {
			editor.commands.setContent(
				fromMarkdown(
					diffPartialText(
						base,
						`${proposed}\n\nSend reminders.`,
						true,
					),
				),
			);
		});
		expect(screen.getByText("2 changes")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		fireEvent.click(screen.getByRole("button", { name: labels.reject }));
		fireEvent.click(
			screen.getByRole("button", { name: labels.finishReview }),
		);
		await screen.findByText("Update using context");
		expect(update.mock.calls[1][0].confirmedContent).toBe(proposed);
		expect(editor.getHTML()).not.toMatch(/<(ins|del)\b/);
	});
	it("restores the original without writing when the review is discarded", () => {
		fireEvent.click(screen.getByRole("button", { name: labels.rejectAll }));
		expect(getEditorMarkdownForSave(editor)).toBe(base);
		expect(update).toHaveBeenCalledTimes(1);
		expect(onSaved).not.toHaveBeenCalled();
	});
	it("keeps the decisions after a refused save and lets the reviewer try again", async () => {
		update
			.mockRejectedValueOnce(new Error("offline"))
			.mockResolvedValueOnce({ applied: true, documentVersion: 5 });
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		const finish = screen.getByRole("button", {
			name: labels.finishReview,
		});
		expect(finish).toHaveFocus();
		fireEvent.click(finish);
		const retry = await screen.findByRole("button", {
			name: labels.finishReview,
		});
		expect(onSaved).not.toHaveBeenCalled();
		expect(getEditorMarkdownForSave(editor)).toBe(proposed);
		expect(editor.isEditable).toBe(true);
		fireEvent.click(retry);
		await screen.findByText("Update using context");
		expect(update.mock.calls[1][0]).toEqual(update.mock.calls[2][0]);
		expect(onSaved).toHaveBeenCalledTimes(1);
	});
	it("lets the reviewer discard even after accepting the last individual change", () => {
		fireEvent.click(screen.getByRole("button", { name: labels.approve }));
		fireEvent.click(
			screen.getByRole("button", { name: labels.discardReview }),
		);
		expect(screen.getByRole("alertdialog")).toBeVisible();
		fireEvent.click(
			screen.getByRole("button", { name: labels.continueReview }),
		);
		expect(getEditorMarkdownForSave(editor)).toBe(proposed);
		fireEvent.click(
			screen.getByRole("button", { name: labels.discardReview }),
		);
		fireEvent.click(
			within(screen.getByRole("alertdialog")).getByRole("button", {
				name: labels.discardReview,
			}),
		);
		expect(getEditorMarkdownForSave(editor)).toBe(base);
		expect(update).toHaveBeenCalledTimes(1);
	});
	it("supports finishing with the keyboard without losing focus", async () => {
		update.mockResolvedValueOnce({ applied: true, documentVersion: 5 });
		fireEvent.keyDown(editor.view.dom, { key: "Enter", altKey: true });
		const finish = screen.getByRole("button", {
			name: labels.finishReview,
		});
		expect(finish).toHaveFocus();
		fireEvent.keyDown(finish, { key: "Enter", ctrlKey: true });
		await screen.findByText("Update using context");
		expect(onSaved).toHaveBeenCalledWith(5, proposed);
		expect(getEditorMarkdownForSave(editor)).toBe(proposed);
	});
	it("holds the decision through repeated shortcuts and Escape while saving", async () => {
		const save = Promise.withResolvers<{
			applied: boolean;
			documentVersion: number;
		}>();
		update.mockReturnValue(save.promise);
		const accept = screen.getByRole("button", { name: labels.approveAll });
		fireEvent.click(accept);
		expect(screen.getByText(labels.savingReview)).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: labels.rejectAll }),
		).not.toBeInTheDocument();
		fireEvent.keyDown(editor.view.dom, { key: "Enter", ctrlKey: true });
		fireEvent.keyDown(editor.view.dom, { key: "Escape" });
		expect(update).toHaveBeenCalledTimes(2);
		expect(editor.isEditable).toBe(false);
		expect(editor.getHTML()).toContain("<ins");
		await act(async () => {
			save.resolve({ applied: true, documentVersion: 5 });
		});
		expect(getEditorMarkdownForSave(editor)).toBe(proposed);
		expect(onSaved).toHaveBeenCalledTimes(1);
		expect(editor.isEditable).toBe(true);
		expect(editor.getHTML()).not.toMatch(/<(ins|del)\b/);
	});
});

it("restores both halves of a replacement on collaborative Undo and Redo", () => {
	const room = new Y.Doc();
	const peer = new Editor({
		extensions:
			createCollaborativeExtensions({
				ydoc: room,
				provider: null,
				user: { name: "Editor", color: "#336699" },
				projectId: null,
				documentId: null,
			}) ?? [],
	});
	try {
		peer.commands.setContent(
			fromMarkdown(
				diffPartialText(
					"The red car.\n\nAnother test.",
					"The blue car.\n\nAnother item.",
					true,
				),
			),
		);
		const original = peer.getHTML();
		const changes = findReviewChanges(peer.state.doc);
		expect(changes).toHaveLength(2);
		yUndoPluginKey.getState(peer.state).undoManager.stopCapturing();
		acceptChange(peer, changes[0]);
		const applied = peer.getHTML();
		expect(applied).not.toContain("red");
		expect(peer.commands.undo()).toBe(true);
		expect(peer.getHTML()).toBe(original);
		expect(peer.commands.redo()).toBe(true);
		expect(peer.getHTML()).toBe(applied);
	} finally {
		peer.destroy();
		room.destroy();
	}
});

it.each([
	"<code>old</code>",
	'<a href="https://example.com">old</a>',
	'word<a href="https://example.com">old</a>',
	'<img src="https://example.com/example.png" alt="Example">',
])("keeps non-prose %s separate from adjacent insertions", (old) => {
	act(() => {
		editor.commands.setContent(
			`<p><del class="diff-del">${old}</del><ins class="diff-ins">new</ins></p>`,
		);
	});
	const changes = findReviewChanges(editor.state.doc);
	expect(changes.map((c) => c.type)).toEqual(["deletion", "addition"]);
	expect(changes[0].replacement).toBeUndefined();
});

it("preserves a deletion restored by a partial Yjs update during review", () => {
	const { schema, tr } = editor.state;
	const restored = schema.text("Original", [
		schema.marks.diffDelete.create(),
	]);
	act(() => {
		editor.view.dispatch(
			tr
				.insert(1, restored)
				.setMeta(ySyncPluginKey, { isUndoRedoOperation: true }),
		);
	});
	expect(editor.getHTML()).toContain('<del class="diff-del">Original</del>');
});
