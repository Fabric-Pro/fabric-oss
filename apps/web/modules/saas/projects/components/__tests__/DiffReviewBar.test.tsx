/**
 * Control-matrix tests for DiffReviewBar's `mode` prop.
 *
 * Inline (or no prop — backward-compatible) shows the per-change Accept/Reject
 * cluster + prev/next navigation. Side-by-side / Full preview hide those (the
 * live editor is behind read-only panes) but KEEP the change summary and bulk
 * Accept All / Reject All, and surface a muted "use Inline for per-change" hint.
 */
import en from "@repo/i18n/translations/en.json";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Radix Tooltip reaches for pointer-capture on mount; jsdom lacks it.
beforeAll(() => {
	if (typeof Element.prototype.hasPointerCapture !== "function") {
		Element.prototype.hasPointerCapture = () => false;
	}
	if (typeof Element.prototype.setPointerCapture !== "function") {
		Element.prototype.setPointerCapture = () => undefined;
	}
	if (typeof Element.prototype.releasePointerCapture !== "function") {
		Element.prototype.releasePointerCapture = () => undefined;
	}
});

// Resolve accessible names / hint copy to the REAL shipped strings.
const docEditor = en.tooltips.documentEditor as Record<string, string>;
vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => docEditor[key] ?? key,
}));
// The diff-outcome audit hook uses TanStack Query (needs a QueryClient); stub it
// at the module boundary, recording what is stamped.
const stamped = vi.hoisted(() => vi.fn());
vi.mock("../../hooks/useDocumentAssistantHistory", () => ({
	useRecordDocumentAssistantDiffOutcome: () => ({ mutateAsync: stamped }),
}));

import { DiffReviewBar } from "../DiffReviewBar";

// A fake editor whose doc carries one diffInsert + one diffDelete mark, so
// `findDiffRanges` yields ranges and the bar renders (it returns null when none).
function fakeDiffEditor(): Editor {
	return {
		state: {
			doc: {
				descendants: (cb: (node: unknown, pos: number) => void) => {
					cb(
						{
							isText: true,
							nodeSize: 5,
							marks: [
								{
									type: { name: "diffInsert" },
									attrs: { move: null },
								},
							],
						},
						0,
					);
					cb(
						{
							isText: true,
							nodeSize: 4,
							marks: [
								{
									type: { name: "diffDelete" },
									attrs: { move: null },
								},
							],
						},
						5,
					);
				},
			},
		},
		view: { dom: document.createElement("div") },
	} as unknown as Editor;
}

const noop = () => {};

