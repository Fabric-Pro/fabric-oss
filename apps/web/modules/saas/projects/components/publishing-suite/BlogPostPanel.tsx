"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { Textarea } from "@ui/components/textarea";
import { Loader2Icon, PencilLineIcon, SparklesIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useWorkingDraftEdit } from "../../hooks/use-working-draft-edit";
import { CopyDraftButton } from "./CopyDraftButton";
import {
	CandidateDraft,
	DraftComparison,
	SavedDraftCaption,
} from "./DraftComparison";
import { DraftDownloadDropdown } from "./DraftDownloadDropdown";
import { DraftLockBanner, useDraftEditLock } from "./DraftEditLock";
import { DraftRefinementReview, useDraftRefinement } from "./DraftRefinement";
import { DraftVersions } from "./DraftVersions";
import { GeneralizationNotes } from "./GeneralizationNotes";
import type { TopicDraftState, TopicWorkingDraftState } from "./GenerationTabs";
import { GUIDANCE_MAX } from "./topic-shared";

/** Mirrors the API's own bounds, so a field cannot submit what it would reject. */

const BODY_MAX = 40000;

/**
 * The Blog Post generation panel (Fizzy #1853, Phase 2B-3).
 *
 * FR11/FR13/FR21 and FR34/FR35: optional guidance, a generate action, the one
 * editable draft it produces, and the control that adopts a later version over
 * saved work.
 *
 * Its own component rather than a mode of `ShortPostPanel`, because the two
 * products differ where it matters most: a blog generation SEEDS the working
 * draft on the first run (DV5/FR21) and this panel's centre is an editor, where
 * the short post produces three candidates that stay candidates until a person
 * picks one (DV4). One component serving both would be a flag deciding which
 * product it is.
 */

interface BlogPostDocument {
	title: string;
	subtitle: string | null;
	body: string;
	categories: string[];
	keywords: string[];
	inputsNeeded: string[];
	safetyNote: string | null;
}

/**
 * Read a blog post out of a draft's stored `content`.
 *
 * Defensive rather than trusting: `content` is `Json?`, so a row written by an
 * older shape must degrade to "nothing to show" instead of throwing inside a
 * render. A panel that crashes takes the whole Topic Item Page with it.
 */
function readBlogPostDocument(content: unknown): BlogPostDocument | null {
	if (content == null || typeof content !== "object") {
		return null;
	}
	const raw = content as Record<string, unknown>;
	if (typeof raw.title !== "string" || typeof raw.body !== "string") {
		return null;
	}
	if (!raw.title.trim() || !raw.body.trim()) {
		return null;
	}

	const strings = (value: unknown): string[] =>
		Array.isArray(value)
			? value.filter((v): v is string => typeof v === "string")
			: [];

	return {
		title: raw.title,
		subtitle: typeof raw.subtitle === "string" ? raw.subtitle : null,
		body: raw.body,
		categories: strings(raw.categories),
		keywords: strings(raw.keywords),
		inputsNeeded: strings(raw.inputsNeeded),
		safetyNote: typeof raw.safetyNote === "string" ? raw.safetyNote : null,
	};
}

