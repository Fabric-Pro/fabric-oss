/**
 * The canonical catalog of prompt actions — the things a prompt can be bound to.
 *
 * What a binding identifies is already in the data model: an agent
 * (`PromptBinding.targetKey`), the kind of output it produces (`documentType`),
 * and sometimes which kind of work item it is for (`storyKind`). What the model
 * has never carried is a human-readable name for any of it. That lived in two
 * hand-maintained copies inside the prompt components — one listing thirteen
 * agents, the other four — so which agents you could bind a prompt to depended
 * on which button you had clicked.
 *
 * Each agent DECLARES its actions as explicit `(documentType, storyKind)` pairs.
 * An earlier version inferred the kind instead: non-stage document types were
 * assumed never to be kind-scoped. The seeds disagree — `qa_analysis_generator`
 * binds QA_ANALYSIS for FEATURE, `context_update_instructions` binds
 * CONTEXT_UPDATE for both kinds, and `security_finding_ticket` binds DRAFT for
 * BUG only. An inference that is wrong for a third of the catalog is worse than
 * a table, so this is a table.
 *
 * Project-document labels are NOT restated here; they come from
 * `document-type-catalog`, which owns them product-wide. What this file owns is
 * the part that catalog cannot: the prompt-only document types
 * (`PromptBinding.documentType` is a plain String and stores both), and the
 * agents themselves.
 *
 * Kept free of imports from `@repo/database`: the web app renders this on the
 * client, and `@repo/database` depends on this package.
 */

import { AGENT_TASK_PROMPT_AGENT_KEY } from "./agent-task-prompt";
import {
	COMPLETION_CLAIM_CORRECTION_AGENT_KEY,
	COMPLETION_CLAIM_JUDGE_AGENT_KEY,
} from "./completion-claim-prompts";
import { DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY } from "./direct-chat-memory-prompt";
import { documentTypeShortLabel } from "./document-type-catalog";
import {
	FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
	FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
} from "./fabric-self-knowledge-prompt";
import { FEATURE_FLAG_CLEANUP_PROMPT_AGENT_KEY } from "./feature-flag-cleanup-prompt";
import { LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY } from "./living-memory-decisions-prompt";
import { ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY } from "./orchestrator-memory-prompt";
import { PAGE_ASK_PROMPT_AGENT_KEY } from "./page-ask-prompt";
import { PARLUME_NOTES_PROMPT_AGENT_KEY } from "./parlume-notes-prompt";
import { PARLUME_REALTIME_VOICE_PROMPT_AGENT_KEY } from "./parlume-realtime-voice-prompt";
import { PARLUME_RECAP_PROMPT_AGENT_KEY } from "./parlume-recap-prompt";
import { PARLUME_SUGGESTION_PROMPT_AGENT_KEY } from "./parlume-suggestion-prompt";
import { PROTOTYPE_PROMPT_AGENT_KEY } from "./prototype-prompt";
import { PUBLISHING_BLOG_POST_AGENT_KEY } from "./publishing-blog-post-prompt";
import { PUBLISHING_CASE_STUDY_AGENT_KEY } from "./publishing-case-study-prompt";
import { PUBLISHING_LINKEDIN_POST_AGENT_KEY } from "./publishing-linkedin-post-prompt";
import { PUBLISHING_NEWSLETTER_BLURB_AGENT_KEY } from "./publishing-newsletter-blurb-prompt";
import { PUBLISHING_PLANNING_ANALYSIS_AGENT_KEY } from "./publishing-planning-prompt";
import { PUBLISHING_REFINE_AGENT_KEY } from "./publishing-refine-prompt";
import { PUBLISHING_SHORT_POST_AGENT_KEY } from "./publishing-short-post-prompt";
import { PUBLISHING_STAKEHOLDER_EMAIL_AGENT_KEY } from "./publishing-stakeholder-email-prompt";
import { PUBLISHING_TOPIC_SUGGESTION_AGENT_KEY } from "./publishing-suggestion-prompt";
import { PUBLISHING_WEBINAR_SCRIPT_AGENT_KEY } from "./publishing-webinar-script-prompt";
import { PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY } from "./publishing-walkthrough-script";
import { RECURRING_ERROR_BUG_PROMPT_AGENT_KEY } from "./recurring-error-bug-prompt";
import { REPORT_PARAMETER_DEFAULTS_PROMPT_AGENT_KEY } from "./report-parameter-defaults-prompt";
import { REPORT_SAMPLE_PROMPT_AGENT_KEY } from "./report-sample-prompt";
import { PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY } from "./project-overview-refresh-prompt";
import { ROADMAP_SEARCH_PROMPT_AGENT_KEY } from "./roadmap-search-prompt";
import { TIME_SUGGESTION_PROMPT_AGENT_KEY } from "./time-suggestion-prompt";

export type PromptStoryKind = "FEATURE" | "BUG" | "INITIATIVE" | null;

/**
 * The client-only Main document of a coordinated Proposal (Fizzy #2801).
 *
 * Its own agent key at documentType PROPOSAL, so the coordinated job resolves
 * a prompt apart from `project_document_generator`'s PROPOSAL binding, which
 * keeps serving the Draft flow. The prompt bound here is the whole of what the
 * client reads, so the bind procedure refuses a personal (USER) binding on it.
 */
export const PROPOSAL_CLIENT_MAIN_AGENT_KEY = "proposal_client_main";

