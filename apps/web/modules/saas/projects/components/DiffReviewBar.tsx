"use client";

import type { Editor } from "@tiptap/react";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@ui/components/alert-dialog";
import { Button } from "@ui/components/button";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "@ui/components/tooltip";
import { Check, ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useCurrentDiff } from "../hooks/use-current-diff";
import {
	type DiffOutcomeAudit,
	useDiffOutcomeStamp,
} from "../hooks/use-diff-outcome-stamp";
import type { DiffViewMode } from "../lib/diff-view-modes";
import {
	acceptChange,
	documentWithoutUndecidedChanges,
	findReviewChanges,
	rejectChange,
} from "../lib/editor-diff-marks";

interface DiffReviewBarProps {
	editor: Editor | null;
	/**
	 * Accept / reject the whole pending diff. A handler that answers a
	 * proposal says what it answered with — an Accept that could not apply
	 * the proposal answers `false` — and that is the outcome stamped (see
	 * `outcomeAudit`); one that says nothing has nothing stamped.
	 */
	onAcceptAll: () => unknown;
	onRejectAll: () => unknown;
	/** Called before a per-change transaction so the parent can suppress auto-save */
	onBeforeChange?: () => void;
	/** Called after a per-change transaction so the parent can re-enable auto-save */
	onAfterChange?: () => void;
	/**
	 * Diff-outcome audit context. When provided, every accept / reject
	 * (per-change, or bulk with the outcome its handler answered)
	 * additionally fires `agents.conversations.recordDiffOutcome` so the
	 * History drawer's outcome chip reflects what the user did. All three fields
	 * MUST be present together; passing only some is treated as "no
	 * audit context" (skipped) so callers can opt in atomically.
	 *
	 * The audit mutation NEVER blocks the user's accept/reject flow — on
	 * failure we surface a quiet sonner toast but the editor's diff state
	 * is already the source of truth.
	 */
	outcomeAudit?: DiffOutcomeAudit;
	/**
	 * Active diff review presentation. Absent / "inline" keeps the full bar.
	 * In "sideBySide" / "fullPreview" the live editor is hidden behind read-only
	 * panes, so per-change navigation and accept/reject are suppressed and a
	 * muted hint points back to Inline; the change summary and bulk Accept All /
	 * Reject All remain (they act on the whole pending diff).
	 */
	mode?: DiffViewMode;
	onReviewInline?: () => void;
	/** Keep this review mounted while its decision is being saved. */
	isApplying?: boolean;
	/** Preserve review progress while the room is temporarily read-only. */
	paused?: boolean;
}