describe("DiffReviewBar — review-mode control matrix", () => {
	it("inline mode shows per-change + nav + bulk and no inline hint", () => {
		render(
			<DiffReviewBar
				editor={fakeDiffEditor()}
				mode="inline"
				onAcceptAll={noop}
				onRejectAll={noop}
			/>,
		);
		expect(
			screen.getByRole("button", { name: docEditor.approve }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: docEditor.reject }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: docEditor.diffNext }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: docEditor.approveAll }),
		).toBeInTheDocument();
		expect(
			screen.queryByText(docEditor.diffPerChangeInInlineHint),
		).not.toBeInTheDocument();
	});

	it("side-by-side mode hides per-change + nav, keeps bulk, shows the hint", () => {
		render(
			<DiffReviewBar
				editor={fakeDiffEditor()}
				mode="sideBySide"
				onAcceptAll={noop}
				onRejectAll={noop}
			/>,
		);
		expect(
			screen.queryByRole("button", { name: docEditor.approve }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: docEditor.reject }),
		).not.toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: docEditor.diffNext }),
		).not.toBeInTheDocument();
		// Bulk controls + the inline hint remain.
		expect(
			screen.getByRole("button", { name: docEditor.approveAll }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: docEditor.rejectAll }),
		).toBeInTheDocument();
		expect(
			screen.getByText(docEditor.diffPerChangeInInlineHint),
		).toBeInTheDocument();
	});

	it.each(["sideBySide", "fullPreview"] as const)(
		"returns from %s to the current change without deciding it",
		(mode) => {
			const editor = fakeDiffEditor();
			const marker = document.createElement("span");
			marker.dataset.currentEdit = "true";
			marker.scrollIntoView = vi.fn();
			editor.view.dom.appendChild(marker);
			const props = {
				editor,
				onReviewInline: vi.fn(),
				onAcceptAll: vi.fn(),
				onRejectAll: vi.fn(),
			};
			const { rerender } = render(
				<DiffReviewBar {...props} mode="inline" />,
			);
			const next = screen.getByRole("button", {
				name: docEditor.diffNext,
			});
			next.focus();
			fireEvent.click(next);
			expect(next).toHaveFocus();
			expect(
				screen.getByRole("button", { name: /Show current change/ }),
			).toHaveTextContent("2/2");
			rerender(<DiffReviewBar {...props} mode={mode} />);
			const control = screen.getByRole("button", {
				name: docEditor.reviewIndividually,
			});
			fireEvent.keyDown(control, { key: "Enter", altKey: true });
			fireEvent.keyDown(control, { key: "ArrowUp", altKey: true });
			fireEvent.click(control);
			expect(props.onReviewInline).toHaveBeenCalledOnce();
			expect(marker.scrollIntoView).not.toHaveBeenCalled();
			rerender(<DiffReviewBar {...props} mode="inline" />);
			const current = screen.getByRole("button", {
				name: /Show current change/,
			});
			expect(current).toHaveFocus();
			expect(
				screen.getByRole("button", { name: /Show current change/ }),
			).toHaveTextContent("2/2");
			fireEvent.click(current);
			expect(marker.scrollIntoView).toHaveBeenCalledTimes(2);
			rerender(<DiffReviewBar {...props} mode="inline" isApplying />);
			fireEvent.keyDown(editor.view.dom, { key: "Enter", ctrlKey: true });
			expect(
				screen.queryByRole("button", { name: docEditor.approve }),
			).toBeNull();
			expect(props.onAcceptAll).not.toHaveBeenCalled();
			expect(props.onRejectAll).not.toHaveBeenCalled();
		},
	);

	it.each(["paused", "isApplying"] as const)(
		"closes discard confirmation while %s",
		(state) => {
			const props = {
				editor: fakeDiffEditor(),
				onAcceptAll: vi.fn(),
				onRejectAll: vi.fn(),
			};
			const { rerender } = render(<DiffReviewBar {...props} />);
			fireEvent.keyDown(
				screen.getByRole("button", { name: docEditor.approve }),
				{ key: "Escape" },
			);
			expect(screen.getByRole("alertdialog")).toBeVisible();
			rerender(<DiffReviewBar {...props} {...{ [state]: true }} />);
			rerender(<DiffReviewBar {...props} />);
			expect(screen.queryByRole("alertdialog")).toBeNull();
			expect(props.onRejectAll).not.toHaveBeenCalled();
		},
	);
	it("defaults to inline behavior when mode is omitted (backward-compatible)", () => {
		render(
			<DiffReviewBar
				editor={fakeDiffEditor()}
				onAcceptAll={noop}
				onRejectAll={noop}
			/>,
		);
		expect(
			screen.getByRole("button", { name: docEditor.approve }),
		).toBeInTheDocument();
		expect(
			screen.queryByText(docEditor.diffPerChangeInInlineHint),
		).not.toBeInTheDocument();
	});
});

/**
 * Accept All / Reject All stamp the outcome their handler answered the
 * proposal with (Fizzy #2946): an Accept that could not apply it answers
 * that nothing was accepted, and a handler with no proposal left to answer
 * says nothing, and nothing is stamped.
 */
describe("DiffReviewBar — the outcome Accept All and Reject All stamp", () => {
	const AUDIT = {
		conversationId: "conversation-example",
		projectId: "proj-1",
		organizationId: "org-example",
		messageId: "text-1",
		toolCallId: "call-1",
	};

	beforeEach(() => {
		stamped.mockReset();
	});

	function bar(answers: {
		accept?: boolean | undefined;
		reject?: boolean | undefined;
	}) {
		render(
			<DiffReviewBar
				editor={fakeDiffEditor()}
				onAcceptAll={() => answers.accept}
				onRejectAll={() => answers.reject}
				outcomeAudit={AUDIT}
			/>,
		);
	}

	it.each([
		[true, "accepted"],
		[false, "rejected"],
	])("Accept All answered %s stamps %s", (accepted, outcome) => {
		bar({ accept: accepted });
		fireEvent.click(
			screen.getByRole("button", { name: docEditor.approveAll }),
		);
		expect(stamped).toHaveBeenCalledTimes(1);
		expect(stamped).toHaveBeenCalledWith(
			expect.objectContaining({ ...AUDIT, outcome }),
		);
	});

	it("Reject All stamps rejected", () => {
		bar({ reject: false });
		fireEvent.click(
			screen.getByRole("button", { name: docEditor.rejectAll }),
		);
		expect(stamped).toHaveBeenCalledTimes(1);
		expect(stamped).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: "rejected" }),
		);
	});

	it("stamps nothing when there was no proposal to answer", () => {
		bar({});
		fireEvent.click(
			screen.getByRole("button", { name: docEditor.approveAll }),
		);
		fireEvent.click(
			screen.getByRole("button", { name: docEditor.rejectAll }),
		);
		expect(stamped).not.toHaveBeenCalled();
	});
});
