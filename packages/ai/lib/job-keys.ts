/**
 * Canonical job keys for AI invocation tagging (Fizzy #1894).
 *
 * Scheduled and background pipelines that invoke AI pass one of these keys as
 * `jobType` on the `AIOperationContext` given to `getAIModelWithMetadata` /
 * `getAIEmbeddingModelWithMetadata`, so their `AiUsageLog` rows are
 * distinguishable from user-initiated ones. Surfaces billed outside the token
 * economy (image generation, transcription) use the same field on their
 * invocation-marker rows.
 *
 * The DB column is a plain string on purpose: dashboards must tolerate keys
 * this build does not know yet (older/newer app versions write concurrently)
 * — treat the strings as append-only, like {@link AI_FEATURE_KEYS}.
 */
export const AI_JOB_TYPES = [
	/** Scheduled report generation runs. */
	"scheduled-report",
	/** Daily brief summarization (including its release-note summaries). */
	"daily-brief",
	/** Meeting transcript sync and meeting-derived insight pipelines. */
	"meeting-transcript-sync",
	/** Parlume link-only meeting notes generated after transcript finalization. */
	"parlume-meeting-notes",
	/** Image generation (per-image billing; logged as an invocation marker). */
	"image-generation",
	/** Audio/video transcription (SDK exposes no tokens; marker row only). */
	"transcription",
	/** Scheduled workflow-builder executions. */
	"workflow-builder",
	/** Newsletter stakeholder release-note curation (hourly cron). */
	"newsletter-curation",
	/**
	 * Release-notes screenshot capture: the browser steps a model decides to
	 * reach the screen a highlight changed. Its own key so the capture's cost
	 * per issue reads separately from curation's.
	 */
	"newsletter-screenshot",
	/** Publishing-suggestion topic summarization (daily cron). */
	"publishing-suggestion",
	/**
	 * The same topic summarization, started by a person's "Scan for topics"
	 * click. Its own key because the click is not the project owner's, whose
	 * name the run carries: it runs on the organization's shared ChatGPT
	 * plans, never the owner's own (Fizzy #2770).
	 */
	"publishing-suggestion-manual",
	/**
	 * Publishing-suite topic Planning & Analysis (#1851).
	 *
	 * Separate from `publishing-suggestion` because the spend behaves nothing
	 * like it: this one is user-initiated, on demand, and runs a much longer
	 * prompt over one topic's own sources. Folding the two together would hide a
	 * per-click cost inside a daily cron's line item.
	 */
	"publishing-planning-analysis",
	/**
	 * Publishing-suite Short Post / Tweet drafting (#1853).
	 *
	 * Separate from `publishing-planning-analysis` for the reason that one is
	 * separate from `publishing-suggestion`: the planning worksheet runs once per
	 * topic and this runs every time someone wants three more options to choose
	 * between, so the two have very different per-topic spend. Folding them
	 * together would make a regeneration habit invisible inside the cost of
	 * analysing topics at all.
	 */
	"publishing-short-post",
	/**
	 * Publishing-suite LinkedIn Post drafting (#1851).
	 *
	 * Its own key rather than folded into `publishing-short-post`, even though
	 * both draft three options over the same prompt shape. Two reasons, and the
	 * second is why it matters: a LinkedIn post has no hard character ceiling
	 * where a tweet has one, so its OUTPUT runs several times longer per option
	 * — and the two are the formats a person is most likely to run against the
	 * same topic. Shared, the cheaper one's run count would drag the average
	 * per-run cost down and hide which of the two the spend actually went on,
	 * which is the question this list exists to answer.
	 */
	"publishing-linkedin-post",
	/**
	 * Publishing-suite Blog Post drafting (#1853).
	 *
	 * Separate from `publishing-short-post` because it is the expensive one in
	 * the family: long-form output over the same long prompt, so a single run
	 * costs a multiple of three tweet options. Sharing a key would let blog
	 * spend hide inside a short-post line item that looks reasonable.
	 */
	"publishing-blog-post",
	/**
	 * Publishing-suite Case Study drafting (#1854).
	 *
	 * Its own key for the reason the whole family is split: a case study is the
	 * approval-sensitive format, so it is the one most likely to be regenerated
	 * after a question is answered. Sharing the blog post's key would let that
	 * re-run pattern hide inside a line item that already looks expensive, and
	 * "which format did the spend go on" is the question this list exists to
	 * answer.
	 */
	"publishing-case-study",
	/**
	 * Publishing-suite Stakeholder Email drafting (#1854).
	 *
	 * Its own key rather than folded into the case study's, even though both
	 * arrived in the same phase: an email is the CHEAP one in the family — a
	 * short output over the same long prompt — and it is the one people run
	 * repeatedly, once per audience. Sharing a key would average a high
	 * per-run cost against a high run count and make both numbers meaningless,
	 * and "which format did the spend go on" is the question this list exists
	 * to answer.
	 */
	"publishing-stakeholder-email",
	/**
	 * Publishing-suite Webinar / Demo Script drafting (#1988).
	 *
	 * Its own key rather than folded into either neighbour, for a reason
	 * neither of them shares: this is the longest single-shot generation in the
	 * family — an agenda, a multi-step demo flow and two talk tracks from one
	 * call, closer to the blog post's output size than to the short email's —
	 * while its per-topic run count behaves like the stakeholder email's, once
	 * per session rather than once per audience. Averaging it into the email's
	 * line item would understate the email's true cost; averaging it into the
	 * blog post's would blur a script's run cadence into a post's. "Which
	 * format did the spend go on" is the question this list exists to answer.
	 */
	"publishing-webinar-script",
	/**
	 * Publishing-suite Newsletter Blurb drafting (#1988).
	 *
	 * Its own key rather than folded into the stakeholder email's, which is the
	 * neighbour it most resembles on cost: both are SHORT outputs over the same
	 * long topic prompt, so their per-run spend is close enough that a shared
	 * key would look tidy. The run COUNT is what separates them, and it is the
	 * half of the ratio this list exists to expose. A stakeholder email is run
	 * once per audience for one piece of news; a blurb is run once per
	 * newsletter issue, on a cadence somebody else sets — so a project that
	 * sends weekly accumulates blurb runs on a schedule that has nothing to do
	 * with how much work shipped. Averaged together, a rising issue cadence and
	 * a rising number of stakeholder audiences are the same number, and neither
	 * can be acted on. "Which format did the spend go on" is the question this
	 * list exists to answer.
	 */
	"publishing-newsletter-blurb",
	/** Publishing Suite Video Walkthrough Script drafting (#1989). */
	"publishing-walkthrough-script",
	/**
	 * Publishing-suite working-draft refinement (#1851 follow-up).
	 *
	 * ONE key for all seven content types, deliberately breaking this family's
	 * one-key-per-content-type rule. Those keys are split because the question
	 * they answer is "which format is the spend going on", and the formats differ
	 * in output length by an order of magnitude. A refinement's cost does not track
	 * the format that way: it is bounded by the draft being revised and the size
	 * of the change asked for, so a refined tweet and a refined case study cost
	 * far more like each other than either costs like its own generation.
	 *
	 * The question this key exists to answer is a different one — how much of
	 * the suite's spend is people ITERATING rather than generating — and that
	 * one is only answerable if refinement is a single line item.
	 */
	"publishing-refine",
	/** Slack channel monitor note summarization. */
	"slack-channel-monitor",
	/** Teams channel and chat monitor analysis into feature/bug proposals. */
	"teams-channel-monitor",
	/** Security scanning grouping/review/scan model calls. */
	"security-scan",
	/** Scheduled recurring-error scan drafting bug reports from error groups. */
	"recurring-error-scan",
	/** Daily feature-flag retention check reviewing a flag due for cleanup. */
	"feature-flag-cleanup-review",
	/** Weave reader agents (Thread, Spindle, Weft, Warp). */
	"weave-reader",
	/** Living Documents scheduled auto-refresh. */
	"living-document-refresh",
	/** Summaries of ingested project context. */
	"context-summarization",
	/** Vision extraction and contextual enrichment of ingested files. */
	"context-enrichment",
	/** Automatic pull-request review triggered by a repository webhook. */
	"pr-review",
	/** @Fabric mentions in Slack and Teams, and channel-triggered replies. */
	"fabric-mention",
	/** Parlume's live replies inside a meeting. */
	"parlume-live-turn",
	/** Deployed agents and agents run through the external agent API. */
	"external-agent",
	/** Public API v1 and MCP calls made with an API key, not a member session. */
	"public-api",
	/** Repository code indexing (chunk + embed), run in the background. */
	"code-index",
	/**
	 * Documents a person generates in one batch, and the agents writing them.
	 * Bulk work a person starts: it runs on the organization's shared ChatGPT
	 * plans, never the person's own (Fizzy #2770).
	 */
	"batch-document-generation",
	/** Existing-project and Azure DevOps code setup a person starts, and its agents. */
	"project-setup",
	/** Atlas repository analysis a person starts. */
	"atlas-analysis",
	/**
	 * Time suggestions a member generates for their own timesheet: one short
	 * description per suggested block. Their own click over their own
	 * activity, so it is not bulk work for anyone else.
	 */
	"time-suggestions",
	/**
	 * Automatic duplicate detection over just-created work items (Fizzy #3538).
	 * Background work no one waits on: the start helper defaults to this key so
	 * the check can run on the organization's shared ChatGPT plans.
	 */
	"duplicate-detection",
] as const;

export type AiJobKey = (typeof AI_JOB_TYPES)[number];
