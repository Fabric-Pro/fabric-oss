"use client";

import { PROPOSAL_USE_CHAT_OR_REGENERATE } from "@repo/utils/proposal-artifact/whole-body-writers";
import { AI_PROVIDER_NOT_CONFIGURED } from "@saas/shared/lib/ai-provider-missing";
import { orpcClient } from "@shared/lib/orpc-client";
import type { useEditor } from "@tiptap/react";
import { useTranslations } from "next-intl";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useElapsedTimer } from "../../hooks/use-elapsed-timer";
import {
	isEmptyExtractionAgainstBaseline,
	isNoOpProposedContent,
} from "../../lib/confirm-noop-guards";
import type { DocumentSaveBase } from "../../lib/document-save-input";
import { describeDocumentWriteRefusal } from "../../lib/document-write-refusal";
import { getOrpcErrorData } from "../../lib/orpc-error-data";

// ─── Preview failures ─────────────────────────────────────────────────────────

/**
 * `data.code`s of a preview cut off at the model's output limit and of one
 * whose model call failed, spelled out from the `documents.updateWithContext`
 * procedure: the web bundle takes no runtime values from `@repo/api`.
 */
const CONTEXT_UPDATE_TRUNCATED = "CONTEXT_UPDATE_TRUNCATED";
const CONTEXT_UPDATE_FAILED = "CONTEXT_UPDATE_FAILED";

/**
 * The `projects.updateWithContext` key for a preview failure a person can act
 * on (Fizzy #2946), read from the error's `data.code`; `null` for any other.
 * A failed model call is said as one, not as a settings problem: sending
 * someone to settings that are already right does not get them anywhere.
 * A client-document Proposal refuses the whole-body rewrite; it is changed
 * from the chat or regenerated instead.
 */