/**
 * Scoped revisions of a coordinated Proposal's client-only Main document
 * (Fizzy #2946): the instructions an AI writer follows when it changes part of
 * a Main the client will read. Client-only like
 * {@link PROPOSAL_CLIENT_MAIN_AGENT_KEY}, so it refuses a personal (USER)
 * binding and its resolver never consults the personal tier.
 */
export const PROPOSAL_CLIENT_REVISION_AGENT_KEY = "proposal_client_revision";

/**
 * The Internal Analysis a coordinated Proposal runs over its saved Main
 * document (Fizzy #2801). Only the instructions live in the prompt; the output
 * contract is supplied by the code that calls the model.
 */
export const PROPOSAL_INTERNAL_ANALYSIS_AGENT_KEY =
	"proposal_internal_analysis";

/**
 * The `data.code` of a `BAD_REQUEST` refusing a new organization or project
 * default at a prompt action the Proposal artifact supersedes, while the
 * owning organization has the artifact on (Fizzy #2946): Proposals are then
 * written from {@link PROPOSAL_CLIENT_MAIN_AGENT_KEY}, so a default at the
 * legacy slot would never run. Kept here, free of server imports, so the bind
 * and nomination procedures and the web's localized refusal copy share one
 * string.
 */
export const PROPOSAL_ACTION_SUPERSEDED = "PROPOSAL_ACTION_SUPERSEDED";

/**
 * Document types that exist only in the prompt layer.
 *
 * These share the `documentType` column with project document types but are not
 * members of the `ProjectDocumentType` enum — drafting stages, and the outputs
 * of agents that write something other than a project document.
 *
 * PASSIVE_ANALYSIS is deliberately absent: soft-deprecated per spec
 * 2026-05-19-remove-passive-analysis. Bindings that already reference it still
 * resolve; they just cannot be created.
 */
const PROMPT_DOCUMENT_LABELS: Record<string, string> = {
	// Work-item drafting stages
	PLACEHOLDER: "Placeholder",
	ACTIVE_ANALYSIS: "Active Analysis",
	SANITY_CHECK: "Sanity Check",
	DRAFT: "Draft",
	// Other prompt-layer outputs
	CLEAN_SPEC: "Clean Spec",
	CONTEXT_UPDATE: "Context Update",
	ANSWER_RECOMMENDATIONS: "Answer Recommendations",
	QA_ANALYSIS: "QA Analysis",
	STORY_BREAKDOWN: "Story Breakdown",
	TASK_PLAN: "Task Plan",
	CODE_REVIEW: "Code Review",
	ADR: "Architecture Decision Record",
	RUNBOOK: "Runbook",
	// Clarifying-question depth tiers
	MINIMAL: "Minimal",
	BALANCED: "Balanced",
	THOROUGH: "Thorough",
};

/**
 * The display label for anything `PromptBinding.documentType` can hold.
 *
 * Prompt-layer types first, then the product-wide document catalog. A value in
 * neither de-underscores rather than throwing — a binding written before a type
 * was retired should still render something a human can read.
 */
export function promptDocumentTypeLabel(documentType: string): string {
	return (
		PROMPT_DOCUMENT_LABELS[documentType] ??
		documentTypeShortLabel(documentType)
	);
}

/**
 * Tier 1 of the catalog — the product area an action belongs to.
 *
 * These follow the areas the app already has rather than inventing a parallel
 * structure, so someone looking for "the prompt behind the thing I was just
 * doing" browses the same shape of the product they were browsing a moment ago.
 */
export const PROMPT_FEATURE_TYPES = {
	PROJECT_DOCUMENTS: {
		label: "Project Documents",
		description:
			"The documents Fabric writes for a project — PRDs, architecture, specs.",
	},
	ROADMAP: {
		label: "Roadmap",
		description:
			"Re-prioritising features and bugs across the roadmap's priority bands, and searching the roadmap with AI.",
	},
	WORK_ITEMS: {
		label: "Work Items",
		description:
			"Drafting, classifying and refining features and bugs as they mature.",
	},
	QUALITY: {
		label: "Quality & Testing",
		description:
			"Test-case drafting and revision, test-run analysis, and the QA lens on a pull request.",
	},
	SECURITY: {
		label: "Security & Accessibility",
		description:
			"Guidance and false-positive rubrics injected into the scanning agents.",
	},
	MEETINGS: {
		label: "Meetings & Intake",
		description:
			"Preparing meetings, and deciding where captured action items land.",
	},
	PUBLISHING: {
		label: "Publishing Suite",
		description:
			"Turning delivered work into publishable topics, and planning what to write before anything is drafted.",
	},
	AUTOMATION: {
		label: "Workflows & Automation",
		description:
			"The agents that run inside a published workflow, usually on a schedule and with nobody watching.",
	},
	WORKSPACES: {
		label: "Workspaces",
		description:
			"What Fabric says when a published page asks it a question.",
	},
	REPORTS: {
		label: "Reports",
		description:
			"The project reports Fabric generates, and the sample a template shows before its first report.",
	},
	ASSISTANT: {
		label: "Assistant",
		description:
			"How the workspace assistant uses what it remembers from earlier conversations and runs, and how it is held to what it actually did.",
	},
} as const satisfies Record<string, { label: string; description: string }>;

export type PromptFeatureTypeKey = keyof typeof PROMPT_FEATURE_TYPES;

