"use client";

import { isWalkthroughBlockingDecision } from "@repo/utils/publishing-walkthrough-script";
import { Button } from "@ui/components/button";
import { TabsContent, TabsTrigger } from "@ui/components/tabs";
import { cn } from "@ui/lib";
import { CheckCircle2Icon, Loader2Icon, StarIcon } from "lucide-react";
import { BlogPostPanel } from "./BlogPostPanel";
import { CaseStudyPanel } from "./CaseStudyPanel";
import type { GenerationTabInfo, Restrictions } from "./generation-tab-state";
import {
	decisionLabel,
	isRestrictingThread,
	resolveGenerationTabStates,
	resolveRestrictions,
	restrictsPostType,
} from "./generation-tab-state";
import { LinkedInPostPanel } from "./LinkedInPostPanel";
import { NewsletterBlurbPanel } from "./NewsletterBlurbPanel";
import type { PlanningAnalysisDocument } from "./planning-analysis-content";
import { ShortPostPanel } from "./ShortPostPanel";
import { StakeholderEmailPanel } from "./StakeholderEmailPanel";
import type { TopicDecisionThread } from "./TopicQuestionsPanel";
import {
	GENERATION_ACTIVE_POST_TYPES,
	POST_TYPE_LABELS,
	type PostType,
} from "./topic-shared";
import { WalkthroughScriptPanel } from "./WalkthroughScriptPanel";
import { WebinarScriptPanel } from "./WebinarScriptPanel";

/**
 * One draft attempt as `listTopicDrafts` returns it (content excluded).
 *
 * Not exported: nothing outside this module names a single attempt — callers
 * pass whole `TopicDraftState` objects — and an export nobody imports is what
 * knip is there to catch.
 */
interface TopicDraftRow {
	id: string;
	postType: PostType;
	version: number;
	status: string;
	error: string | null;
	createdAt: string | Date;
	updatedAt: string | Date;
	isExpired?: boolean;
	/**
	 * The generated document, `null` until the attempt reaches READY.
	 *
	 * `unknown` rather than a shape: it is `Json?` on the row, and each content
	 * type stores a different document. The panel that renders one is the place
	 * that knows which, so each narrows it for itself — a union here would make
	 * every panel carry the other three's cases.
	 */
	content?: unknown;
}

export interface TopicDraftState {
	postType: PostType;
	latestAttempt: TopicDraftRow | null;
	latestReady: TopicDraftRow | null;
	/**
	 * Every READY generation, newest first — so "version 2" has a version 1
	 * behind it.
	 *
	 * REQUIRED, matching the read path's own `TopicDraftState`
	 * (`publishing-drafts.ts`), which has always sent it. Optional is what let
	 * the two newest panels ship with no version list at all and still
	 * type-check clean: a panel that never mentioned `versions` was
	 * indistinguishable from one that had none to show, so the gap surfaced
	 * only when somebody tried to restore an earlier draft. Required, the next
	 * content type fails at its panel instead of in use.
	 */
	versions: TopicDraftRow[];
}

/**
 * The AI refinement PROPOSAL sitting beside a working draft, if any.
 *
 * The client mirror of the read path's `TopicRefinementState`. Nested rather
 * than flattened onto the working draft, exactly as the query returns it and
 * for the reason that docblock gives: the proposal is a unit, and flat fields
 * would let a panel render `proposedBody` without ever having to notice
 * `status` or `isStale`.
 */
export interface TopicRefinementState {
	status: "GENERATING" | "READY" | "FAILED";
	/** What the model proposed. Null while GENERATING and on FAILED. */
	proposedBody: string | null;
	/** What the author asked for. Null when the run carried no instruction. */
	instruction: string | null;
	/**
	 * The revision's OWN safety note — what it generalized, what the
	 * instruction asked for that it could not do. Null while GENERATING and on
	 * FAILED.
	 *
	 * A different note from the one on `sourceContent`, which describes the
	 * candidate the body was adopted from. Both can be on screen at once, and
	 * they are about different documents.
	 */
	note: string | null;
	/** Why it failed. Null unless `status` is FAILED. */
	error: string | null;
	requestedById: string | null;
	/**
	 * The proposal revises text that is no longer the saved body.
	 *
	 * Decides whether Accept may be OFFERED at all: `acceptRefinement` refuses
	 * a stale proposal with `baseline_changed`, so a panel that showed the
	 * button anyway would be offering an action guaranteed to fail.
	 */
	isStale: boolean;
	/**
	 * The run's deadline passed with nothing committed — stranded, not live.
	 *
	 * Fail-open: a proposal with no deadline recorded reads as expired rather
	 * than as perpetually in progress, because the alternative is a spinner no
	 * user action can clear. The next refine reclaims it.
	 */
	isExpired: boolean;
	updatedAt: string | Date | null;
}