function previewFailureKey(
	error: unknown,
):
	| "aiProviderMissing"
	| "documentTooLarge"
	| "contextNotConfigured"
	| "contextUnavailable"
	| "modelCallFailed"
	| "useChatOrRegenerate"
	| null {
	switch (getOrpcErrorData(error).code) {
		case PROPOSAL_USE_CHAT_OR_REGENERATE:
			return "useChatOrRegenerate";
		case AI_PROVIDER_NOT_CONFIGURED:
			return "aiProviderMissing";
		case CONTEXT_UPDATE_TRUNCATED:
			return "documentTooLarge";
		case "CONTEXT_SEARCH_NOT_CONFIGURED":
			return "contextNotConfigured";
		case "CONTEXT_SEARCH_UNAVAILABLE":
			return "contextUnavailable";
		case CONTEXT_UPDATE_FAILED:
			return "modelCallFailed";
		default:
			return null;
	}
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface DocumentContextUpdatePreview {
	sources: { label: string; date: string | null }[];
	hasRelevantContext: boolean;
	summary: string;
	needsHumanResolution: boolean;
	proposedContent: string | null;
	documentVersion: number;
}

type Phase = "idle" | "loading" | "diff" | "applying" | "restore";

interface UseUpdateDocumentWithContextOptions {
	projectId: string;
	documentId: string;
	organizationId: string | null;
	editor: ReturnType<typeof useEditor> | null;
	/** The reader, room and other editor operations must still allow editing when a request ends. */
	canEdit?: boolean;
	/** Extract clean markdown (diff tags stripped) from the editor. */
	getEditorMarkdownForSave: (
		editor: ReturnType<typeof useEditor> | null,
	) => string | null;
	/** Convert markdown (possibly with diff wrappers) to tiptap-compatible HTML. */
	fromMarkdown: (markdown: string) => string;
	/** Produce `<ins>`/`<del>` diff markers between two markdown strings. */
	diffPartialText: (
		baseline: string,
		newText: string,
		isComplete?: boolean,
	) => string;
	/** Invalidate server data even when the editor cannot accept the clean body. */
	onCommitted?: () => void;
	/** Adopt this base only after the editor contains the saved body. */
	onSaved: (documentVersion: number, content: string) => void;
	/**
	 * The base an editor save names right now (Fizzy #2946): the saved body
	 * the editor's content descends from, `null`/`undefined` when saves name
	 * none, or `"unavailable"` while a collaborative room has no stamp yet.
	 * Read when the preview starts and sent with the confirm, so a confirm is
	 * refused when the document changed since the preview was drafted.
	 */
	resolveBase?: () => DocumentSaveBase | null | undefined | "unavailable";
	/**
	 * Whether another editor in a collaborative room reviews an assistant
	 * proposal right now (Fizzy #2946). The room holds that proposal, so
	 * nothing of this update goes into the editor meanwhile: a preview that
	 * answers then is dropped, a confirm or reject waits, and the editor is
	 * not unlocked — its own rule unlocks it once that review is answered.
	 */
	heldElsewhere?: () => boolean;
	/**
	 * Whether what holds it is a proposal the room holds that nobody reviews
	 * any more, rather than another editor's review (Fizzy #2946): said so
	 * when it holds.
	 */
	heldUnanswered?: () => boolean;
	/** Called right before the preview's diff goes into the editor. */
	beforePreview?: () => void;
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useUpdateDocumentWithContext({
	projectId,
	documentId,
	organizationId,
	editor,
	canEdit = true,
	getEditorMarkdownForSave,
	fromMarkdown,
	diffPartialText,
	onSaved,
	onCommitted,
	resolveBase,
	heldElsewhere,
	heldUnanswered,
	beforePreview,
}: UseUpdateDocumentWithContextOptions) {
	// Everything this hook says is in the reader's locale, a refused confirm
	// included: never the server's English (Fizzy #2946).
	const t = useTranslations("projects.updateWithContext");
	const tRefusal = useTranslations("projects.documentWriteRefusal");
	const [phase, setPhase] = useState<Phase>("idle");
	const [preview, setPreview] = useState<DocumentContextUpdatePreview | null>(
		null,
	);
	const baselineRef = useRef<string>("");
	// The base of the body the preview is drafted from, captured with it.
	const previewBaseRef = useRef<DocumentSaveBase | null>(null);
	const elapsedSeconds = useElapsedTimer(phase === "loading");
	// Read when they are needed, not when the callbacks were made.
	const heldElsewhereRef = useRef(heldElsewhere);
	heldElsewhereRef.current = heldElsewhere;
	const heldUnansweredRef = useRef(heldUnanswered);
	heldUnansweredRef.current = heldUnanswered;
	const beforePreviewRef = useRef(beforePreview);
	beforePreviewRef.current = beforePreview;
	const isHeldElsewhere = useCallback(
		() => heldElsewhereRef.current?.() === true,
		[],
	);
	// Counts preview requests (Fizzy #2946). A request withdrawn, or one a
	// later request replaced, is stale: its answer touches neither the
	// hook's state nor the editor.
	const requestRef = useRef(0);
	// Each callback belongs to a mounted editor and document. An editor
	// can remain alive briefly after the component using it was removed.
	const owner = useMemo(
		() => ({ editor, projectId, organizationId, documentId }),
		[editor, projectId, organizationId, documentId],
	);
	const currentOwner = useRef<typeof owner | null>(null);
	const canEditRef = useRef(canEdit);
	canEditRef.current = canEdit;
	const applyingRef = useRef(false);
	const isApplyingNow = useCallback(() => applyingRef.current, []);
	const [confirmed, setConfirmed] = useState<{
		request: number;
		content: string;
		version: number;
		applied: boolean;
		wasEditable: boolean;
	} | null>(null);
	useLayoutEffect(() => {
		currentOwner.current = owner;
		applyingRef.current = false;
		setConfirmed(null);
		setPhase("idle");
		setPreview(null);
		return () => {
			currentOwner.current = null;
			requestRef.current += 1;
		};
	}, [owner]);

	// A chat reconnect may briefly pause editing as the save finishes.
	// Hold the review and its lock until the clean body is in place. Never
	// stamp a room as synchronized while it still contains review markup.
	useLayoutEffect(() => {
		if (
			phase !== "applying" ||
			!confirmed ||
			confirmed.request !== requestRef.current ||
			currentOwner.current !== owner ||
			!editor ||
			editor.isDestroyed ||
			!canEdit ||
			isHeldElsewhere()
		) {
			return;
		}
		let clean = false;
		try {
			clean =
				editor.commands.setContent(fromMarkdown(confirmed.content)) !==
				false;
		} catch {
			// A schema error must not stamp a marked room with the saved version.
		}
		if (!clean) {
			// Keep the lock and the submitted text. A retry is local only.
			setPhase("restore");
			return;
		}
		setConfirmed(null);
		applyingRef.current = false;
		setPhase("idle");
		setPreview(null);
		if (confirmed.wasEditable) {
			editor.setEditable(true, false);
		}
		onSaved(confirmed.version, confirmed.content);
		if (confirmed.applied) {
			toast.success(t("applied", { version: confirmed.version }));
		} else {
			toast.info(t("notApplied"));
		}
	}, [
		phase,
		confirmed,
		owner,
		editor,
		canEdit,
		isHeldElsewhere,
		fromMarkdown,
		onSaved,
		t,
	]);

	const retryRestore = useCallback(() => {
		if (
			phase === "restore" &&
			confirmed?.request === requestRef.current &&
			currentOwner.current === owner &&
			canEditRef.current &&
			editor &&
			!editor.isDestroyed &&
			!isHeldElsewhere()
		) {
			setPhase((previous) =>
				previous === "restore" ? "applying" : previous,
			);
		}
	}, [phase, confirmed, owner, editor, isHeldElsewhere]);

	const start = useCallback(async () => {
		if (
			currentOwner.current !== owner ||
			!editor ||
			editor.isDestroyed ||
			applyingRef.current ||
			phase !== "idle"
		) {
			return;
		}
		// Unlocked again unless another editor's review holds it now.
		const unlock = () => {
			if (
				canEditRef.current &&
				!editor.isDestroyed &&
				!isHeldElsewhere()
			) {
				editor.setEditable(true);
			}
		};
		if (isHeldElsewhere()) {
			toast.info(
				t(
					heldUnansweredRef.current?.() === true
						? "heldUnanswered"
						: "heldElsewhere",
				),
			);
			return;
		}

		if (!canEditRef.current) {
			return;
		}
		const baseline = getEditorMarkdownForSave(editor);
		// Null means serialization failed — there is no baseline
		// to safely diff against or send to the server. Bail before touching
		// editor/phase state so the user can just retry.
		if (baseline === null) {
			toast.error(t("readFailed"));
			return;
		}
		// The confirm names the base the preview was drafted from. A room
		// without a stamp yet has none to name, and a confirm without one
		// could write over a body saved since: try again once it has one.
		const base = resolveBase?.();
		if (base === "unavailable") {
			toast.info(t("syncing"));
			return;
		}
		const request = ++requestRef.current;
		const stale = () => request !== requestRef.current;
		previewBaseRef.current = base ?? null;
		baselineRef.current = baseline;
		// Lock the editor while the preview RPC is in flight so mid-review
		// typing isn't silently overwritten by the setContent that builds the
		// diff from baselineRef. Unlocked again before showing the diff so
		// DiffReviewBar's arrow navigation (focus + scrollIntoView) works.
		editor.setEditable(false);
		setPhase("loading");
		setPreview(null);

		try {
			const result =
				await orpcClient.projects.documents.updateWithContext({
					projectId,
					id: documentId,
					organizationId,
					preview: true,
					currentContent: baseline,
				});
			if (stale()) {
				return;
			}

			if (
				editor.isDestroyed ||
				(!canEditRef.current && !isHeldElsewhere())
			) {
				setPhase("idle");
				if (!editor.isDestroyed) {
					toast.info(t("syncing"));
				}
				return;
			}
			const previewData: DocumentContextUpdatePreview = {
				sources:
					("previewSources" in result
						? result.previewSources
						: undefined) ?? [],
				hasRelevantContext: result.hasRelevantContext,
				summary: result.summary,
				needsHumanResolution: result.needsHumanResolution,
				proposedContent: result.proposedContent ?? null,
				documentVersion: result.documentVersion ?? 0,
			};
			setPreview(previewData);

			const proposedContent = previewData.proposedContent;
			// No-op gate (belt-and-suspenders under the server-side check): the
			// preview is a no-op when there's no relevant context, no proposed
			// content, or the proposed content is normalized-identical to the
			// baseline. Never enter the diff phase for a save that would no-op.
			// The inline `!proposedContent` clause also narrows it to a non-null
			// string for the diff below.
			if (
				!result.hasRelevantContext ||
				!proposedContent ||
				isNoOpProposedContent(proposedContent, baseline)
			) {
				unlock();
				setPhase("idle");
				toast.info(result.summary || t("noUpdates"));
				return;
			}

			// Another editor's review began while this preview was drafted
			// (Fizzy #2946): the room holds that proposal now, and this one
			// was drafted from the body before it. It is dropped, not kept
			// for later, and said so; the update can be asked for again once
			// that review is answered.
			if (isHeldElsewhere()) {
				setPhase("idle");
				setPreview(null);
				toast.info(
					t(
						heldUnansweredRef.current?.() === true
							? "heldUnanswered"
							: "heldElsewhere",
					),
				);
				return;
			}
			// The body changed while the preview was drafted — in a room, a
			// colleague's edit reached this editor meanwhile (Fizzy #2946).
			// The preview, drafted from the body before, would replace that
			// edit, and a confirm would save without it: it is dropped the
			// same way, and the update can be asked for again.
			if (getEditorMarkdownForSave(editor) !== baseline) {
				unlock();
				setPhase("idle");
				setPreview(null);
				toast.info(t("changedMeanwhile"));
				return;
			}

			// Show diff in the editor. Diff markers can break ProseMirror tables,
			// so fall back to plain proposed content if fromMarkdown throws.
			const diff = diffPartialText(baseline, proposedContent, true);
			beforePreviewRef.current?.();
			try {
				editor.commands.setContent(fromMarkdown(diff));
			} catch {
				editor.commands.setContent(fromMarkdown(proposedContent));
			}
			unlock();
			setPhase("diff");
		} catch (err) {
			if (stale()) {
				return;
			}
			unlock();
			setPhase("idle");
			// No AI provider, a document too large for the model's output, or
			// a model call that failed is said with what resolves it. A
			// preview writes nothing, so any other failure is a failure to
			// draft, not to change the document.
			const failureKey = previewFailureKey(err);
			const refusal = describeDocumentWriteRefusal(err, tRefusal);
			toast.error(
				failureKey !== null
					? t(failureKey)
					: refusal.kind === "failed"
						? t("previewFailed")
						: refusal.message,
			);
		}
	}, [
		owner,
		editor,
		phase,
		projectId,
		documentId,
		organizationId,
		getEditorMarkdownForSave,
		fromMarkdown,
		diffPartialText,
		resolveBase,
		isHeldElsewhere,
		t,
		tRefusal,
	]);

	const confirm = useCallback(async () => {
		if (
			currentOwner.current !== owner ||
			!editor ||
			editor.isDestroyed ||
			!preview ||
			phase !== "diff" ||
			applyingRef.current
		) {
			return;
		}
		// Not while another editor reviews a proposal: the review stays open.
		if (isHeldElsewhere()) {
			toast.info(
				t(
					heldUnansweredRef.current?.() === true
						? "heldUnanswered"
						: "heldElsewhere",
				),
			);
			return;
		}

		if (!canEditRef.current) {
			toast.info(t("syncing"));
			return;
		}
		const finalContent = getEditorMarkdownForSave(editor);

		// Null means serialization failed outright (distinct from
		// a genuinely empty document, which is "" and a legitimate save).
		// Persisting null would write an empty document. Keep the review
		// recoverable (stay in "diff") and surface an actionable error.
		if (finalContent === null) {
			toast.error(t("confirmReadFailed"));
			return;
		}

		// Never persist an extraction that came back empty against a non-empty
		// baseline: even a legitimate "" read here would silently wipe the
		// document on save. Keep the review recoverable (stay in "diff") and
		// surface an actionable error.
		if (
			isEmptyExtractionAgainstBaseline(finalContent, baselineRef.current)
		) {
			toast.error(t("confirmReadFailed"));
			return;
		}

		const request = requestRef.current;
		setPhase("applying");
		applyingRef.current = true;
		// A successful confirm replaces the marked editor with the submitted
		// Markdown. Do not accept keystrokes that would disappear on success.
		const wasEditable = editor.isEditable;
		if (wasEditable) {
			editor.setEditable(false, false);
		}
		const base = previewBaseRef.current;
		try {
			const response =
				await orpcClient.projects.documents.updateWithContext({
					projectId,
					id: documentId,
					organizationId,
					preview: false,
					confirmedContent: finalContent,
					documentVersion: preview.documentVersion,
					...(base
						? {
								expectedVersion: base.version,
								expectedContentHash: base.contentHash,
							}
						: {}),
				});

			// Only the original editor can adopt the response. A document switch
			// must still let onCommitted refresh the original queries below.
			if (request === requestRef.current) {
				setConfirmed({
					request,
					content: finalContent,
					version: response.documentVersion,
					applied: response.applied !== false,
					wasEditable,
				});
			}
		} catch (err) {
			if (request !== requestRef.current) {
				return;
			}
			// A run writing the document, a save since the preview, or a page
			// too old to name its base: each is said in the reader's words,
			// and the review stays open.
			setPhase("diff");
			toast.error(
				getOrpcErrorData(err).code === PROPOSAL_USE_CHAT_OR_REGENERATE
					? t("useChatOrRegenerate")
					: describeDocumentWriteRefusal(err, tRefusal).message,
			);
			applyingRef.current = false;
			if (
				wasEditable &&
				request === requestRef.current &&
				canEditRef.current &&
				!editor.isDestroyed &&
				!isHeldElsewhere()
			) {
				editor.setEditable(true, false);
			}
			return;
		}
		onCommitted?.();
	}, [
		owner,
		editor,
		preview,
		phase,
		projectId,
		documentId,
		organizationId,
		getEditorMarkdownForSave,
		onCommitted,
		isHeldElsewhere,
		t,
		tRefusal,
	]);

	const reject = useCallback(() => {
		if (
			currentOwner.current !== owner ||
			!editor ||
			editor.isDestroyed ||
			applyingRef.current ||
			phase !== "diff"
		) {
			return;
		}
		// Nor a reject, which puts the body from before it back over the
		// room — and the proposal under review there.
		if (isHeldElsewhere()) {
			toast.info(
				t(
					heldUnansweredRef.current?.() === true
						? "heldUnanswered"
						: "heldElsewhere",
				),
			);
			return;
		}

		if (!canEditRef.current) {
			toast.info(t("syncing"));
			return;
		}
		setPhase("idle");
		setPreview(null);

		try {
			editor.commands.setContent(fromMarkdown(baselineRef.current));
		} catch {
			// Table structure error — phase is already idle so the user can
			// continue manually.
		}
	}, [owner, editor, phase, fromMarkdown, isHeldElsewhere, t]);

	// Another editor's review, begun at the same moment as this one, holds
	// over it (Fizzy #2946): this one withdraws without writing the editor —
	// the room holds that review's proposal, which putting this one's
	// baseline back would replace. A confirm already being saved goes on.
	const withdraw = useCallback(() => {
		if (
			currentOwner.current !== owner ||
			applyingRef.current ||
			phase === "applying"
		) {
			return;
		}
		// A preview still being drafted is withdrawn with it.
		requestRef.current += 1;
		setPhase("idle");
		setPreview(null);
	}, [owner, phase]);

	// This review holds over another begun at the same moment, whose editor
	// wrote into the room before it withdrew (Fizzy #2946): the room gets
	// this one's again — its diff while it shows one, the body it is drafted
	// from while it drafts.
	const reassert = useCallback(() => {
		if (
			currentOwner.current !== owner ||
			!editor ||
			editor.isDestroyed ||
			applyingRef.current ||
			!canEditRef.current
		) {
			return;
		}
		const proposed = preview?.proposedContent;
		try {
			if (phase === "diff" && proposed) {
				editor.commands.setContent(
					fromMarkdown(
						diffPartialText(baselineRef.current, proposed, true),
					),
				);
			} else if (phase === "loading") {
				editor.commands.setContent(fromMarkdown(baselineRef.current));
			}
		} catch {
			// Table structure error — as for the preview itself.
		}
	}, [owner, editor, phase, preview, fromMarkdown, diffPartialText]);

	// Time-based stage heuristic — the server doesn't emit progress, so we
	// approximate from elapsed time. RAG fetch + live-integration fetch
	// typically complete within ~3 s; the AI pass dominates the rest.
	const loadingStage =
		phase === "loading"
			? elapsedSeconds < 3
				? t("loadingStage.scanning")
				: t("loadingStage.drafting")
			: null;

	return {
		start,
		confirm,
		reject,
		withdraw,
		reassert,
		isApplyingNow,
		preview,
		isActive: phase !== "idle",
		isLoading: phase === "loading",
		showingDiff:
			phase === "diff" || phase === "applying" || phase === "restore",
		isApplying: phase === "applying" || phase === "restore",
		needsRestore: phase === "restore",
		retryRestore,
		loadingStage,
		elapsedSeconds,
	};
}