export function BlogPostPanel({
	projectId,
	organizationId,
	topicId,
	draft,
	working,
	canEdit,
}: {
	projectId: string;
	organizationId: string | null;
	topicId: string;
	draft: TopicDraftState | null;
	working: TopicWorkingDraftState | null;
	/** PR2: a reader sees the draft but gets no controls. */
	canEdit: boolean;
}) {
	const queryClient = useQueryClient();
	const [guidance, setGuidance] = useState("");
	/**
	 * The edit instruction for a REFINE run, kept apart from `guidance`.
	 *
	 * Two fields rather than one, because they ask for different things and a
	 * shared one would silently carry the wrong kind of text into whichever
	 * action was pressed second. Guidance steers a draft that does not exist
	 * yet ("technical audience, 800 words"); this steers a change to one that
	 * does ("make it shorter"). Sent as `guidance` on the wire — it IS the
	 * run's instruction, and putting it there is what records it on the attempt
	 * row.
	 */
	const [refineInstruction, setRefineInstruction] = useState("");
	/**
	 * Both instructions live behind a button now, so each owns its open state
	 * and closes on submit. A popover left standing over the panel covers the
	 * draft the reader just asked it to change.
	 */
	const [guidanceOpen, setGuidanceOpen] = useState(false);
	const [refineOpen, setRefineOpen] = useState(false);
	/**
	 * The editor's text, or null for "showing what the server last returned".
	 *
	 * Null rather than a copy of the body, so a poll landing while the reader has
	 * NOT typed shows the newer text, and one landing while they HAVE typed does
	 * not silently discard what they wrote. That is the whole reason this is not
	 * initialised from `working.body` and synced in an effect: the effect version
	 * has to guess which of the two just changed.
	 */
	const { editedBody, setEditedBody, expectedUpdatedAt, savedDraftChanged } =
		useWorkingDraftEdit(working);
	const attempt = draft?.latestAttempt ?? null;
	// `isExpired` splits GENERATING in two: a LIVE run is genuinely in flight, a
	// STRANDED one will never report back on its own. The button must stay
	// enabled for the second, because the ONLY code that reclaims a stranded row
	// runs inside the NEXT attempt — disabling on `status === GENERATING` alone
	// would lock the tab with no user action able to free it.
	const isStranded = attempt?.status === "GENERATING" && attempt.isExpired;
	const isGenerating = attempt?.status === "GENERATING" && !isStranded;

	/**
	 * The refinement proposal for this content type, and the three mutations
	 * that drive it.
	 *
	 * A refinement no longer writes a draft row, so NOTHING about it can be
	 * read off `attempt`: there is no GENERATING attempt to watch, no falling
	 * edge to clear a local flag on, and no candidate to adopt. The pending
	 * state, the failure states and the review all come from the proposal the
	 * working draft carries.
	 */
	const refinement = useDraftRefinement({
		projectId,
		topicId,
		organizationId,
		postType: "BLOG_POST",
		working,
		label: "blog post",
		// Accepting replaces the saved body, so unsaved typing in the
		// editor is the one thing here a refresh cannot bring back.
		// Asked in the same words the adopt path has always used.
		confirmAccept: () =>
			!isDirty ||
			window.confirm(
				"Saving the refined blog post discards your unsaved edits. Continue?",
			),
		// The accepted text replaces what the editor was showing, so the
		// local override goes with it — otherwise the next Save writes
		// the old text back over the refinement just accepted.
		onAccepted: () => setEditedBody(null),
	});

	const invalidateDrafts = () => {
		void queryClient.invalidateQueries({
			queryKey: orpc.projects.publishingSuite.listTopicDrafts.queryKey({
				input: { projectId, topicId, organizationId },
			}),
		});
	};

	const generate = useMutation(
		orpc.projects.publishingSuite.generateBlogPost.mutationOptions({
			onSuccess: (result) => {
				// `started: false` is an ANSWER, not a failure — Temporal is down,
				// or a run this tab has not seen yet is already filling the row.
				// Reporting either as an error would send the reader looking for
				// a fault that is not theirs.
				if (!result.started) {
					toast.info(
						result.reason === "unavailable"
							? "Generation is unavailable right now. Try again in a few minutes."
							: "A blog post is already being generated for this topic.",
					);
				}
				invalidateDrafts();
			},
			onError: () => {
				toast.error("Could not start the blog post.");
			},
		}),
	);

	const adopt = useMutation(
		orpc.projects.publishingSuite.adoptBlogPostDraft.mutationOptions({
			onSuccess: () => {
				// The adopted text replaces whatever the editor was showing, so
				// the local override has to go with it — otherwise the reader
				// adopts a version and goes on looking at the old one.
				setEditedBody(null);
				toast.success("Saved as the working blog post.");
				invalidateDrafts();
			},
			onError: (error: unknown) => {
				const code = (error as { code?: string } | null)?.code;
				if (code === "CONFLICT") {
					toast.error(
						"The saved blog post changed while you were reading. Refreshed — take another look.",
					);
					invalidateDrafts();
					return;
				}
				toast.error("Could not adopt that version.");
			},
		}),
	);

	const saveBody = useMutation(
		orpc.projects.publishingSuite.saveBlogPostBody.mutationOptions({
			onSuccess: () => {
				setEditedBody(null);
				toast.success("Blog post saved.");
				invalidateDrafts();
			},
			onError: (error: unknown) => {
				// A CONFLICT means someone else changed the draft while this tab
				// was editing. The edit is NOT discarded — `editedBody` is left
				// standing so the reader can copy their text before refreshing.
				const code = (error as { code?: string } | null)?.code;
				if (code === "CONFLICT") {
					toast.error(
						"Someone else changed this blog post while you were editing. Your text is still here — copy it before refreshing.",
					);
					return;
				}
				toast.error("Could not save the blog post.");
			},
		}),
	);

	const doc = readBlogPostDocument(draft?.latestReady?.content ?? null);
	const readyId = draft?.latestReady?.id ?? null;

	const bodyValue = editedBody ?? working?.body ?? "";
	const isDirty = editedBody !== null && editedBody !== (working?.body ?? "");

	/**
	 * Whether a generated version exists that the working draft did not come
	 * from — i.e. a regeneration the reader has not adopted.
	 *
	 * `readyId` non-null FIRST, for the reason `ShortPostPanel` documents: a
	 * working draft whose source candidate was deleted carries a null
	 * `sourceDraftId` under the composite FK's `ON DELETE SET NULL`, and
	 * comparing `null !== null` would otherwise answer "no newer version" for a
	 * topic that has one.
	 */
	const hasUnadoptedVersion =
		readyId !== null && working?.sourceDraftId !== readyId;

	/**
	 * Whether the safety note describes a version the saved text did not come
	 * from.
	 *
	 * The same predicate its Case Study and Stakeholder Email siblings spell
	 * as `!bodyIsFromLatest && working?.hasBody === true`; written directly
	 * here because this panel has no export path and so no second reader for
	 * the intermediate. Gated on there being a saved body to qualify — with no
	 * working draft the sentence would be false, since there is no "version
	 * this text was saved from".
	 *
	 * This panel had no qualifier of any kind before slice A6, which made it
	 * the worst of the three rather than the reference.
	 */
	const notesDescribeAnotherVersion =
		hasUnadoptedVersion && working?.hasBody === true;

	/**
	 * The safety fields of the version the BODY came from.
	 *
	 * `doc` is the newest READY candidate — right for the comparison panes,
	 * wrong for anything describing the text in the editor. The A6 qualifier
	 * covered half of it and could not reach the other half at all: when v1 was
	 * generalized and v2 needs none, `doc.safetyNote` is null, the section does
	 * not render, and the reader loses the explanation of the document they
	 * hold while the export carries it away silently.
	 *
	 * The qualifier survives only for what it can still describe — a source row
	 * past retention, where the newest note is all there is.
	 */
	const adoptedDoc = readBlogPostDocument(working?.sourceContent ?? null);
	const safetyDoc =
		notesDescribeAnotherVersion && adoptedDoc ? adoptedDoc : doc;
	const noteDescribesAnotherVersion =
		notesDescribeAnotherVersion && adoptedDoc === null;

	const handleAdopt = (draftId: string | null = readyId) => {
		if (!draftId) {
			return;
		}
		// FR35 is satisfied structurally — generation can only CREATE a working
		// draft, never replace one — but adopting a later version over saved
		// text IS a replacement. It is the reader's own action, so this confirms
		// rather than blocks. Unsaved editor text is called out separately,
		// because that is the part no refresh brings back.
		const warning = isDirty
			? "This replaces the saved blog post AND discards your unsaved edits. Continue?"
			: "This replaces the blog post you saved earlier. Continue?";
		if (working?.hasBody && !window.confirm(warning)) {
			return;
		}
		adopt.mutate({
			projectId,
			topicId,
			organizationId,
			draftId,
			// Optimistic concurrency: when THIS tab last saw the working draft.
			// Keyed on `working` existing, NOT on `hasBody` — a row with a blank
			// body still exists and still has an `updatedAt` the server compares
			// against, so sending null for it would report every such save as
			// stale.
			expectedUpdatedAt: working ? new Date(working.updatedAt) : null,
		});
	};

	const handleSaveBody = () => {
		if (!working || !isDirty) {
			return;
		}
		saveBody.mutate({
			projectId,
			topicId,
			organizationId,
			body: bodyValue,
			expectedUpdatedAt,
		});
	};

	/**
	 * The proposal under review, or null.
	 *
	 * Gated on a saved body: the review diffs against the working draft, and
	 * with nothing saved there is no baseline to diff against. A viewer gets
	 * nothing here either — every decision this surface offers is a write, and
	 * the component refuses one anyway.
	 */
	const refinementReview = working?.hasBody ? (
		<DraftRefinementReview
			refinement={refinement}
			baseline={working.body}
			label="blog post"
			canEdit={canEdit}
		/>
	) : null;

	/** Live in one place: the run is one run wherever it was started. */
	const generatingStatus = isGenerating ? (
		<span className="text-muted-foreground text-sm" role="status">
			Writing the draft…
		</span>
	) : null;

	/**
	 * One field with two homes: the first-run block in the drafts section, and
	 * the "Regenerate draft" popover once a draft exists. Built once so the two
	 * cannot drift — they share an `id`, and a second copy of that is a second
	 * chance for the label to stop naming the field it points at. Only ever one
	 * of them is mounted, so the id stays unique on the page.
	 */
	const guidanceField = (
		<div className="space-y-2">
			<label
				className="publishing-label block"
				htmlFor="blog-post-guidance"
			>
				Guidance (optional)
			</label>

			<Textarea
				id="blog-post-guidance"
				value={guidance}
				onChange={(e) => setGuidance(e.target.value)}
				maxLength={GUIDANCE_MAX}
				rows={3}
				placeholder="Tone, audience, length, key points, categories, keywords, or things to avoid."
				disabled={isGenerating || generate.isPending}
			/>
		</div>
	);

	/**
	 * Every earlier run, and a way back into one. The rows always persisted;
	 * the read path folded them to two, so a "(version 2)" in a heading counted
	 * runs rather than naming a place you could go. Restoring is the same adopt
	 * path with an older id, which is why the server had to widen too —
	 * narrowing the lookup to `latestReady` was what made version 1 unreachable
	 * rather than merely unlisted.
	 *
	 * Built before the return because it now renders in two places: inside the
	 * drafts section for an author, and on its own for a viewer, who gets no
	 * section heading because the controls that would fill it are not theirs.
	 */
	const versionsList = (
		<DraftVersions
			versions={draft?.versions ?? []}
			adoptedId={working?.sourceDraftId ?? null}
			isAdopting={adopt.isPending}
			onAdopt={canEdit ? (id) => handleAdopt(id) : undefined}
			renderBody={(id) => {
				const doc = readBlogPostDocument(
					draft?.versions?.find((v) => v.id === id)?.content ?? null,
				);
				return doc ? (
					<div className="space-y-2">
						<p className="font-medium text-foreground text-sm">
							{doc.title}
						</p>
						<p className="whitespace-pre-wrap text-muted-foreground text-sm leading-relaxed">
							{doc.body}
						</p>
					</div>
				) : (
					<p className="text-muted-foreground text-sm">
						That version's content could not be read.
					</p>
				);
			}}
		/>
	);

	/**
	 * The two halves of the comparison, built before the return so each can
	 * ask whether the other exists.
	 *
	 * The panel used to stack them — the editor here, the generated version
	 * several sections below, the safety blocks in between — while telling the
	 * reader in prose that regenerating "writes a new version to compare
	 * against". Comparing meant scrolling, so the promise was not kept.
	 */
	const candidate =
		doc && hasUnadoptedVersion ? (
			<CandidateDraft
				version={draft?.latestReady?.version ?? null}
				title={doc.title}
				subtitle={doc.subtitle}
				body={doc.body}
				replacesSavedDraft={Boolean(working?.hasBody)}
				action={
					canEdit ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => handleAdopt()}
							disabled={adopt.isPending}
						>
							{working?.hasBody
								? "Use this version"
								: "Save as working draft"}
						</Button>
					) : null
				}
			/>
		) : null;

	const savedDraft = working?.hasBody ? (
		<section className="space-y-2">
			{savedDraftChanged ? (
				<div role="status" className="space-y-2 text-sm">
					<p>
						The saved draft changed while you were editing. Your
						text is still here; saving will check the original
						version.
					</p>
					<Button
						variant="outline"
						size="sm"
						onClick={() => setEditedBody(null)}
					>
						Discard my edits
					</Button>
				</div>
			) : null}
			<div className="flex items-baseline justify-between gap-3">
				<h3 className="publishing-label" id="blog-post-editor">
					Working blog post
				</h3>
				{isDirty ? (
					<span
						className="text-muted-foreground text-xs"
						role="status"
					>
						Unsaved changes
					</span>
				) : null}
			</div>
			{/* Only while a candidate sits beside it: with one draft on
			    screen there is nothing to tell apart. */}
			{candidate ? (
				<SavedDraftCaption>
					Saved. This is the blog post the topic holds — editing here
					changes it.
				</SavedDraftCaption>
			) : null}
			{canEdit ? (
				<>
					<Textarea
						aria-labelledby="blog-post-editor"
						value={bodyValue}
						onChange={(e) => setEditedBody(e.target.value)}
						maxLength={BODY_MAX}
						rows={20}
						className="font-mono text-sm leading-relaxed"
						disabled={saveBody.isPending}
					/>
					<div className="flex flex-wrap items-center gap-3">
						<Button
							type="button"
							onClick={handleSaveBody}
							disabled={!isDirty || saveBody.isPending}
						>
							{saveBody.isPending ? (
								<Loader2Icon
									className="mr-2 size-4 motion-safe:animate-spin"
									aria-hidden="true"
								/>
							) : null}
							Save changes
						</Button>
						{isDirty ? (
							<Button
								type="button"
								variant="ghost"
								onClick={() => setEditedBody(null)}
								disabled={saveBody.isPending}
							>
								Discard changes
							</Button>
						) : null}
						{/*
						 * A SECOND action, never a replacement for
						 * regeneration. Regenerate rebuilds the post from the
						 * planning analysis; this one revises the saved text,
						 * which is why it belongs in that text's own action
						 * row. As a field above the draft it asked the reader
						 * to describe a change to something they could not see
						 * while typing it.
						 */}
						<Popover open={refineOpen} onOpenChange={setRefineOpen}>
							<PopoverTrigger asChild>
								{/* Disabled while a run is in flight, matching
								    Regenerate. The popover's own submit was
								    already disabled, so opening it during a run
								    offered a form that could not be sent. */}
								<Button
									type="button"
									variant="outline"
									disabled={!refinement.canStart}
								>
									<PencilLineIcon
										className="mr-2 size-4"
										aria-hidden="true"
									/>
									Refine with AI
								</Button>
							</PopoverTrigger>
							<PopoverContent
								align="start"
								className="w-[min(24rem,calc(100vw-2rem))] space-y-3 p-3"
							>
								<div className="space-y-1">
									<label
										className="publishing-label block"
										htmlFor="blog-post-refine"
									>
										Refine the saved draft
									</label>
									<p className="text-muted-foreground text-xs leading-relaxed">
										Starts from the blog post you have saved
										and changes only what you ask for. The
										result comes back as a proposed revision
										of that text, shown as a diff you accept
										or discard — it does not make a new
										version, and nothing you have saved
										changes until you accept it.
									</p>
								</div>
								<Textarea
									id="blog-post-refine"
									value={refineInstruction}
									onChange={(e) =>
										setRefineInstruction(e.target.value)
									}
									maxLength={GUIDANCE_MAX}
									rows={3}
									placeholder="Make it shorter. Warmer tone. Lead with the metric."
									disabled={!refinement.canStart}
								/>
								<Button
									type="button"
									size="sm"
									onClick={() => {
										refinement.start(refineInstruction);
										setRefineOpen(false);
									}}
									// Required here where it is optional for a
									// generation: a refinement with no
									// instruction is a rewrite of the draft for
									// no stated reason, which is the one thing
									// this action cannot usefully do.
									disabled={
										!refineInstruction.trim() ||
										!refinement.canStart
									}
								>
									{refinement.isRunning ? (
										<Loader2Icon
											className="mr-2 size-4 motion-safe:animate-spin"
											aria-hidden="true"
										/>
									) : (
										<PencilLineIcon
											className="mr-2 size-4"
											aria-hidden="true"
										/>
									)}
									Refine draft
								</Button>
							</PopoverContent>
						</Popover>
						{/* The pending state where the press happened, rather than
						    only in the drafts section further down. */}
						{refinement.isRunning ? (
							<output className="flex items-center gap-2 text-muted-foreground text-sm">
								<Loader2Icon
									className="size-4 motion-safe:animate-spin"
									aria-hidden="true"
								/>
								Revising your saved blog post…
							</output>
						) : null}
						{/* Blog Post was the only panel with an editor and no
						    way to get the text OUT of it — Case Study,
						    Stakeholder Email, Newsletter and Webinar all carry
						    these. Nothing about a blog post makes it the one
						    draft nobody needs to paste somewhere. */}
						<CopyDraftButton markdown={bodyValue} />
						<DraftDownloadDropdown
							markdown={bodyValue}
							filename="blog-post"
							supportingAssetScope={{
								projectId,
								topicId,
								organizationId,
							}}
						/>
					</div>
					{/* Which AI does what, said where the two meet.
					
					    The AI Assistant rail stays docked on this tab and opens
					    with "tell me how to change the planning analysis" — true
					    of what it does, and easy to read on a draft tab as an
					    offer to change THIS text. It cannot: its readable context
					    carries the topic and the analysis and no draft at all, and
					    the one thing it writes is the analysis editor.
					
					    Said here rather than by hiding the rail, because the rail
					    is a working tool on this page — it answers questions about
					    the topic — and a tool removed because it does less than a
					    reader hoped teaches nothing. Named, not placed: the rail
					    closes itself on a narrow viewport, so "on the right" is
					    wrong on a phone the way naming a column is. */}
					<p className="text-muted-foreground text-xs leading-relaxed">
						Refine with AI is what edits this blog post — the AI
						Assistant works on the planning analysis, not on drafts.
					</p>
				</>
			) : (
				<div className="rounded-lg border border-border bg-muted/40 p-4">
					<p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
						{working.body}
					</p>
				</div>
			)}
		</section>
	) : null;

	// Advisory only: it says who else is in the draft and never refuses a write.
	const editLock = useDraftEditLock({
		projectId,
		topicId,
		organizationId,
		postType: "BLOG_POST",
		canEdit,
		hasDraft: Boolean(working?.hasBody),
		isDirty: isDirty,
	});

	return (
		<div className="space-y-5">
			<DraftLockBanner
				heldBy={editLock.heldBy}
				onTakeOver={editLock.takeOver}
			/>
			{isStranded ? (
				<p className="text-muted-foreground text-sm" role="alert">
					The last run didn't report back within its time limit.
					{canEdit ? " Generating again will start a fresh one." : ""}
				</p>
			) : null}

			{attempt?.status === "FAILED" ? (
				<p className="text-muted-foreground text-sm" role="alert">
					{attempt.error ?? "The last draft could not be generated."}
				</p>
			) : null}

			{/* ABOVE the comparison rather than in place of it. The two now
			    answer different questions and can both be true at once: the
			    comparison is a regenerated CANDIDATE beside the saved draft,
			    while this is a proposed revision OF the saved draft. A
			    refinement no longer produces a candidate, so it no longer has
			    a column in that grid to displace. */}
			{refinementReview}
			<DraftComparison saved={savedDraft} candidate={candidate} />

			{/*
			 * Regeneration belongs WITH the drafts it produces, not above the
			 * editor it does not act on. `DraftComparison` shows the newest
			 * candidate only until it is adopted, so the candidate is not a stable
			 * place to hang a control — this section is, and it already holds the
			 * version history the same run writes.
			 *
			 * "Drafts" rather than the short-form panels' "Candidate drafts",
			 * because here the candidate is NOT in this section: it renders beside
			 * the editor above, in `DraftComparison`. What this section holds is the
			 * control that makes the next draft and the list of earlier ones, and a
			 * heading promising candidates over a region containing none sends a
			 * reader looking for something that is already on screen.
			 */}
			{canEdit ? (
				<section className="space-y-3">
					<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
						<h3 className="publishing-label">Drafts</h3>
						{doc ? (
							<div className="flex items-center gap-3">
								{generatingStatus}
								<Popover
									open={guidanceOpen}
									onOpenChange={setGuidanceOpen}
								>
									<PopoverTrigger asChild>
										<Button
											type="button"
											size="sm"
											disabled={
												isGenerating ||
												generate.isPending
											}
										>
											{isGenerating ||
											generate.isPending ? (
												<Loader2Icon
													className="mr-2 size-4 motion-safe:animate-spin"
													aria-hidden="true"
												/>
											) : (
												<SparklesIcon
													className="mr-2 size-4"
													aria-hidden="true"
												/>
											)}
											Regenerate draft
										</Button>
									</PopoverTrigger>
									<PopoverContent
										align="end"
										className="w-[min(24rem,calc(100vw-2rem))] space-y-3 p-3"
									>
										<p className="text-muted-foreground text-xs leading-relaxed">
											Regenerating writes a new version to
											compare against. The blog post you
											have saved is not affected until you
											adopt it.
										</p>
										{guidanceField}
										<Button
											type="button"
											size="sm"
											onClick={() => {
												generate.mutate({
													projectId,
													topicId,
													organizationId,
													guidance:
														guidance.trim() || null,
												});
												setGuidanceOpen(false);
											}}
											disabled={
												isGenerating ||
												generate.isPending
											}
										>
											<SparklesIcon
												className="mr-2 size-4"
												aria-hidden="true"
											/>
											Regenerate
										</Button>
									</PopoverContent>
								</Popover>
							</div>
						) : null}
					</div>
					{/*
					 * The FIRST run keeps its field on the page. There is no draft
					 * yet for a button to sit on, and someone who has never run this
					 * tab should be shown what steers it rather than have to find it
					 * behind a popover. Once a draft exists the same field moves into
					 * the popover above — one `guidanceField`, never two copies.
					 */}
					{doc ? null : (
						<div className="space-y-2">
							{guidanceField}
							<div className="flex items-center gap-3">
								<Button
									type="button"
									onClick={() =>
										generate.mutate({
											projectId,
											topicId,
											organizationId,
											guidance: guidance.trim() || null,
										})
									}
									disabled={
										isGenerating || generate.isPending
									}
								>
									{isGenerating || generate.isPending ? (
										<Loader2Icon
											className="mr-2 size-4 motion-safe:animate-spin"
											aria-hidden="true"
										/>
									) : (
										<SparklesIcon
											className="mr-2 size-4"
											aria-hidden="true"
										/>
									)}
									Generate blog post
								</Button>
								{generatingStatus}
							</div>
						</div>
					)}
					{versionsList}
				</section>
			) : (
				versionsList
			)}

			{doc ? (
				<>
					{safetyDoc?.safetyNote ? (
						<GeneralizationNotes
							heading="How this was generalized"
							note={safetyDoc.safetyNote}
							describesAnotherVersion={
								noteDescribesAnotherVersion
							}
						/>
					) : null}

					{doc.categories.length > 0 ? (
						<section className="space-y-2">
							<h3 className="publishing-label">
								Suggested categories
							</h3>
							<p className="text-muted-foreground text-sm">
								{doc.categories.join(", ")}
							</p>
						</section>
					) : null}

					{doc.keywords.length > 0 ? (
						<section className="space-y-2">
							<h3 className="publishing-label">
								Suggested keywords
							</h3>
							<p className="text-muted-foreground text-sm">
								{doc.keywords.join(", ")}
							</p>
						</section>
					) : null}
				</>
			) : !isGenerating &&
				attempt?.status !== "FAILED" &&
				!working?.hasBody ? (
				<p className="text-muted-foreground text-sm">
					No blog post draft yet.
				</p>
			) : null}
		</div>
	);
}