export interface TopicWorkingDraftState {
	postType: PostType;
	hasBody: boolean;
	/** The saved draft text. Shared project content, not author-private. */
	body: string;
	/**
	 * The refinement proposal for this content type, or null.
	 *
	 * Optional on the client only, for the reason `versions?` is: every panel
	 * test fixture that predates the proposal path omits it, and a required
	 * field would break all of them over something they have no opinion about.
	 * Absent and null mean the same thing here — no proposal.
	 */
	refinement?: TopicRefinementState | null;
	/**
	 * Which candidate the body came from. Nullable: the composite FK is
	 * `ON DELETE SET NULL ("sourceDraftId")`, so deleting a candidate keeps the
	 * body and forgets its origin.
	 */
	sourceDraftId: string | null;
	sourceOptionLabel: string | null;
	/**
	 * The candidate that body was adopted FROM, in full.
	 *
	 * A panel's "how this was generalized" note has to describe the text in the
	 * editor, and `latestReady` stops being that document the moment a
	 * regeneration nobody adopted lands on top of it. `null` for a hand-written
	 * body, or when the source row has fallen out of retention — both meaning
	 * "no note applies", which is a different answer from the newest one.
	 *
	 * `unknown` like the draft rows' own `content`: the shape belongs to each
	 * content type's own reader.
	 */
	sourceContent: unknown;
	updatedAt: string | Date;
}

/**
 * The Topic Item Page's content-generation tabs (Fizzy #1853, Phase 2B-1),
 * since the 2A rework split into three exports: the state model, row 2 of the
 * page's tab strip, and the panels.
 *
 * Replaces 2A's `GenerationTabsPlaceholder`, whose own comment named itself
 * "the only thing later phases (2B/2C) still need to replace".
 *
 * 2B-1 made the Short Post / Tweet and Blog Post tabs SELECTABLE and gave each a
 * panel showing its recommendation context (FR6/FR7), the unresolved questions
 * that will constrain it (FR8/FR9) and whether a draft exists. 2B-2 gave the
 * short post its own panel, and 2B-3 gave the blog post one — two components
 * rather than one behind a flag, because their contracts differ where it
 * matters: blog generation SEEDS a working draft on the first run (DV5/FR21)
 * and centres on an editor, where the short post produces three candidates that
 * stay candidates until a person picks one (DV4).
 *
 * With both of them panelled, the generic draft-state block 2B-1 shipped had no
 * remaining caller — `TabsContent` renders only for
 * `GENERATION_ACTIVE_POST_TYPES`, and every member of that set now has a panel —
 * so it was removed here rather than left as unreachable code with a test that
 * could no longer reach it.
 *
 * 2C-1 (Fizzy #1854) activates Case Study with a panel of its own, for the same
 * reason the other two have theirs: it carries safety fields no other type has
 * — scaffold status, customer identity, results basis, two asset lists — and a
 * shared panel would have to hide them behind a type check anyway. 2C-2
 * activates Stakeholder Email on the same argument: its safety fields are
 * release status and audience, which no other type has and which no other
 * panel could sensibly render.
 *
 * With that, every content type has a panel and NO tab reads "Coming soon" —
 * 2A's FR50 is satisfied for all of them rather than waived for one. LinkedIn
 * is the fifth, and it arrived WITH its panel in one change rather than landing
 * disabled first. Webinar / Demo Script (#1988, Task 12) is the sixth,
 * following the same pattern.
 *
 * The coming-soon branch below stays anyway, and the rule it enforces is a
 * PAIRING rather than a delay: `GENERATION_ACTIVE_POST_TYPES` is what makes a
 * tab selectable AND what mounts its `TabsContent`, so an entry added there
 * without an arm in `GenerationPanel`'s `postType === …` chain renders a
 * selectable tab whose body carries nothing type-specific — `GenerationPanel`
 * always renders its "Recommendation" section ahead of that chain, so the tab
 * looks populated and plausible rather than empty. A type that genuinely has
 * no panel yet is better left out of that set, where it reads "Coming soon" —
 * an honest placeholder beats a live tab that silently lacks its panel.
 *
 * The unresolved-question list is computed PER PANEL rather than once for the
 * strip, and that is a 2C requirement rather than a tidy-up. See
 * `GenerationPanel`.
 */