/** Tier 1 as an ordered list, for rendering the catalog's top level. */
export const PROMPT_FEATURE_TYPE_OPTIONS: readonly ({
	key: PromptFeatureTypeKey;
} & (typeof PROMPT_FEATURE_TYPES)[PromptFeatureTypeKey])[] = Object.entries(
	PROMPT_FEATURE_TYPES,
).map(([key, entry]) => ({ key: key as PromptFeatureTypeKey, ...entry }));

/** One thing an agent can be bound for. Mirrors a `PromptBinding` identity. */
export type PromptActionSpec = {
	documentType: string;
	storyKind: PromptStoryKind;
};

export type PromptAgentTarget = {
	/** `PromptBinding.targetKey`. */
	key: string;
	label: string;
	/**
	 * Tier 1 for this agent's actions. A drafting stage overrides to WORK_ITEMS
	 * wherever it is produced — see `promptActionFeatureType`.
	 */
	featureType: PromptFeatureTypeKey;
	/** Every `(documentType, storyKind)` this agent resolves a binding for. */
	actions: readonly PromptActionSpec[];
};

/** Shorthand for the common case: a list of document types with no story kind. */
const nonStage = (...documentTypes: string[]): PromptActionSpec[] =>
	documentTypes.map((documentType) => ({ documentType, storyKind: null }));

/** Shorthand for one document type across several kinds. */
const perKind = (
	documentType: string,
	...kinds: PromptStoryKind[]
): PromptActionSpec[] =>
	kinds.map((storyKind) => ({ documentType, storyKind }));

/**
 * Every agent a prompt can be bound to, and exactly what each can be bound for.
 *
 * Kept in step with `PROMPT_DOCUMENT_TYPE_BINDINGS` in
 * `packages/database/prisma/seed-prompts-only.ts`, which is what actually
 * creates the system bindings. `prompt-action-catalog-covers-seeds.test.ts`
 * fails when a seeded agent has no entry here, because an agent the seeds bind
 * and the catalog omits is a prompt nobody can find or re-bind from the UI.
 */