export function DiffReviewBar({
	editor,
	onAcceptAll,
	onRejectAll,
	onBeforeChange,
	onAfterChange,
	outcomeAudit,
	mode,
	onReviewInline,
	isApplying = false,
	paused = false,
}: DiffReviewBarProps) {
	const t = useTranslations("tooltips.documentEditor");
	// Inline is the only mode where the live editor — and thus per-change
	// navigation / accept-reject — is visible. Side-by-side / full-preview hide
	// the editor behind read-only panes, so those controls are suppressed.
	const isInline = !mode || mode === "inline";
	const [selectedIndex, setCurrentIndex] = useState(0);
	const reviewedEditor = useRef<Editor | null>(null);
	const [discarding, setDiscarding] = useState(false);
	const barRef = useRef<HTMLDivElement>(null);

	// The outcome is stamped fire-and-forget AFTER the editor's diff
	// transaction succeeds (see `useDiffOutcomeStamp`).
	const stampDiffOutcome = useDiffOutcomeStamp();
	const recordOutcome = useCallback(
		(outcome: "accepted" | "rejected") =>
			stampDiffOutcome(outcomeAudit, outcome),
		[outcomeAudit, stampDiffOutcome],
	);

	// Typing and Undo can change the marks without re-rendering the parent.
	// ProseMirror retains the document object across selection-only changes.
	const subscribe = useCallback(
		(notify: () => void) => {
			editor?.on?.("transaction", notify);
			return () => {
				editor?.off?.("transaction", notify);
			};
		},
		[editor],
	);
	const doc = useSyncExternalStore(
		subscribe,
		() => editor?.state.doc,
		() => undefined,
	);
	const ranges = useMemo(() => (doc ? findReviewChanges(doc) : []), [doc]);
	// Only report a rejection when the result really is the original body.
	// A manual edit during review must survive Finish, even after every rejection.
	const initialDoc = useRef<typeof doc>(undefined);
	const rejectedBody = useRef<typeof doc>(undefined);
	const currentButton = useRef<HTMLButtonElement>(null);
	const currentIndex = Math.min(
		selectedIndex,
		Math.max(0, ranges.length - 1),
	);
	useEffect(() => {
		if (ranges.length && editor && reviewedEditor.current !== editor) {
			initialDoc.current = editor.state.doc;
			rejectedBody.current = undefined;
			reviewedEditor.current = editor;
		} else if (reviewedEditor.current !== editor) {
			reviewedEditor.current = null;
		}
	}, [editor, ranges.length]);
	const current = ranges[currentIndex];
	const reveal = useCurrentDiff(
		editor,
		doc,
		isInline && !isApplying && !paused ? current : undefined,
	);
	const finished =
		!!editor && reviewedEditor.current === editor && ranges.length === 0;
	const allRejected = finished && !!doc && !!rejectedBody.current?.eq(doc);
	const canConfirm = finished || ranges.length > 0;
	const finishRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (finished && !isApplying && !paused) {
			finishRef.current?.focus({ preventScroll: true });
		}
	}, [finished, isApplying, paused]);

	const replacements = ranges.filter((r) => r.replacement).length;
	const additions = ranges.filter((r) => r.type === "addition").length;
	const deletions = ranges.filter(
		(r) => r.type === "deletion" && !r.replacement,
	).length;

	const scrollToRange = useCallback(
		(index: number) => {
			const range = ranges[index];
			if (!range || !editor || editor.isDestroyed) {
				return;
			}

			if (index === currentIndex) {
				editor.view.dom
					.querySelector("[data-current-edit]")
					?.scrollIntoView?.({
						block: "center",
						inline: "nearest",
					});
			} else {
				reveal.current = true;
			}
		},
		[editor, ranges, currentIndex, reveal],
	);

	// Wait for the parent to reveal the live editor before moving focus.
	const requestedInline = useRef<Editor | null>(null);
	useEffect(() => {
		if (!requestedInline.current) {
			return;
		}
		if (paused || isApplying || requestedInline.current !== editor) {
			requestedInline.current = null;
		} else if (isInline) {
			requestedInline.current = null;
			scrollToRange(currentIndex);
			currentButton.current?.focus({ preventScroll: true });
		}
	}, [currentIndex, editor, isApplying, isInline, paused, scrollToRange]);

	const goNext = useCallback(() => {
		if (ranges.length === 0) {
			return;
		}
		const next = (currentIndex + 1) % ranges.length;
		setCurrentIndex(next);
		scrollToRange(next);
	}, [currentIndex, ranges.length, scrollToRange]);

	const goPrev = useCallback(() => {
		if (ranges.length === 0) {
			return;
		}
		const prev = (currentIndex - 1 + ranges.length) % ranges.length;
		setCurrentIndex(prev);
		scrollToRange(prev);
	}, [currentIndex, ranges.length, scrollToRange]);

	// Positions are valid for the immutable document the bar rendered. Only
	// rescan when a transaction arrived before React caught up.
	const decideCurrent = useCallback(
		(outcome: "accepted" | "rejected") => {
			if (!editor || editor.isDestroyed) {
				return;
			}
			const freshRanges =
				editor.state.doc === doc
					? ranges
					: findReviewChanges(editor.state.doc);
			const range = freshRanges[currentIndex];
			if (!range) {
				return;
			}
			if (
				outcome === "rejected" &&
				!rejectedBody.current &&
				initialDoc.current?.eq(editor.state.doc)
			) {
				rejectedBody.current = documentWithoutUndecidedChanges(editor);
			}
			const decide = outcome === "accepted" ? acceptChange : rejectChange;
			onBeforeChange?.();
			try {
				reveal.current = true;
				decide(editor, range);
			} finally {
				onAfterChange?.();
			}
			if (currentIndex >= freshRanges.length - 1) {
				setCurrentIndex(Math.max(0, freshRanges.length - 2));
			}
			void recordOutcome(outcome);
		},
		[
			editor,
			doc,
			ranges,
			currentIndex,
			onBeforeChange,
			onAfterChange,
			recordOutcome,
			reveal,
		],
	);

	// Bulk accept / reject — wrap the parent's existing callback so the
	// audit fires AFTER the parent handler completes, with what it answered
	// (Fizzy #2946): stamped "accepted", an Accept that applied nothing read
	// as applied, and one with no proposal left to answer stamped one all
	// the same. We don't await the parent because it may be sync (and the
	// audit MUST NOT block).
	const stampAnswered = useCallback(
		(answered: unknown) => {
			if (typeof answered === "boolean") {
				void recordOutcome(answered ? "accepted" : "rejected");
			}
		},
		[recordOutcome],
	);
	const handleAcceptAll = useCallback(() => {
		if (canConfirm) {
			stampAnswered(allRejected ? onRejectAll() : onAcceptAll());
		}
	}, [canConfirm, allRejected, onAcceptAll, onRejectAll, stampAnswered]);

	const handleRejectAll = useCallback(() => {
		// The parent restores the full original body, including individual decisions.
		if (
			initialDoc.current &&
			editor &&
			!allRejected &&
			initialDoc.current !== editor.state.doc &&
			!initialDoc.current.eq(editor.state.doc)
		) {
			setDiscarding(true);
			return;
		}
		stampAnswered(onRejectAll());
	}, [editor, allRejected, onRejectAll, stampAnswered]);

	// Keyboard shortcuts — scoped to the editor container and the bar itself.
	// Only fires when the active element is inside the editor's DOM or this bar,
	// so typing in the CopilotKit sidebar or other inputs is not intercepted.
	useEffect(() => {
		if (isApplying || paused) {
			setDiscarding(false);
			return;
		}
		if (discarding) {
			return;
		}
		const handleKeyDown = (e: KeyboardEvent) => {
			if (
				e.defaultPrevented ||
				e.isComposing ||
				e.repeat ||
				editor?.isDestroyed
			) {
				return;
			}
			const target = e.target as HTMLElement;
			const editorDom = editor?.view?.dom;
			const barDom = barRef.current;
			// Only handle shortcuts when focus is inside the editor or the bar itself
			if (!editorDom?.contains(target) && !barDom?.contains(target)) {
				return;
			}

			if (isInline && e.altKey && e.key === "ArrowDown") {
				e.preventDefault();
				goNext();
			} else if (isInline && e.altKey && e.key === "ArrowUp") {
				e.preventDefault();
				goPrev();
			} else if (isInline && e.altKey && e.key === "Enter") {
				e.preventDefault();
				decideCurrent("accepted");
			} else if (isInline && e.altKey && e.key === "Backspace") {
				e.preventDefault();
				decideCurrent("rejected");
			} else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
				e.preventDefault();
				handleAcceptAll();
			} else if (e.key === "Escape") {
				e.preventDefault();
				if (!canConfirm) {
					onRejectAll();
				} else if (allRejected) {
					handleAcceptAll();
				} else {
					setDiscarding(true);
				}
			}
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [
		editor,
		goNext,
		goPrev,
		decideCurrent,
		handleAcceptAll,
		canConfirm,
		onRejectAll,
		allRejected,
		discarding,
		isInline,
		isApplying,
		paused,
	]);

	if (isApplying) {
		return (
			<output className="flex items-center gap-2 border-b border-border bg-muted/50 px-4 py-2 text-sm">
				<Loader2 aria-hidden className="size-4 animate-spin" />
				{t("savingReview")}
			</output>
		);
	}

	if (paused) {
		return null;
	}

	const discardDialog = (
		<AlertDialog open={discarding} onOpenChange={setDiscarding}>
			<AlertDialogContent
				onCloseAutoFocus={(e) => {
					const control =
						finishRef.current ??
						currentButton.current ??
						barRef.current?.querySelector("button");
					if (control) {
						e.preventDefault();
						control.focus({ preventScroll: true });
					}
				}}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>{t("discardQuestion")}</AlertDialogTitle>
					<AlertDialogDescription>
						{t("discardExplanation")}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>{t("continueReview")}</AlertDialogCancel>
					<AlertDialogAction
						onClick={() => stampAnswered(onRejectAll())}
					>
						{t("discardReview")}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
	if (!ranges.length && finished) {
		return (
			<div
				ref={barRef}
				className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/50 px-4 py-2 text-sm"
			>
				{discardDialog}
				<output className="mr-auto text-muted-foreground">
					{allRejected ? t("allRejected") : t("allReviewed")}
				</output>
				<div className="ml-auto flex flex-wrap justify-end gap-2">
					{!allRejected && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={handleRejectAll}
						>
							{t("discardReview")}
						</Button>
					)}
					<Button
						type="button"
						size="sm"
						ref={finishRef}
						onClick={handleAcceptAll}
					>
						<Check aria-hidden className="size-4" />
						{t("finishReview")}
					</Button>
				</div>
			</div>
		);
	}

	if (ranges.length === 0) {
		return (
			<div
				ref={barRef}
				className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 bg-background border-b border-border text-sm"
			>
				{discardDialog}
				<span className="text-muted-foreground">
					{t("noChangesToReview")}
				</span>
				<Button
					variant="outline"
					size="sm"
					className="h-7 gap-1 px-2 text-xs ml-auto"
					onClick={onRejectAll}
					aria-label={t("rejectAll")}
				>
					<X aria-hidden className="hidden size-3.5 sm:block" />
					{t("dismiss")}
				</Button>
			</div>
		);
	}

	return (
		<div
			ref={barRef}
			className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 bg-background border-b border-border text-sm"
		>
			{discardDialog}
			<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
				<span className="font-medium text-foreground">
					{ranges.length} {ranges.length === 1 ? "change" : "changes"}
				</span>
				{replacements > 0 && (
					<span>
						{replacements} {t("replaced")}
					</span>
				)}
				{additions > 0 && (
					<span className="text-portal-done">+{additions} added</span>
				)}
				{deletions > 0 && (
					<span className="text-destructive">
						-{deletions} removed
					</span>
				)}
			</div>

			{/* Navigation */}
			{isInline && (
				<div className="flex items-center gap-1 ml-auto">
					<button
						type="button"
						className="min-h-8 rounded-md px-1 text-xs tabular-nums hover:underline focus-visible:ring-2 focus-visible:ring-ring"
						ref={currentButton}
						title={t("showCurrentChange")}
						onClick={() => scrollToRange(currentIndex)}
					>
						<span className="sr-only">
							{t("showCurrentChange")}{" "}
						</span>
						<span aria-live="polite">
							{current?.replacement
								? t("replacement")
								: current?.moved
									? t("move")
									: current?.type === "addition"
										? t("insertion")
										: t("removal")}{" "}
							· {currentIndex + 1}/{ranges.length}
						</span>
					</button>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								type="button"
								className="size-8 p-0"
								onClick={goPrev}
								aria-label={t("diffPrevious")}
							>
								<ChevronUp className="h-4 w-4" />
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("diffPrevious")}</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								type="button"
								className="size-8 p-0"
								onClick={goNext}
								aria-label={t("diffNext")}
							>
								<ChevronDown className="h-4 w-4" />
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("diffNext")}</TooltipContent>
					</Tooltip>
				</div>
			)}

			{/* Per-change actions */}
			{isInline && (
				<div className="flex items-center gap-1 sm:border-l sm:border-border sm:pl-3">
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								type="button"
								className="h-8 gap-1 px-2 text-xs text-portal-done"
								onClick={() => decideCurrent("accepted")}
								aria-label={t("approve")}
							>
								<Check
									aria-hidden
									className="hidden size-3.5 sm:block"
								/>
								Accept
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("approve")}</TooltipContent>
					</Tooltip>
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								variant="ghost"
								size="sm"
								type="button"
								className="h-8 gap-1 px-2 text-xs text-destructive"
								onClick={() => decideCurrent("rejected")}
								aria-label={t("reject")}
							>
								<X
									aria-hidden
									className="hidden size-3.5 sm:block"
								/>
								Reject
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("reject")}</TooltipContent>
					</Tooltip>
				</div>
			)}
			{!isInline && onReviewInline && (
				<Button
					type="button"
					className="ml-auto"
					size="sm"
					variant="outline"
					onClick={() => {
						requestedInline.current = editor;
						onReviewInline();
					}}
				>
					{t("reviewIndividually")}
				</Button>
			)}
			{!isInline && !onReviewInline && (
				<span className="ml-auto text-xs text-muted-foreground">
					{t("diffPerChangeInInlineHint")}
				</span>
			)}

			{/* Bulk actions */}
			<div className="flex items-center gap-1 sm:border-l sm:border-border sm:pl-3">
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="default"
							size="sm"
							type="button"
							className="h-8 gap-1 px-2 text-xs"
							onClick={handleAcceptAll}
							aria-label={t("approveAll")}
						>
							<Check
								aria-hidden
								className="hidden size-3.5 sm:block"
							/>
							Accept All
						</Button>
					</TooltipTrigger>
					<TooltipContent>{t("approveAll")}</TooltipContent>
				</Tooltip>
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							variant="outline"
							size="sm"
							type="button"
							className="h-8 gap-1 px-2 text-xs"
							onClick={handleRejectAll}
							aria-label={t("rejectAll")}
						>
							<X
								aria-hidden
								className="hidden size-3.5 sm:block"
							/>
							Reject All
						</Button>
					</TooltipTrigger>
					<TooltipContent>{t("rejectAll")}</TooltipContent>
				</Tooltip>
			</div>
		</div>
	);
}