/** Every content type's generation state, derived once per render. */
export interface GenerationTabModel {
	tabs: GenerationTabInfo[];
	byPostType: Map<PostType, GenerationTabInfo>;
	/** Types whose draft is being written right now. */
	generatingPostTypes: ReadonlySet<PostType>;
	restrictions: Restrictions;
	/**
	 * Content types whose draft has moved since this reader last opened its
	 * tab. Finding #46 — "changed since last visit".
	 */
	changedSinceRead: Set<PostType>;
	/**
	 * Whether a planning analysis exists to generate FROM.
	 *
	 * Every panel in this row opens on "No planning analysis yet — run one on
	 * the Planning & Analysis tab to get a recommendation", so before one
	 * exists there is nothing here worth a click. The row says so rather than
	 * letting a reader find out one tab at a time.
	 */
	hasAnalysis: boolean;
}

/**
 * Resolve every content type's generation state once, for a page that renders
 * the triggers and the panels in two different places.
 *
 * The 2A rework splits what used to be one self-contained `GenerationTabs`
 * block into a SECOND ROW of the page's single tab strip plus panels in the
 * shared content region — so the strip and the panels no longer sit inside one
 * component that could derive this for both. Deriving it here keeps one source
 * rather than two that drift.
 */
export function buildGenerationTabModel(input: {
	analysis: PlanningAnalysisDocument | null;
	drafts: TopicDraftState[];
	workingDrafts: TopicWorkingDraftState[];
	decisionThreads: TopicDecisionThread[];
	/**
	 * When this reader last opened each content type, keyed by post type. A
	 * type they have never opened is absent — and absent means "not changed",
	 * not "changed": a tab nobody has ever been to is new, and the RECOMMENDED
	 * badge already says so. Two markers for one state would be noise.
	 */
	readMarkers?: Record<string, Date | string>;
	/** The drafts read failed. States degrade to AVAILABLE and say so. */
	hasError: boolean;
}): GenerationTabModel {
	const restrictions: Restrictions = resolveRestrictions(
		input.decisionThreads,
	);

	// A type counts as generated when it has a READY candidate OR a working
	// draft. A user who saved a body has content for that type whatever became
	// of the candidate it came from.
	const generatedPostTypes = [
		...input.drafts
			.filter((d) => d.latestReady !== null)
			.map((d) => d.postType),
		...input.workingDrafts.filter((w) => w.hasBody).map((w) => w.postType),
	];

	const tabs = resolveGenerationTabStates({
		analysis: input.analysis,
		// A failed read must not invent a generated state. Everything degrades
		// to AVAILABLE and the caller's banner says the state could not load.
		generatedPostTypes: input.hasError ? [] : generatedPostTypes,
		restrictions,
	});

	/**
	 * Which tabs have moved since this reader was last in them.
	 *
	 * Compared against the DRAFT's own timestamps, never the topic's: a topic
	 * changes for many reasons — a status flip, an assignee, an answered
	 * question — and none of those is a reason to tell somebody their blog post
	 * has changed.
	 *
	 * A failed drafts read reports nothing changed rather than guessing. The
	 * caller's banner already says the state could not load, and a "changed"
	 * dot derived from data that did not arrive is worse than silence.
	 */
	/**
	 * Types with a run in flight right now.
	 *
	 * The strip had four states and none of them meant "running", so a tab
	 * kept its old marks for the whole of a generation while the panel under
	 * it said "Writing the draft…" — and a reader who started a run and moved
	 * to another tab had nothing telling them it had finished. `isExpired` is
	 * the server's own answer to "is this really live": a GENERATING row past
	 * its deadline is stranded, not running, and marking it as running would
	 * leave a spinner on the tab forever.
	 */
	const generatingPostTypes = new Set<PostType>();
	if (!input.hasError) {
		for (const draft of input.drafts) {
			if (
				draft.latestAttempt?.status === "GENERATING" &&
				!draft.latestAttempt.isExpired
			) {
				generatingPostTypes.add(draft.postType);
			}
		}
	}

	const changedSinceRead = new Set<PostType>();
	if (!input.hasError && input.readMarkers) {
		for (const draft of input.drafts) {
			const marker = input.readMarkers[draft.postType];
			if (!marker) {
				continue;
			}
			const readAt = new Date(marker).getTime();
			if (Number.isNaN(readAt)) {
				continue;
			}
			const latest = Math.max(
				draft.latestReady
					? new Date(draft.latestReady.updatedAt).getTime()
					: 0,
				draft.latestAttempt
					? new Date(draft.latestAttempt.updatedAt).getTime()
					: 0,
			);
			if (latest > readAt) {
				changedSinceRead.add(draft.postType);
			}
		}
	}

	return {
		tabs,
		byPostType: new Map(tabs.map((t) => [t.postType, t])),
		restrictions,
		generatingPostTypes,
		hasAnalysis: input.analysis !== null,
		changedSinceRead,
	};
}