export const PROMPT_AGENT_TARGETS: readonly PromptAgentTarget[] = [
	{
		key: "project_document_generator",
		label: "Project Document Generator",
		featureType: "PROJECT_DOCUMENTS",
		actions: [
			...nonStage(
				"PRD",
				"PROPOSAL",
				"BUSINESS_CASE",
				"DESIGN_SYSTEM",
				"ARCHITECTURE",
				"TECHNICAL_SPEC",
				"USER_STORY",
				"API_SPEC",
				"QA_STRATEGY",
				"SRS",
				"TEST_PLAN",
				"STORY_BREAKDOWN",
				"TASK_PLAN",
				"CODE_REVIEW",
				"ADR",
				"RUNBOOK",
			),
			// Drafting stages. DRAFT is shared — bug_creation when BUG,
			// feature drafting when FEATURE.
			...perKind("PLACEHOLDER", "FEATURE", "BUG"),
			...perKind("DRAFT", "FEATURE", "BUG"),
			...perKind("ACTIVE_ANALYSIS", "FEATURE"),
			...perKind("SANITY_CHECK", "FEATURE"),
		],
	},
	{
		key: "document_generator",
		label: "Document Generator",
		featureType: "PROJECT_DOCUMENTS",
		actions: nonStage("GENERAL", "PRD", "PROPOSAL", "ARCHITECTURE"),
	},
	{
		// The client-only Main document of a coordinated Proposal. Editing it
		// changes everything the client reads; it cannot be overridden with a
		// personal default, and a coordinated Proposal will not generate while
		// nothing is bound here.
		key: PROPOSAL_CLIENT_MAIN_AGENT_KEY,
		label: "Client proposal (Main)",
		featureType: "PROJECT_DOCUMENTS",
		actions: nonStage("PROPOSAL"),
	},
	{
		// Revisions of that client-only Main (Fizzy #2946). Whatever an AI
		// writer changes in Main follows this prompt, so it is client-only too:
		// no personal default, and a revision refuses while nothing is bound.
		key: PROPOSAL_CLIENT_REVISION_AGENT_KEY,
		label: "Client proposal (revision)",
		featureType: "PROJECT_DOCUMENTS",
		actions: nonStage("PROPOSAL"),
	},
	{
		// The Internal Analysis of a coordinated Proposal, read only by members
		// of the owning organization. Editing it changes what the review looks
		// for; it cannot change the shape of a finding, which the code supplies.
		key: PROPOSAL_INTERNAL_ANALYSIS_AGENT_KEY,
		label: "Proposal internal analysis",
		featureType: "PROJECT_DOCUMENTS",
		actions: nonStage("PROPOSAL"),
	},
	{
		// Runs once per new story to decide BUG vs FEATURE.
		key: "work_item_classifier",
		label: "Work Item Classifier",
		featureType: "WORK_ITEMS",
		actions: nonStage("GENERAL"),
	},
	{
		// The roadmap Priority view's "Re-prioritize" button. Editing this
		// prompt changes data: it decides the band each work item is assigned,
		// and the rationale it writes becomes that change's history note.
		key: "priority_reprioritization",
		label: "Priority Reprioritization",
		featureType: "ROADMAP",
		actions: nonStage("GENERAL"),
	},
	{
		// The single-item variant of the above.
		key: "priority_reprioritization_single",
		label: "Priority Reprioritization — single item",
		featureType: "ROADMAP",
		actions: nonStage("GENERAL"),
	},
	{
		// The roadmap's AI search thread. Editing it changes how readily the
		// search asks a clarifying question and how it ranks title matches and
		// recent items. Which items it may pick from, the output fields and the
		// fencing of work-item text as untrusted data are decided code-side.
		key: ROADMAP_SEARCH_PROMPT_AGENT_KEY,
		label: "Roadmap AI Search",
		featureType: "ROADMAP",
		actions: nonStage("GENERAL"),
	},
	{
		key: "story_title_generator",
		label: "Work Item Title Generator",
		featureType: "WORK_ITEMS",
		actions: nonStage("GENERAL"),
	},
	{
		// Re-runs analysis on a work item after it changed.
		key: "feature_reanalyzer",
		label: "Feature Reanalyzer",
		featureType: "WORK_ITEMS",
		actions: perKind("DRAFT", "FEATURE"),
	},
	{
		key: "bug_reanalyzer",
		label: "Bug Reanalyzer",
		featureType: "WORK_ITEMS",
		actions: perKind("DRAFT", "BUG"),
	},
	{
		key: "feature_clean_spec_generator",
		label: "Feature Clean Spec Generator",
		featureType: "WORK_ITEMS",
		// Bound and resolved at CLEAN_SPEC (seed-prompts-only.ts,
		// resolve-story-prompt.ts) — not at the DRAFT drafting stage. This said
		// DRAFT once, and every default set through the UI landed at a slot
		// nothing reads while the seeded prompt kept running.
		actions: perKind("CLEAN_SPEC", "FEATURE"),
	},
	{
		key: "bug_clean_spec_generator",
		label: "Bug Clean Spec Generator",
		featureType: "WORK_ITEMS",
		actions: perKind("CLEAN_SPEC", "BUG"),
	},
	{
		key: "initiative_clean_spec_generator",
		label: "Initiative Full Spec Generator",
		featureType: "WORK_ITEMS",
		actions: perKind("CLEAN_SPEC", "INITIATIVE"),
	},
	{
		// Decides how many clarifying questions to ask; one prompt per depth.
		key: "clarifying_questions",
		label: "Clarifying Questions",
		featureType: "WORK_ITEMS",
		actions: nonStage("MINIMAL", "BALANCED", "THOROUGH"),
	},
	{
		key: "feature_answer_recommender",
		label: "Feature Answer Recommender",
		featureType: "WORK_ITEMS",
		actions: perKind("ANSWER_RECOMMENDATIONS", "FEATURE"),
	},
	{
		key: "bug_answer_recommender",
		label: "Bug Answer Recommender",
		featureType: "WORK_ITEMS",
		actions: perKind("ANSWER_RECOMMENDATIONS", "BUG"),
	},
	{
		// Folds newly-supplied context back into a work item.
		key: "context_update_instructions",
		label: "Context Update Instructions",
		featureType: "WORK_ITEMS",
		actions: perKind("CONTEXT_UPDATE", "FEATURE", "BUG"),
	},
	{
		// Summarises how far a work item has matured.
		key: "maturation_summary",
		label: "Maturation Summary",
		featureType: "WORK_ITEMS",
		actions: perKind("GENERAL", "FEATURE", "BUG", "INITIATIVE"),
	},
	{
		// The two halves of a duplicate merge: what the merged item says, and
		// what its acceptance criteria become.
		key: "duplicate_merge_description",
		label: "Duplicate Merge — description",
		featureType: "WORK_ITEMS",
		actions: [
			...nonStage("GENERAL"),
			...perKind("GENERAL", "FEATURE", "BUG"),
		],
	},
	{
		key: "duplicate_merge_acceptance",
		label: "Duplicate Merge — acceptance criteria",
		featureType: "WORK_ITEMS",
		actions: [
			...nonStage("GENERAL"),
			...perKind("GENERAL", "FEATURE", "BUG"),
		],
	},
	{
		// The "draft test cases from a feature" prompt used by draftTestCases.
		key: "test_case_drafter",
		label: "Test Case Drafter",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Proposes revised steps for ONE case whose feature has changed since
		// the case was drafted.
		key: "test_case_step_reviser",
		label: "Test Case Step Reviser",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Proposes revised steps by reading the diff of the pull request that
		// implemented the feature.
		key: "test_case_implementation_reviser",
		label: "Test Case Implementation Reviser",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Reviews a pull request Fabric already read for test coverage. Editing
		// it changes what the lens LOOKS FOR; it cannot widen what the lens may
		// cite — `groundFindings` enforces that in code regardless of the prompt.
		key: "pr_review_qa",
		label: "PR review — QA lens",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Explains why a test run failed.
		key: "test_failure_analyst",
		label: "Test Failure Analyst",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Drives the agentic QA runner.
		key: "qa_agentic_runner",
		label: "QA Agentic Runner",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Drives the browser that captures release-notes screenshots. Editing
		// it changes what a picture shows; it cannot widen what the browser may
		// do — the operation set and the origin guard are enforced in code.
		key: "newsletter_screenshot_capture",
		label: "Release Notes Screenshot Capture",
		featureType: "AUTOMATION",
		actions: nonStage("GENERAL"),
	},
	{
		key: "qa_analysis_generator",
		label: "QA Analysis Generator",
		featureType: "QUALITY",
		actions: perKind("QA_ANALYSIS", "FEATURE"),
	},
	{
		// The knowledge baseline + false-positive contract injected into the AI
		// security prompt. Falls back to defaultSecurityReviewerGuidance.
		key: "security_scan_reviewer",
		label: "Security scan — reviewer guidance",
		featureType: "SECURITY",
		actions: nonStage("GENERAL"),
	},
	{
		key: "accessibility_scan_reviewer",
		label: "Accessibility scan — reviewer guidance",
		featureType: "SECURITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Adversarial false-positive judge rubric applied during the on-demand
		// finding review.
		key: "security_scan_fp_judge",
		label: "Security scan — false-positive judge",
		featureType: "SECURITY",
		actions: nonStage("GENERAL"),
	},
	{
		// Turns a security finding into a bug.
		key: "security_finding_ticket",
		label: "Security finding — bug ticket",
		featureType: "SECURITY",
		actions: perKind("DRAFT", "BUG"),
	},
	{
		// The bug report the recurring-error scan files for an error group or a
		// cluster of open bug reports. Editing it changes the title style and
		// the report layout; the evidence is fenced as untrusted data
		// code-side, so it cannot be edited to follow what a log line says.
		key: RECURRING_ERROR_BUG_PROMPT_AGENT_KEY,
		label: "Recurring error — bug report",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// The cleanup proposal the feature-flag retention check files for a
		// flag due for removal. Repository usage is fenced as untrusted data
		// code-side, so an edit cannot make it follow what the code says.
		key: FEATURE_FLAG_CLEANUP_PROMPT_AGENT_KEY,
		label: "Feature flag — cleanup proposal",
		featureType: "QUALITY",
		actions: nonStage("GENERAL"),
	},
	{
		// The sample a report template shows before it has a successful run.
		// Editing it changes the sample's length, layout and tone; the screen
		// labels it as sample data whatever the prompt says.
		key: REPORT_SAMPLE_PROMPT_AGENT_KEY,
		label: "Report sample preview",
		featureType: "REPORTS",
		actions: nonStage("GENERAL"),
	},
	{
		// The starting values a new report's settings take from its project.
		// Editing it changes how they read; the person can change each one, and
		// a template can mark a setting the prompt must never fill.
		key: REPORT_PARAMETER_DEFAULTS_PROMPT_AGENT_KEY,
		label: "Report parameter defaults",
		featureType: "REPORTS",
		actions: nonStage("GENERAL"),
	},
	{
		// The Project Overview refresh (Fizzy #2188): what Fabric recommends
		// for the Brief, Goals, Feature Snapshot, Tech Stack and Project Types.
		// Editing it changes the voice and judgement; the state vocabulary, the
		// evidence rule and the fencing of sources stay in code.
		key: PROJECT_OVERVIEW_REFRESH_PROMPT_AGENT_KEY,
		label: "Project Overview refresh",
		featureType: "PROJECT_DOCUMENTS",
		actions: nonStage("GENERAL"),
	},
	{
		// The descriptions of the time entries Fabric suggests a member log,
		// and the activity each one gets. Editing it changes the wording; the
		// evidence is fenced as untrusted data code-side, and the duration,
		// project and work item never come from the model.
		key: TIME_SUGGESTION_PROMPT_AGENT_KEY,
		label: "Time suggestions",
		featureType: "REPORTS",
		actions: nonStage("GENERAL"),
	},
	{
		// The pre-meeting agenda prompt. Editing it changes the persona, the
		// section layout and every tuning rule; it cannot remove the grounding
		// and carried-forward classification clauses, appended code-side.
		key: "meeting_agenda_generator",
		label: "Meeting Agenda Generator",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// Decides whether an action item captured from a meeting or monitored
		// chat is new work or additional detail on an existing ticket. Editing
		// it changes how readily Fabric enriches rather than creates.
		key: "action_item_routing_judge",
		label: "Action Item Routing Judge",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// Reads the decisions a synced Living Memory file records, which the
		// Decisions tab offers as review candidates. Editing it changes what
		// counts as a decision and how each is worded; the file is fenced as
		// untrusted data and the output fields are fixed code-side.
		key: LIVING_MEMORY_DECISIONS_PROMPT_AGENT_KEY,
		label: "Living Memory Decision Extractor",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// Whether Parlume offers an unprompted suggestion in a live meeting's
		// chat, and how it words one. Editing it changes how often and on what
		// Parlume speaks up; the meeting material is fenced as untrusted data
		// code-side, and how often a pass runs is decided by the bridge.
		key: PARLUME_SUGGESTION_PROMPT_AGENT_KEY,
		label: "Parlume Meeting Suggestions",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// How Parlume's realtime voice behaves in a live meeting: how it
		// answers, when it hands a request to Fabric, and what it treats as
		// data. When it speaks is decided by the bridge, and the project, mode
		// and participants are appended code-side as fenced meeting data.
		key: PARLUME_REALTIME_VOICE_PROMPT_AGENT_KEY,
		label: "Parlume Realtime Voice",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// The "Since last time" post Parlume makes once when it joins a
		// meeting of a linked series. Editing it changes what the recap
		// covers and how it reads; the previous meeting and the work items are
		// fenced as untrusted data code-side, and when it posts is decided by
		// the worker.
		key: PARLUME_RECAP_PROMPT_AGENT_KEY,
		label: "Parlume Series Recap",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// The notes Parlume writes after a meeting. Editing it changes what
		// the notes cover and how they read; the transcript lines are fenced
		// as untrusted data code-side, and a note is kept only when the line
		// it cites holds its quote, whatever the wording asks for.
		key: PARLUME_NOTES_PROMPT_AGENT_KEY,
		label: "Parlume Meeting Notes",
		featureType: "MEETINGS",
		actions: nonStage("GENERAL"),
	},
	{
		// The standing orders for a workflow's Agent Task step, which runs
		// unattended. Editing it changes the house rules for every scheduled
		// agent in the organization: how it behaves when nobody can answer, how
		// it treats the data earlier steps hand it, and the shape of the HTML or
		// Markdown it must return. A node's own instructions are appended after
		// it, and the tools an agent may use are fixed by the node, not here.
		key: AGENT_TASK_PROMPT_AGENT_KEY,
		label: "Workflow Agent Task",
		featureType: "AUTOMATION",
		actions: nonStage("GENERAL"),
	},
	{
		// The instructions behind a published page's Ask. Editing it changes the
		// voice and the shape of the answers (plain text, Markdown or JSON). The
		// call has no tools, and the question and the page's context are fenced
		// as untrusted data code-side, so it cannot be edited to follow them.
		key: PAGE_ASK_PROMPT_AGENT_KEY,
		label: "Workspace Page Ask",
		featureType: "WORKSPACES",
		actions: nonStage("GENERAL"),
	},
	{
		// The instructions behind a feature's prototype page. Editing it changes
		// the page's structure and look. The safety rules and the fencing of the
		// feature's text as untrusted data are appended code-side.
		key: PROTOTYPE_PROMPT_AGENT_KEY,
		label: "Feature Prototype",
		featureType: "WORKSPACES",
		actions: nonStage("GENERAL"),
	},
	{
		// How the Orchestrator assistant reads what it remembers: the user's
		// preferences, learned patterns and recalled past conversations. Editing
		// it changes the section wording and the rules for using memory. Which
		// conversations are recalled, and how each is summarized, is decided
		// code-side.
		key: ORCHESTRATOR_MEMORY_PROMPT_AGENT_KEY,
		label: "Assistant Memory (Orchestrator)",
		featureType: "ASSISTANT",
		actions: nonStage("GENERAL"),
	},
	{
		// How the Direct assistant reads the past executions recalled for a
		// turn. Editing it changes how those executions are framed and used.
		// Which executions are recalled is decided code-side.
		key: DIRECT_CHAT_MEMORY_PROMPT_AGENT_KEY,
		label: "Assistant Memory (Direct)",
		featureType: "ASSISTANT",
		actions: nonStage("GENERAL"),
	},
	{
		// The yes/no question asked of an Advisor reply when its turn called no
		// tool: does it claim an action was done? Editing it changes what counts
		// as a claim. Which turns are checked, and the confidence a "yes" needs,
		// are decided code-side.
		key: COMPLETION_CLAIM_JUDGE_AGENT_KEY,
		label: "Assistant Completion Claim Check",
		featureType: "ASSISTANT",
		actions: nonStage("GENERAL"),
	},
	{
		// The instruction an Advisor turn gets when its reply claimed an action
		// with no tool call behind it; the turn then runs once more with the
		// same tools. Editing it changes how the assistant is told to recover.
		key: COMPLETION_CLAIM_CORRECTION_AGENT_KEY,
		label: "Assistant Completion Claim Correction",
		featureType: "ASSISTANT",
		actions: nonStage("GENERAL"),
	},
	{
		// What both assistant engines are told about Fabric itself: a short
		// product overview, that an unqualified "Fabric" means this product,
		// and to answer how-to questions from the public docs with links.
		// Whether the docs search tool is offered in a turn is decided
		// code-side and passed in as `docs_tool_available`.
		key: FABRIC_SELF_KNOWLEDGE_PROMPT_AGENT_KEY,
		label: "Assistant Fabric Product Knowledge",
		featureType: "ASSISTANT",
		actions: nonStage("GENERAL"),
	},
	{
		// The rule the Orchestrator's intake reviewer gets before deciding
		// whether to ask a clarifying question: "Fabric" means this product,
		// and a question about Fabric itself is clear.
		key: FABRIC_SELF_KNOWLEDGE_INTAKE_AGENT_KEY,
		label: "Assistant Fabric Intake Rule",
		featureType: "ASSISTANT",
		actions: nonStage("GENERAL"),
	},
	{
		// The daily scan that decides which of a project's recent work is worth
		// publishing at all, and writes the summary every Topic Item Page opens
		// with. Editing it changes what counts as newsworthy, how recency is
		// weighed and how a topic is pitched. It cannot remove the output
		// contract or the grounding rules (claims come from the given context;
		// a quiet window returns nothing; only ids present in the context are
		// cited) — those are appended code-side.
		key: PUBLISHING_TOPIC_SUGGESTION_AGENT_KEY,
		label: "Topic Suggestions",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The pre-draft planning worksheet for a publishing topic. Editing it
		// changes what the analysis considers and how it frames authorship,
		// audience and content-type advice. It cannot remove the output contract
		// or the approval rules (no asset is generated; nothing sensitive is
		// treated as approved) — those are appended code-side.
		key: PUBLISHING_PLANNING_ANALYSIS_AGENT_KEY,
		label: "Topic Planning & Analysis",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The short social post drafted from a publishing topic. Editing it
		// changes voice, length and how the three options differ from one
		// another. It cannot remove the output contract (exactly three labeled
		// options) or the approval rules — those are appended code-side, and the
		// option count is enforced by the schema before anything is persisted.
		key: PUBLISHING_SHORT_POST_AGENT_KEY,
		label: "Topic Short Post / Tweet",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The LinkedIn post drafted from a publishing topic. Its own entry
		// rather than a reuse of the short post's: a LinkedIn feed folds a post
		// behind "see more" after the first line or two and imposes no hard
		// ceiling, where X imposes a ceiling and folds nothing, so the two
		// prompts govern opposite constraints. Editing it changes voice, length
		// and how the opening earns the expand. It cannot remove the output
		// contract (exactly three labeled options) or the approval rules —
		// those are appended code-side, and the option count is enforced by the
		// schema before anything is persisted.
		key: PUBLISHING_LINKEDIN_POST_AGENT_KEY,
		label: "Topic LinkedIn Post",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// Revising a working draft a person already has, for EVERY content
		// type. One entry rather than seven, because a refinement does not vary
		// by content type: it revises a Markdown body to an instruction, and
		// every working draft body is Markdown. Editing it changes how
		// conservative a revision is and what "tighten" means in this
		// organization's voice. It cannot remove the output contract (ONE
		// complete revised document) or the approval rules — those are appended
		// code-side, and the single-document contract is enforced by the schema
		// before anything is stored.
		key: PUBLISHING_REFINE_AGENT_KEY,
		label: "Topic Draft Refinement",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The long-form blog draft written from a publishing topic. Editing it
		// changes voice, structure and how much project context reaches the
		// post. It cannot remove the output contract (one post, not a set of
		// alternatives) or the approval rules — those are appended code-side.
		key: PUBLISHING_BLOG_POST_AGENT_KEY,
		label: "Topic Blog Post",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The evidence-grounded case study written from a publishing topic.
		// Editing it changes voice, the narrative structure and how much project
		// context reaches the draft. It cannot remove the output contract (one
		// case study, not a set of alternatives) or the approval rules — no
		// unapproved customer name, quote, metric or claim is publishable —
		// those are appended code-side.
		key: PUBLISHING_CASE_STUDY_AGENT_KEY,
		label: "Topic Case Study",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The stakeholder update email written from a publishing topic. Editing
		// it changes tone, formality, the audience framing and how much project
		// context reaches the draft. It cannot remove the output contract (one
		// email, not a set of alternatives) or the grounding rules — nothing
		// invented, and no shipped-implying language unless the release status
		// says SHIPPED — those are appended code-side.
		key: PUBLISHING_STAKEHOLDER_EMAIL_AGENT_KEY,
		label: "Topic Stakeholder Email",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The webinar / demo script written from a publishing topic. Editing it
		// changes voice, the demo-flow guidance and how much project context
		// reaches the draft. It cannot remove the output contract (one script,
		// not a set of alternatives) or the approval rules — no unapproved demo
		// asset is treated as confirmed — those are appended code-side.
		key: PUBLISHING_WEBINAR_SCRIPT_AGENT_KEY,
		label: "Topic Webinar / Demo Script",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		// The newsletter blurb written from a publishing topic. Editing it
		// changes voice, how the audience framing is chosen and how much
		// project context reaches the draft. It cannot remove the output
		// contract (one blurb, not a set of alternatives) or the approval
		// rules — no unapproved asset is treated as confirmed — those are
		// appended code-side.
		key: PUBLISHING_NEWSLETTER_BLURB_AGENT_KEY,
		label: "Topic Newsletter Blurb",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
	{
		key: PUBLISHING_WALKTHROUGH_SCRIPT_AGENT_KEY,
		label: "Topic Video Walkthrough Script",
		featureType: "PUBLISHING",
		actions: nonStage("GENERAL"),
	},
];

export function findPromptAgentTarget(
	targetKey: string,
): PromptAgentTarget | undefined {
	return PROMPT_AGENT_TARGETS.find((agent) => agent.key === targetKey);
}

/** The drafting stages, which are Work Items wherever they are produced. */
const DRAFTING_STAGES: ReadonlySet<string> = new Set([
	"PLACEHOLDER",
	"ACTIVE_ANALYSIS",
	"SANITY_CHECK",
	"DRAFT",
]);

/**
 * Tier 1 for one action.
 *
 * A drafting stage is Work Items wherever it is produced. The agent that owns
 * the stage is an implementation detail, and filing "draft a feature" under
 * Project Documents — because `project_document_generator` also writes PRDs —
 * would put it exactly where nobody would look for it.
 */
export function promptActionFeatureType(
	agent: PromptAgentTarget,
	documentType: string,
): PromptFeatureTypeKey {
	return DRAFTING_STAGES.has(documentType) ? "WORK_ITEMS" : agent.featureType;
}

/**
 * An agent that never resolves a `storyKind`, so a dialog must not offer one:
 * picking a kind empties its document-type list and strands the user.
 */
export function isNonStageAgent(agent: PromptAgentTarget): boolean {
	return agent.actions.every((a) => a.storyKind === null);
}

/**
 * An agent whose only action is `(GENERAL, null)`, so it resolves exactly one
 * binding no matter what a dialog has in state.
 *
 * Deliberately NOT the same predicate as `isNonStageAgent`, though the two read
 * alike and overlap heavily. `document_generator` never resolves a storyKind
 * yet binds four document types; using the stage predicate to decide whether to
 * override the submitted documentType writes GENERAL while the dropdown still
 * shows PRD.
 */
export function isGeneralOnlyAgent(agent: PromptAgentTarget): boolean {
	return (
		agent.actions.length === 1 &&
		agent.actions[0].documentType === "GENERAL" &&
		agent.actions[0].storyKind === null
	);
}

/** The document types bindable for an agent at a given kind. */
export function bindableDocumentTypes(
	agent: PromptAgentTarget,
	storyKind: PromptStoryKind,
): readonly string[] {
	return [
		...new Set(
			agent.actions
				.filter((a) => a.storyKind === storyKind)
				.map((a) => a.documentType),
		),
	];
}

/** Tier 2 — one entry per thing a prompt can actually be bound to. */
export type PromptAction = {
	/** Stable id for routing and deep links. */
	id: string;
	targetKey: string;
	agentLabel: string;
	documentType: string;
	storyKind: PromptStoryKind;
	featureType: PromptFeatureTypeKey;
	/** What to call this action in a list. */
	label: string;
};

/** `agent:documentType:storyKind` — URL-safe and stable across label renames. */
export function promptActionId(
	targetKey: string,
	documentType: string,
	storyKind: PromptStoryKind,
): string {
	return `${targetKey}:${documentType}:${storyKind ?? "ANY"}`;
}

/**
 * The prompt actions the Proposal artifact supersedes (Fizzy #2946): with its
 * rollout gate on, a Proposal's Main document is written from
 * {@link PROPOSAL_CLIENT_MAIN_AGENT_KEY}, so a prompt at either of these slots
 * never runs for a Proposal. `document_generator`'s Proposal is read by
 * nothing at any organization, so it is superseded with the Draft flow's.
 *
 * Proposals are never kind-scoped, so the rule names an agent and a document
 * type and ignores the story kind.
 */
const PROPOSAL_ARTIFACT_SUPERSEDED_ACTIONS: readonly {
	targetKey: string;
	documentType: string;
}[] = [
	{ targetKey: "project_document_generator", documentType: "PROPOSAL" },
	{ targetKey: "document_generator", documentType: "PROPOSAL" },
];

/**
 * Whether an action is superseded for an organization whose PROPOSAL_ARTIFACT
 * gate reads `proposalArtifactOn`. A function of the gate value alone: the
 * caller reads the gate for the organization the action is shown or bound in.
 *
 * Nothing about a superseded action is deleted. Bindings saved at it stay, a
 * gate-off organization keeps offering it, and switching the gate off makes
 * them live again; only new organization and project defaults are refused, and
 * the web stops offering it.
 */
export function isSupersededPromptAction(
	targetKey: string,
	documentType: string,
	proposalArtifactOn: boolean,
): boolean {
	return (
		proposalArtifactOn &&
		PROPOSAL_ARTIFACT_SUPERSEDED_ACTIONS.some(
			(action) =>
				action.targetKey === targetKey &&
				action.documentType === documentType,
		)
	);
}

/**
 * The actions a surface offers in an organization whose gate reads
 * `proposalArtifactOn`: {@link listPromptActions} without the superseded ones,
 * entries and labels otherwise identical. With the gate off it is the full
 * list.
 */
export function listOfferedPromptActions(
	proposalArtifactOn: boolean,
): PromptAction[] {
	return listPromptActions().filter(
		(action) =>
			!isSupersededPromptAction(
				action.targetKey,
				action.documentType,
				proposalArtifactOn,
			),
	);
}

/**
 * {@link bindableDocumentTypes} without the document types whose action the
 * gate supersedes for this agent.
 */
export function offeredDocumentTypes(
	agent: PromptAgentTarget,
	storyKind: PromptStoryKind,
	proposalArtifactOn: boolean,
): readonly string[] {
	return bindableDocumentTypes(agent, storyKind).filter(
		(documentType) =>
			!isSupersededPromptAction(
				agent.key,
				documentType,
				proposalArtifactOn,
			),
	);
}

/** Display label for a story kind, or null when the binding isn't kind-scoped. */
export function storyKindLabel(
	kind: PromptStoryKind | undefined,
): "Feature" | "Bug" | "Initiative" | null {
	if (kind === "FEATURE") {
		return "Feature";
	}
	if (kind === "BUG") {
		return "Bug";
	}
	if (kind === "INITIATIVE") {
		return "Initiative";
	}
	return null;
}

/**
 * Every action a prompt can be bound to, superseded ones included. Surfaces
 * that offer actions to a person use {@link listOfferedPromptActions}; this
 * full list is for labels and for code that must see every slot.
 */
export function listPromptActions(): PromptAction[] {
	const actions: PromptAction[] = [];

	for (const agent of PROMPT_AGENT_TARGETS) {
		const generalOnly = isGeneralOnlyAgent(agent);

		for (const spec of agent.actions) {
			const label = storyKindLabel(spec.storyKind);
			const kindSuffix = label ? ` (${label})` : "";

			actions.push({
				id: promptActionId(
					agent.key,
					spec.documentType,
					spec.storyKind,
				),
				targetKey: agent.key,
				agentLabel: agent.label,
				documentType: spec.documentType,
				storyKind: spec.storyKind,
				featureType: promptActionFeatureType(agent, spec.documentType),
				// An agent that resolves exactly one thing gains nothing from
				// "— General" after its name; an agent whose actions differ
				// only by document type needs it to tell them apart.
				label: generalOnly
					? agent.label
					: `${agent.label} — ${promptDocumentTypeLabel(spec.documentType)}${kindSuffix}`,
			});
		}
	}

	return actions;
}