/**
 * Row 2 of the topic page's tab strip: one trigger per content type the topic
 * has actually selected.
 *
 * `postTypes` is the topic's EFFECTIVE selection (the user's override when set,
 * the AI suggestion otherwise), not every type the enum knows. A topic that
 * wants a tweet and a blog post shows two triggers, not four — which is what
 * makes "Edit post types" a control with a visible consequence rather than a
 * dialog nobody opens.
 *
 * Returns a fragment rather than its own `TabsList`: the caller owns the row so
 * that both rows drive ONE selection, and picking a content type deselects the
 * review tab instead of opening a tab inside a tab.
 */
export function GenerationTabTriggers({
	model,
	postTypes,
}: {
	model: GenerationTabModel;
	postTypes: readonly PostType[];
}) {
	return (
		<>
			{POST_TYPE_LABELS.filter((t) => postTypes.includes(t.value)).map(
				(t) => {
					const info = model.byPostType.get(t.value);
					const active = GENERATION_ACTIVE_POST_TYPES.has(t.value);
					// Muted, NOT disabled, and the difference is the whole
					// decision. Every panel here opens on "run one on the
					// Planning & Analysis tab", so before an analysis exists
					// there is nothing to do in any of them — but generation
					// itself still works, and disabling the tab would hide
					// that from someone who wants to draft anyway. It reads
					// as unavailable and stays reachable.
					// Not for a type that already HAS a draft: a generated tab
					// is useful whatever the analysis says, and muting it
					// would hide real content behind a hint about something
					// else.
					const awaitingAnalysis =
						active &&
						!model.hasAnalysis &&
						info?.state !== "GENERATED";
					return (
						<TabsTrigger
							key={t.value}
							value={t.value}
							disabled={!active}
							className={cn(
								"mb-0 rounded-full border border-border px-3 py-1 text-xs data-[state=active]:bg-foreground data-[state=active]:text-background",
								awaitingAnalysis &&
									"opacity-60 data-[state=active]:opacity-100",
							)}
						>
							<span className="sr-only">
								{t.generationLabel ?? t.label}
							</span>
							<span aria-hidden="true">{t.shortLabel}</span>
							{!active ? (
								<Badge tone="muted">Coming soon</Badge>
							) : (
								<>
									{/* `StateBadge` renders first and always:
									    it is what carries the tab's state into
									    the ACCESSIBLE NAME, including for an
									    AVAILABLE type that deliberately shows
									    no visible badge. The hint is added
									    beside it, never in place of it. */}
									{info ? (
										<StateBadge
											info={info}
											isGenerating={model.generatingPostTypes.has(
												t.value,
											)}
											unresolvedCount={
												model.restrictions.countByPostType.get(
													t.value,
												) ?? 0
											}
											hasChanged={model.changedSinceRead.has(
												t.value,
											)}
										/>
									) : null}
									{awaitingAnalysis ? (
										<span className="sr-only">
											Needs analysis
										</span>
									) : null}
								</>
							)}
						</TabsTrigger>
					);
				},
			)}
		</>
	);
}

/**
 * The generation panels, as `TabsContent` siblings of the review tabs' own
 * content. Only the selected types render, and only those with a panel.
 */
export function GenerationTabPanels({
	activeTab,
	model,
	postTypes,
	projectId,
	organizationId,
	topicId,
	analysis,
	drafts,
	workingDrafts,
	decisionThreads,
	isLoading,
	canEdit,
	onReviewQuestions,
}: {
	activeTab: string;
	model: GenerationTabModel;
	postTypes: readonly PostType[];
	projectId: string;
	organizationId: string | null;
	topicId: string;
	analysis: PlanningAnalysisDocument | null;
	drafts: TopicDraftState[];
	workingDrafts: TopicWorkingDraftState[];
	decisionThreads: TopicDecisionThread[];
	isLoading: boolean;
	/** PR2: a reader sees every panel, and none of the write controls. */
	canEdit: boolean;
	/**
	 * Take the reader to Summary & Questions.
	 *
	 * The unresolved-approval list names what is outstanding but cannot do
	 * anything about it — answering lives on the other tab, and a reader who
	 * wanted to act had to find their own way back. The tab is CLIENT state,
	 * not a route, so the panel cannot link to it; the page hands down the
	 * setter instead.
	 */
	onReviewQuestions?: () => void;
}) {
	return (
		<>
			{POST_TYPE_LABELS.filter(
				(t) =>
					postTypes.includes(t.value) &&
					GENERATION_ACTIVE_POST_TYPES.has(t.value),
			).map((t) => {
				const info = model.byPostType.get(t.value);
				return (
					<TabsContent
						key={t.value}
						value={t.value}
						forceMount
						hidden={activeTab !== t.value}
						className="space-y-4"
					>
						<GenerationPanel
							label={t.generationLabel ?? t.label}
							postType={t.value}
							projectId={projectId}
							organizationId={organizationId}
							topicId={topicId}
							canEdit={canEdit}
							info={info ?? null}
							draft={
								drafts.find((d) => d.postType === t.value) ??
								null
							}
							working={
								workingDrafts.find(
									(w) => w.postType === t.value,
								) ?? null
							}
							decisionThreads={decisionThreads}
							isLoading={isLoading}
							onReviewQuestions={onReviewQuestions}
							hasAnalysis={analysis !== null}
						/>
					</TabsContent>
				);
			})}
		</>
	);
}

/**
 * The primary state badge, plus the independent caution marker.
 *
 * FR5: state must not rely on colour alone. Every badge carries TEXT and an
 * icon, and because a Radix `TabsTrigger` renders a `<button role="tab">` whose
 * accessible name is its text content, the words become part of what a screen
 * reader announces without any `aria-label` plumbing.
 *
 * The caution marker is rendered SEPARATELY from the primary badge rather than
 * as a fifth state: the four states are exclusive and `GENERATED` outranks the
 * cautious one, so folding them together would silence the warning on exactly
 * the tabs that already have content.
 */
function StateBadge({
	info,
	isGenerating,
	unresolvedCount,
	hasChanged,
}: {
	info: GenerationTabInfo;
	isGenerating: boolean;
	/** Unresolved questions standing between this type and a clean draft. */
	unresolvedCount: number;
	hasChanged: boolean;
}) {
	// RUNNING outranks everything. Whatever the tab said a moment ago is about
	// to be replaced, and a reader who started the run and walked to another
	// tab has no other way to learn it finished.
	if (isGenerating) {
		return (
			<Badge tone="warn">
				<Loader2Icon
					className="size-3 motion-safe:animate-spin"
					aria-hidden="true"
				/>
				Generating
			</Badge>
		);
	}

	// ONE mark, not three. A tab used to carry its state, its caution and its
	// changed-since-read flag as three separate word chips — four 10px
	// uppercase pills on a row, louder than the tabs they annotated. The count
	// is the actionable half and it goes first; the rest is a shape and a
	// colour, with the words kept in the accessible name.
	// A caution can exist with NO count behind it: a type the analysis deferred
	// mints no question in 2A, so `needsAttention` is the only thing that knows.
	// Keying the mark on the count alone left exactly those tabs silent — which
	// the caution exists to prevent, since it is meant to be seen on a tab the
	// reader has not opened.
	const cautious =
		info.state === "NEEDS_CONFIRMATION" ||
		info.attention.analysisBucket ||
		info.attention.typeQuestion;

	// WHICH caution, in the accessible name. The amber mark merged three
	// independent causes, and only two of them are answerable: a type the
	// planning analysis set aside raises no question, so a bare "Needs
	// confirmation" sent its reader to a questions tab with nothing in it. The
	// visible mark is deliberately unchanged — one chip, not three — but a
	// reader who asks what it means now gets the reason rather than a label.
	const answerable = unresolvedCount > 0 || info.attention.typeQuestion;
	const cautionReason = answerable
		? unresolvedCount > 0
			? `Needs confirmation — ${unresolvedCount} unresolved ${
					unresolvedCount === 1 ? "question" : "questions"
				} before this can be drafted cleanly`
			: "Needs confirmation — an unresolved approval constrains this draft"
		: "Set aside by the planning analysis — nothing to answer here";

	if (unresolvedCount > 0 || cautious) {
		return (
			<span className="ml-1 inline-flex items-center gap-1">
				{info.state === "GENERATED" && (
					<CheckCircle2Icon
						className="size-3 text-success"
						aria-hidden="true"
					/>
				)}
				<span
					aria-hidden="true"
					className="size-2 rounded-full bg-highlight"
				/>
				{hasChanged ? (
					<span aria-hidden="true" className="text-xs">
						Changed
					</span>
				) : null}
				<span className="sr-only">
					{info.state === "GENERATED" ? "Generated, " : ""}
					{cautionReason}
					{hasChanged ? ", changed since your last visit" : ""}
				</span>
			</span>
		);
	}

	if (info.state === "GENERATED") {
		return (
			<Badge tone="done">
				<CheckCircle2Icon className="size-3" aria-hidden="true" />
				<span className="sr-only">
					{hasChanged
						? "Generated, changed since your last visit"
						: "Generated"}
				</span>
				{hasChanged ? (
					<span
						aria-hidden="true"
						className="size-1.5 rounded-full bg-current"
					/>
				) : null}
			</Badge>
		);
	}

	if (info.state === "RECOMMENDED") {
		return (
			<Badge tone="recommend">
				<StarIcon className="size-3" aria-hidden="true" />
				<span className="sr-only">Recommended</span>
			</Badge>
		);
	}

	return <span className="sr-only">Available</span>;
}

function Badge({
	tone,
	children,
}: {
	tone: "done" | "warn" | "recommend" | "muted";
	children: React.ReactNode;
}) {
	const toneClass =
		tone === "done"
			? "border-success/40 bg-success/10 text-success"
			: tone === "warn"
				? "border-highlight/40 bg-highlight/10 text-highlight"
				: tone === "recommend"
					? "border-primary/40 bg-primary/10 text-primary-active"
					: "border-border bg-muted text-muted-foreground";
	return (
		<span
			className={`ml-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide ${toneClass}`}
		>
			{children}
		</span>
	);
}

/**
 * One content type's panel: why it was recommended, what is unresolved, and
 * what has been generated so far.
 */
function GenerationPanel({
	label,
	postType,
	projectId,
	organizationId,
	topicId,
	canEdit,
	info,
	draft,
	working,
	decisionThreads,
	isLoading,
	onReviewQuestions,
	hasAnalysis,
}: {
	label: string;
	postType: PostType;
	projectId: string;
	organizationId: string | null;
	topicId: string;
	canEdit: boolean;
	info: GenerationTabInfo | null;
	draft: TopicDraftState | null;
	working: TopicWorkingDraftState | null;
	decisionThreads: TopicDecisionThread[];
	isLoading: boolean;
	onReviewQuestions?: () => void;
	hasAnalysis: boolean;
}) {
	// Only the questions that actually CONSTRAIN a draft OF THIS TYPE, and only
	// named by their subject — never by their full text. TWO lists rather than
	// one; the last paragraph below says why.
	//
	// Keyed on this panel's own `postType` via `restrictsPostType`, NOT computed
	// once for the whole strip. `EXTRA_RESTRICTING_KINDS_BY_POST_TYPE` adds three
	// kinds for CASE_STUDY that the 2B types do not restrict (`CLAIM_STRENGTH`,
	// `AUDIENCE_SCOPE`, `CODEBASE_DETAIL`) and two for STAKEHOLDER_EMAIL
	// (`AUDIENCE_SCOPE`, `CLAIM_STRENGTH` — not `CODEBASE_DETAIL`, which an
	// email to a sponsor does not run), so a hoisted post-type-agnostic list
	// would leave those tabs wearing an amber "Needs confirmation" badge for an
	// unresolved claim-strength question while this list named nothing — a
	// warning with no stated cause, and the same page-promises-one-thing /
	// generator-does-another divergence `publishing-restrictions.ts` exists to
	// prevent. It also has to be per-panel rather than per-phase: the two 2C
	// types have DIFFERENT extra sets, so one list shared between them would be
	// wrong for whichever it was not computed for. Tweet and Blog Post are
	// unchanged by the move: their extra set is empty, so `restrictsPostType`
	// reduces to `isRestrictingThread` for them.
	//
	// Two further reasons for the SHAPE of these lists, both found rather than
	// foreseen. First, an unresolved question about authorship does not change
	// what a draft may assert, so listing it here would bury the ones that do —
	// and this filters per THREAD rather than on an aggregated flag, because an
	// earlier version filtered on `restrictions.global`, a property of the whole
	// thread set, so one safety-critical question let every unresolved thread
	// through.
	//
	// Second, `TopicQuestionsPanel` on the Summary & Questions tab renders the
	// full question text and the control that ANSWERS it; both panels are
	// mounted at once, so restating the text here put the same sentence on the
	// page twice with only one of them actionable. Naming the subject says what
	// the draft will avoid and leaves answering where the answering happens.
	//
	// TWO lists, not one, and the split mirrors the generator's own. The
	// activity feeds `buildCaseStudyLockedClauses` two blocks: the threads that
	// pass `isRestrictingThread` become "NOT approved for use … write around
	// each one … or leave it out", and the ones that pass only the per-type
	// extra become "these are unsettled — do not resolve them by assumption, do
	// not assert either side". The builder's own comment calls applying the
	// first framing to the second category "actively harmful": an unresolved
	// AUDIENCE_SCOPE question under "leave it out" instructs the model to strip
	// the audience framing, and an unresolved CLAIM_STRENGTH one to drop the
	// result, when the correct behaviour is to state it qualitatively and say
	// the strength is unsettled.
	//
	// A single list headed "these will be generalized rather than asserted"
	// therefore told the reader exactly the reading the prompt rejects, for
	// exactly the two kinds it rejects it for — the page-promises-one-thing /
	// generator-does-another divergence `publishing-restrictions.ts` exists to
	// prevent, in the one direction a shared PREDICATE cannot catch on its own.
	const restrictingThreads = decisionThreads.filter((t) =>
		restrictsPostType(t, postType),
	);
	const asSubject = (t: (typeof restrictingThreads)[number]) => ({
		id: t.root.id,
		label: decisionLabel(t.root.subject, t.root.decisionKind),
	});
	const unapprovedSubjects = restrictingThreads
		.filter((t) => isRestrictingThread(t))
		.map(asSubject);
	const openQuestionSubjects = restrictingThreads
		.filter((t) => !isRestrictingThread(t))
		.map(asSubject);
	const walkthroughBlockers =
		postType === "VIDEO_WALKTHROUGH_SCRIPT"
			? decisionThreads
					.filter(isWalkthroughBlockingDecision)
					.map(asSubject)
			: [];

	if (isLoading) {
		return (
			<p className="text-muted-foreground text-sm">
				Loading draft state…
			</p>
		);
	}

	return (
		<div className="space-y-5">
			{info?.needsAttention ? (
				<p className="rounded-lg border border-highlight/40 bg-highlight/10 p-3 text-sm">
					{info.attention.globalQuestion ||
					info.attention.typeQuestion
						? "Needs confirmation — unresolved questions or approvals constrain this draft."
						: "Set aside by the planning analysis — nothing to answer here."}
				</p>
			) : null}
			<Section label="Recommendation">
				{info?.rationale ? (
					<p className="text-muted-foreground text-sm leading-relaxed">
						{info.rationale}
					</p>
				) : hasAnalysis ? (
					<p className="text-muted-foreground text-sm">
						The planning analysis doesn't say anything about {label}{" "}
						for this topic.
					</p>
				) : (
					<p className="text-muted-foreground text-sm">
						No planning analysis yet — run one on the Planning &amp;
						Analysis tab to get a recommendation.
					</p>
				)}
			</Section>

			{walkthroughBlockers.length > 0 && (
				<Section label="Inputs needed for the walkthrough">
					<p className="text-muted-foreground text-sm">
						Generation will provide a scaffold until these blockers
						are resolved.
					</p>
					<ul className="list-disc space-y-1 pl-5 text-sm">
						{walkthroughBlockers.map(({ id, label }) => (
							<li key={id}>{label}</li>
						))}
					</ul>
				</Section>
			)}

			{unapprovedSubjects.length > 0 ? (
				/* A WARNING with a way to act on it, not a grey list.
				
				   FR8/FR9: still shown rather than used to block — generation
				   produces a safe, generalized draft and says so, which is what
				   UC4 asks for, and turning an advisory into a gate on a
				   product whose own rule is "write around it" would be a
				   different feature. What changes is that the reader can now
				   DO something: answering lives on Summary & Questions, the
				   tab is client state rather than a route, so the page hands
				   down the setter and this links to it.
				
				   The subjects stay listed. The full question text and the
				   control that answers it are deliberately not repeated here
				   — both panels are mounted at once, and restating it put the
				   same sentence on the page twice with only one copy
				   actionable. */
				<section
					aria-label="Unresolved approvals"
					className="space-y-2 rounded-lg border border-highlight/40 bg-highlight/10 p-3"
					data-testid="unresolved-approvals"
				>
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						{/* The section keeps its NAME. The count is what makes
						    it actionable, but a heading that changes wording
						    with the count is one a reader cannot learn and a
						    test cannot address. */}
						<h3 className="publishing-label shrink-0">
							Unresolved approvals
						</h3>
						<p className="min-w-0 flex-1 text-muted-foreground text-xs">
							{`${unapprovedSubjects.length} to review before publishing this draft.`}
						</p>
						{onReviewQuestions ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={onReviewQuestions}
							>
								Review questions
							</Button>
						) : null}
					</div>
					<p className="text-muted-foreground text-xs leading-relaxed">
						A draft will write around each one — generalizing it,
						using a neutral placeholder, or leaving it out — rather
						than assert it:
					</p>
					<ul className="list-disc space-y-1 pl-5 text-muted-foreground text-xs leading-relaxed">
						{unapprovedSubjects.map((r) => (
							<li key={r.id}>{r.label}</li>
						))}
					</ul>
				</section>
			) : null}

			{openQuestionSubjects.length > 0 ? (
				<Section label="Unresolved questions that constrain this type">
					{/* Deliberately NOT the wording above. These decide how the
					    piece is framed, and a draft that "leaves out" its
					    audience or the strength of its result is vaguer, not
					    safer. */}
					<p className="text-muted-foreground text-sm leading-relaxed">
						These are unsettled, so a draft will not resolve them by
						assumption or assert either side. Where one decides how
						strongly a result may be stated it stays qualitative,
						and what the draft assumed is recorded under inputs
						needed:
					</p>
					<ul className="list-disc space-y-1.5 pl-5 text-muted-foreground text-sm leading-relaxed">
						{openQuestionSubjects.map((r) => (
							<li key={r.id}>{r.label}</li>
						))}
					</ul>
				</Section>
			) : null}

			{postType === "TWEET" ? (
				<ShortPostPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "LINKEDIN_POST" ? (
				<LinkedInPostPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "BLOG_POST" ? (
				<BlogPostPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "CASE_STUDY" ? (
				<CaseStudyPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "STAKEHOLDER_EMAIL" ? (
				<StakeholderEmailPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "WEBINAR_SCRIPT" ? (
				<WebinarScriptPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "NEWSLETTER_BLURB" ? (
				<NewsletterBlurbPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : postType === "VIDEO_WALKTHROUGH_SCRIPT" ? (
				<WalkthroughScriptPanel
					projectId={projectId}
					organizationId={organizationId}
					topicId={topicId}
					draft={draft}
					working={working}
					canEdit={canEdit}
				/>
			) : // Every type in `GENERATION_ACTIVE_POST_TYPES` has a panel, and
			// `TabsContent` renders only for those — so nothing reaches this
			// arm today. It is `null` rather than a shared placeholder on
			// purpose: falling through to a neighbour's panel would render the
			// wrong product under the right tab, which is worse than rendering
			// nothing.
			null}
		</div>
	);
}

function Section({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<section className="space-y-2">
			<h3 className="publishing-label">{label}</h3>
			{children}
		</section>
	);
}
