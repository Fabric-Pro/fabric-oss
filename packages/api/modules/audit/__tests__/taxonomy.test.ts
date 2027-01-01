/**
 * Tests for the `audit.taxonomy` procedure handler.
 *
 * Spec: docs/audit-log/README.md §13.2.
 */

import { describe, expect, it, vi } from "vitest";

// Use importOriginal so the procedures' transitive deps (e.g. @repo/ai
// re-exports) keep working. We don't need to override anything here —
// the taxonomy procedure returns the real AUDIT_ACTIONS / AUDIT_CATEGORIES
// constants verbatim.
vi.mock("@repo/database", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return actual;
});

vi.mock("@repo/auth/lib/client-ip", () => ({
	getTrustedClientIp: vi.fn().mockReturnValue(""),
}));

vi.mock("@repo/observability", () => ({
	auditWriteFailures: { inc: vi.fn() },
	auditWritesTotal: { inc: vi.fn() },
}));

vi.mock("@repo/payments", () => ({
	AiUsageLimitExceededError: class {},
}));

import { getAuditTaxonomyProcedure } from "../procedures/taxonomy";

const handler = (
	getAuditTaxonomyProcedure as unknown as {
		"~orpc": {
			handler: (args: {
				context: { user: { id: string; email: string } };
				input: Record<string, unknown>;
			}) => Promise<{
				actions: string[];
				categories: string[];
				errorActions: string[];
			}>;
		};
	}
)["~orpc"].handler;

describe("audit.taxonomy handler", () => {
	it("returns the 85 closed action keys, 16 categories, and the 8 error keys (D16, D17 + public-REST-API + Weave-session-lifecycle + story.auto_hidden/auto_unhidden + story.pm_ticket_unlinked + atlas analysis-lifecycle/branch/node-edit/pin/edge + backlog proposal-recovery + project.invitation.widget_dismissed + newsletter-widget-owner-actions + project.meeting_digest.inclusion_changed + userActivity.viewed + project.meeting_digest.action_item_toggled + newsletter-approval-gate + dailyBrief.releaseNote hide/unhide + decision-override + story.reprioritized + featureFlag.updated + qa-finding dismiss/merge additions + document-generation-failure + meeting delete/restore/sync-stop + org restore/purge + chatgpt-plan connect/disconnect/organization-use + chatgpt-plan pooling account/policy/terms/api-fallback + chatgpt-plan fallback model + chatgpt-plan share/take-back + chatgpt-plan paused-run API override + chatgpt-plan interactive api-fallback)", async () => {
		const result = await handler({
			context: { user: { id: "user-1", email: "alice@example.com" } },
			input: {},
		});

		// 41 prior (35 + 6 incident.*) + 5 (3 account.api_key.*, 1
		// org.api_key.rotated, 1 audit.api_request) + 2 Weave session
		// lifecycle (terminated_on_exit + terminated_stale) + 2
		// story.auto_hidden + story.auto_unhidden + 1 story.pm_ticket_unlinked
		// + 8 atlas (analysis.requested/cancelled/completed/failed +
		// node.regenerated + node.edited + branch.changed + branches.pinned) + 1
		// story.pm_flag_missing_auto_dismissed + 4 atlas edge
		// (edge.edited/created/deleted/restored) + 2 backlog
		// (proposal.cancelled + proposal.timed_out) + 1
		// project.invitation.widget_dismissed (welcome-widget dismissal, #1457) = 67.
		// + 3 newsletter.widget.* (enabled/disabled/token_rotated) + 1
		// userActivity.viewed (User Activity dashboard meta-event, #1709) = 72.
		// + 3 mcp.config.* (created/updated/deleted — MCP credential-config
		// lifecycle, SOC 2 CC7.2 / M15) = 75.
		// + 1 project.meeting_digest.action_item_toggled (Meeting Digest v2
		// action-item completion toggle, #1814) = 76.
		// + 3 newsletter approval-gate (newsletter.approval.required_changed +
		// newsletter.send.approved + newsletter.send.rejected — Fizzy #1869) = 79.
		// + 2 dailyBrief.releaseNote.hidden/unhidden (per-project release-notes
		// curation, Fizzy #1869 follow-up) = 81.
		// + 1 decision.override_accepted (AI decision pre-check override — one
		// immutable row per conflicting decision on accept) = 82.
		// + 1 project.member.function_tags_changed (project-scoped role/function
		// tag management — Role/Function Tags Stage 1, Task 7) = 83.
		// + 1 story.reprioritized (one row per roadmap AI re-prioritization RUN,
		// including no-op runs — resource is the project) = 84.
		// + 1 featureFlag.updated (instance-admin global feature-flag toggle,
		// DB-backed override replacing env-var-only flags) = 85.
		// + 1 featureFlag.reset (clear-override returns a flag to its default) = 86.
		// + 1 project.ci_run.triggered (Fabric starts a run in the customer's own
		// CI using a stored credential — one row per attempt, including the ones
		// refused before any provider was called) = 87.
		// + 1 project.environment_credential.updated (a sign-in credential for a
		// deployment target stored/changed/cleared — logs in to the customer's
		// own running system, so the row records whether it was production) = 88.
		// + 1 project.agentic_run.dispatched (Fabric drives a browser against a
		// project environment — one row per attempt, including refusals on the
		// cost cap or an unconfirmed production target) = 89.
		// + 2 project.databricks_knowledge.connected/disconnected (project-level
		// Databricks Vector Search knowledge binding lifecycle — connecting
		// points every agent/retrieval flow in the project at an external
		// customer corpus via a stored org credential) = 91.
		// + 3 project.environment.created/updated/deleted (deployment-target URL
		// lifecycle, including production targets that later receive stored
		// credentials) = 94.
		// The running tally above stops at 94 while the assertion below is higher:
		// seven QA-surface actions (qa_settings, qa_finding dismiss/merge, and the
		// four qa_webhook rows) landed without extending the chain. Left as-is
		// rather than back-filled from guesswork — the assertion is the guard, and
		// the comment is a reading aid that has drifted.
		// + 1 project.pull_request.read (Fabric fetches a pull request's diff from
		// the customer's connected repository with their own credential — one row
		// per read, naming who asked and which commit range) = 102.
		// + 2 project.pull_request.reviewed / .finding_judged (a review lens RAN
		// over a read PR — a judgement that spends credits, recorded with how many
		// findings survived grounding — and a person accepting or dismissing one,
		// which is the number a false-positive rate is measured from) = 104.
		// + 2 statusUpdate.published / .revised (publishing customer-facing
		// status text, and every revision of it, is a public-communication act
		// — "who told customers what, when" is what an incident review asks) =
		// 106.
		// + 1 project.pull_request.comment_posted (Fabric WRITES into the
		// customer's repository — the only action in the taxonomy that leaves the
		// deployment and lands where their whole team reads it. It was already
		// being emitted and was missing from the closed set, so every row logged
		// `audit.unknown_action`) = 107.
		// + 1 project.member.function_tags_confirmed (a member confirming their
		// OWN role on a project — the counterpart to the admin-side
		// function_tags_changed, and the only one of the pair the member can
		// emit, Fizzy #2264) = 108.
		// + 1 mcp.session.organization_denied (a protocol request named an
		// organization its caller is not a member of and was refused. The
		// refusal is the only trace the attempt leaves — the request never
		// reaches a tenant-scoped query, so nothing downstream would log it,
		// Fizzy #1875) = 109.
		// + 1 project.document_generation.failed (the generation agent could not
		// be reached, so a fallback ran — the row is written whether or not that
		// fallback then succeeded, because a generation that quietly ran on the
		// degraded path is exactly what nobody could see. It carries the PRIMARY
		// failure, because the document's own error field renders verbatim to
		// every project member and a transport error naming an internal host is
		// not something to put in a project's UI. Without the row that first
		// failure existed only as a warning log line, Fizzy #2210) = 110.
		// + 2 (featureFlag.orgUpdated + featureFlag.orgReset — the
		// per-organization override that outranks the global row: enrolling or
		// explicitly excluding one organization, and clearing its row so it
		// inherits again. Distinct keys rather than reusing the global pair
		// because these carry a top-level organizationId and appear in that
		// organization's own log) = 112.
		// + 1 prompt.deletion_impact_viewed (the platform-wide prompt-deletion
		// impact read — an un-scoped, cross-tenant traversal behind the
		// deletion's own authority. It is a GET, so automatic activity capture
		// drops it and the row is the only trace the read leaves, Fizzy #2328)
		// = 113.
		// + 1 prompt.system_deleted (a SYSTEM prompt was deleted from the
		// catalogue — the one action in that module that REMOVES rows belonging
		// to other tenants, and it takes every SYSTEM row carrying the key
		// rather than the one the operator selected. The row carries what was
		// actually removed, derived from the deletion rather than from the
		// snapshot the confirmation showed, Fizzy #2328) = 114.
		// + 3 project.meeting.deleted / project.meeting.restored /
		// project.meeting.sync_stopped (the meeting lifecycle. Unlinking now
		// archives before it deletes and a deletion can be undone inside its
		// recovery window, so both sides need a row — an audit log that records
		// the destruction but not the recovery reads as a loss that never ended.
		// sync_stopped is its own key rather than a variant of deleted because a
		// meeting that quietly stopped feeding the project looks identical to
		// one that was never linked, and that silence is the failure this card
		// exists to make visible, Fizzy #2355) = 117.
		// + 2 project.context_source.scan_stopped /
		// project.context_source.reconnected (the same two intentions for the
		// Teams and Slack monitors. `reconnected` is the one nothing could see
		// before: each monitor runs as one workflow carrying one user's
		// delegated token, so the account a project collects under lived only in
		// a Temporal workflow argument and could change with no trace,
		// Fizzy #2355) = 119.
		// + 2 org.restored / org.purged (organization deletion became a
		// recoverable corridor, so `org.deleted` now records a deactivation
		// rather than an ending. The restore row is what makes that first row's
		// outcome legible — without it an organization that came back is
		// indistinguishable from one that was never deleted — and the purge row
		// is the system-actor event marking the point after which nothing can
		// be brought back, Fizzy #2462) = 121, + 5 coding-instruction actions
		// (project.instructions.upload_started / published / rejected / deleted
		// / settings_updated) = 126.
		// + 3 org.contact.created / updated / redacted (the non-member contact
		// register — people with no Fabric account whom the organization tracks
		// deliverables against, #2340. The register holds client staff's names
		// and contact details across every project, and its delete is a
		// redaction, so the ledger needs both "who touched an outsider's record"
		// and "how many tracked obligations that erasure moved to Unassigned".
		// None of the three rows carries the contact's own identifying values —
		// the log is append-only, so a name written into it would outlive the
		// erasure the third row exists to record) = 129.
		// + 6 org.todo.* (the consolidated To Do list's writes, #2340:
		// created / completion_changed / snoozed / unsnoozed / assigned /
		// bulk_resolved. The page is where one person's commitments become
		// another's — completing, snoozing or reassigning someone else's item is
		// authorized by ownership or project reach, and these rows are what
		// answer "who moved this off my plate". Completion is ONE key carrying
		// `completed` in its metadata, mirroring
		// `project.meeting_digest.action_item_toggled`, while unsnoozing gets its
		// own key because it is the opposite of hiding an item and must not match
		// a filter for who hid one. None of the six carries an assignee's name or
		// email, nor the to-do's own text: an assignee may be a non-member
		// contact whom `org.contact.redacted` erases on request, and a
		// meeting-sourced item's text routinely names the person who owes the
		// work) = 135.
		// + 1 story.pm_status_synced (one row per status move the hourly PM
		// status sync applies; the actor is the system, so under a generic key
		// the move would read as an AI edit in the story history, Fizzy #2304)
		// = 136.
		// + 1 project.context_source.metadata_updated (a source's type label or
		// AI instructions changed — the text injected into every prompt that
		// retrieves it. Written from the Context tab and from the
		// `fabric_update_project_context` MCP tool with both values before and
		// after, so an edit made with an API key is as attributable as one made
		// in the app) = 137.
		// + 1 project.context_source.content_upserted (a synced knowledge file
		// created or replaced by its path from the API or the
		// `fabric_upsert_project_context` MCP tool, with the path and the new
		// and replaced hashes but never the content, Fizzy #2616) = 138.
		// + 1 project.context_source.synced_file_deleted (a synced knowledge
		// file deleted by its path, only in the version the caller named — the
		// `--prune` of `fabric context push` — with the path and the deleted
		// hash, Fizzy #2636) = 139.
		// + 4 project.context.repository_sync_{configured, started,
		// completed, disabled} (a project's Living Memory pointed at selected
		// paths of a repository branch, a run requested, a run's outcome with
		// the commit it applied and its counts, and the configuration removed
		// by a member or by disconnecting the integration; repository, branch,
		// commit and counts, never a credential, file path or file content,
		// Fizzy #2657) = 143.
		// + 3 project.instructions.{published_unscanned,
		// deferred_scan_issues_found, deferred_scan_incomplete} (a version
		// published before its secret scan at the member's acknowledged
		// request, and that scan's verdict when it is not clean; counts and
		// rule ids only, Fizzy #2737) = 152 + 3 = 155,
		// + 1 project.instructions.pull_request_branch_updated (a member
		// proposal branch, Fizzy #2738) = 156,
		// + 9 Glossy Version Export (Fizzy #2589, KTD24): the build
		// lifecycle (build_started / built / build_failed), Align-first
		// detection (opportunities_detected), the two review actions
		// (visual_regenerated / visual_reviewed), the recipient-brand pair
		// (project.recipient_brand.fetched / .updated) and the one
		// organization-scoped action, org.brand_kit.updated. The build
		// lifecycle actions fire only when the build's guarded write actually
		// applied, never for a superseded attempt = 165,
		// + 2 Parlume meeting session actions = 167.
		// + 12 AI provider configuration actions (6 org + 6 account) and
		// 1 confirmed Parlume action = 180,
		// + 1 org.company_context.metadata_updated (a company context source's
		// type label or AI instructions changed — text that steers every
		// Proposal and Business Case the organization generates, recorded with
		// both values before and after, Fizzy #2719) = 181,
		// + 2 account.oauth.consent_* (a coding agent approved / revoked) = 183,
		// + 2 project.instructions.{committed, commit_fell_back_to_pull_request}
		// (a direct commit pushed to a repository-backed project's synced
		// branch, and the pull request it became when the branch refused it;
		// commit id, ref, file count and a code only, Fizzy #2878) = 185,
		// + 3 project.instructions.repository_migration_{started, canceled,
		// completed} (uploaded coding instructions moved into a repository,
		// Fizzy #2878) = 188,
		// + 1 legacy pull-request merge acknowledged in direct mode = 189,
		// + 3 account.chatgpt_plan.{connected, disconnected,
		// organization_use_changed} (a member's own ChatGPT plan and where it
		// serves their work; no token in the metadata, Fizzy #2939) = 192,
		// + 6 org.chatgpt_plan.{account_connected, account_updated,
		// account_disconnected, policy_changed, terms_acknowledged,
		// api_fallback_used} (an organization's shared ChatGPT plan accounts,
		// its pooling policy and the background calls that fell back to its
		// provider; no token in the metadata, Fizzy #2770) = 198.
		// + 2 org.chatgpt_plan.{account_shared_from_personal,
		// account_returned_to_personal} (one ChatGPT account moving between a
		// member's own plan and the shared accounts, Fizzy #2770 I1) = 201.
		// + 1 org.chatgpt_plan.interactive_api_fallback_used (a member's own
		// work moved to the organization's provider under the interactive
		// "Use API billing" policy, Fizzy #3048) = 203.
		// + 1 account.integration.config_updated (a personal search or scraper
		// provider key saved, Fizzy #3074) = 204.
		// + 1 account.integration.disconnected (that key removed) = 205.
		// + 3 project.context.write_target_{created, updated, deleted} (the
		// folders of a project's Living Memory sync that agents' files are
		// written into, and whether each opens a pull request or pushes
		// directly; folder and mode, never file content, ADR-022) = 208.
		// + 3 project.document_analysis.{responded, cleared, rerun_started} (a
		// member answered or cleared an answer to a Proposal analysis finding,
		// or started a re-run of the analysis; keys, kinds and run ids only,
		// never answer text, Fizzy #2946) = 211.
		// + 2 project.context.memory_write_{submitted, settled} (a member's
		// request to write into a write folder admitted, and how it ended;
		// folder, mode, status and commit or branch, never file content or the
		// message, ADR-022) = 213.
		// + 1 project.proposal_artifact.export_started (a member or a project
		// guest started a PDF or Word export of a client-document Proposal;
		// format, export id and the guest flag, never content, Fizzy #2946)
		// = 214.
		// + 1 backlog.recurring_errors.scan_failed (the scheduled recurring-error
		// scan could not read a project's log source or could not file a
		// proposal; stage and a short reason, never log content) = 215.
		// + 1 org.brand_kit.site_fetched (the organization's own website
		// fetched for the colours it declares; host and outcome code only,
		// never page content, Fizzy #2946) = 216.
		// + 1 project.parlume.auto_join_changed (a linked series' Parlume
		// auto-join switched on or off, with its mode and suggestions) = 217.
		// + 2 org.agent_definition.{imported, exported} (a portable
		// fabric.ai/v1 agent definition was imported into or exported from
		// the organization; format, mode and instance id only, never prompt
		// text) = 219.
		// + 2 org.{chat_approval.decided, chat_run.cancel_requested} (a
		// member approved or rejected a chat/Weave checkpoint, or requested
		// cancellation of a chat run; run id and checkpoint id only, never
		// prompt or feedback text) = 221, plus account role changes = 222.
		// + 1 org.member.left for voluntary departures = 223.
		// + 1 project.document_analysis.resolved (a saved revision applied a
		// finding's recommendation and recorded it as Resolved; stable key,
		// run id and version only, never text), plus native session continuation = 225.
		// Manual closure of unknown remote work records a separate recovery action = 226.
		// + 1 org.member.bulk_invited for a pasted list of invitations = 227.
		// + 1 newsletter.organization_distribution.changed = 228.
		// + 1 project.instructions.consolidation_started (a code repository's
		// AI files moved into a new instructions repository; repositories and
		// a file count, never a path or content) = 229.
		// + 2 project.import.{started, applied} (a repository import was started
		// or its reviewed selection applied; provider and counts only, never
		// file content) = 231.
		// + 8 {account, org}.credential.* (a saved outbound credential was
		// created, updated, deleted, shared or unshared; name and kind only,
		// never the secret) = 239.
		// + 1 org.agent_execution.admitted = 240.
		// + 9 saved context-quality lifecycle and background-run control actions = 249.
		// + 3 project.instructions_access.{granted, revoked, failed} (a
		// member's read access to the instructions repository granted,
		// revoked or failed; GitHub login and repository only, never a
		// token) = 252.
		// + 1 project.context_source.synced_files_reset (every synced
		// knowledge file of a project deleted at once; the count and the
		// scope, never a path or content) = 253.
		// + 1 project.instructions.consolidation_cleanup_merged (the AI files
		// cleanup pull request merged from Fabric; repository, number and a
		// file count, never a path or a token)
		// + 1 project.instructions.proposal_approved (a reviewer's approval
		// of an upload-mode proposal that still needs more approvals under
		// the project's review policy; version and counts only) = 255.
		// + 1 project.instructions.proposal_rebased (a stale upload-mode
		// proposal replaced by its rebase onto the published version; ids,
		// versions and counts only) = 256.
		// + 1 project.problem_log.status_changed (Problem Log transition
		// history, Fizzy #2277) = 257.
		// + 1 project.problem_log.reviewed (a drafted entry confirmed or
		// dismissed; decision and edited field names only) = 258.
		// + 1 project.proposal_artifact.section_revised (a member saved a
		// Proposal section revised on their own instruction; base and saved
		// versions only, never the instruction or the section, Fizzy #2946)
		// = 259.
		// + 1 project.instructions.removed (every coding-instructions version
		// of a project removed at once; the count and the version that was
		// published, never a path or content) = 260.
		// + 1 newsletter.screenshots.changed (review images for release
		// notes turned on or off) = 261.
		// + 1 time.report_exported (a time report exported as CSV hands out
		// every member's logged time) = 262.
		// + 1 newsletter.screenshots.environment_changed (the environment
		// release-notes screenshots are captured from, confirmed as sample
		// data) = 263.
		// + 2 newsletter.screenshots.{capture_started, unpublished} (a
		// reviewer started a screenshot capture; a sent newsletter's public
		// images were taken down; ids and counts only) = 265.
		// + 3 project.instructions.{set_created, set_updated, set_deleted}
		// (a Coding Instructions set created, changed or deleted; slugs and
		// repository counts only) = 268.
		// + 1 project.meeting_digest.confidentiality_changed (a linked series
		// marked confidential or not; the new state only) = 269.
		// + 5 project.parlume.{action_dismissed, speech_stopped,
		// listening_paused, listening_resumed, session_deleted} (a member
		// dismissed a proposed change, stopped or paused Parlume, let it
		// listen again, or deleted a finished meeting's raw content; ids
		// only) = 274.
		// + 1 project.parlume.action_executed (Parlume, as an agent acting
		// for the confirming member, ran a confirmed change; its status and
		// the work item it created, never the arguments) = 275.
		// + 1 project.parlume.request_answered (Parlume, as an agent acting
		// for the inviter, answered a meeting request; its outcome and the
		// tools it used, never the question or the answer) = 276.
		// + 2 project.parlume.{confidential_marked, confidential_cleared} (a
		// meeting marked confidential, or the mark removed, from the Parlume
		// page; ids and scope only) = 278.
		// + 1 project.parlume.reading_continued (a member had Parlume read
		// the next part of a long post from the Parlume page; ids only) = 279.
		// + 2 project.parlume.{notes_regenerated, action_item_proposed} (a
		// finished meeting's notes written again; one of its action items
		// proposed into the Proposal Inbox; ids only) = 281.
		// + 2 project.parlume.{suggestion_spoken, suggestion_dismissed} (a
		// member had Parlume say a suggestion in the meeting, or dismissed
		// one, from the Parlume page; ids only, never the suggestion) = 283.
		// + 5 project.document_folder.{connected, reconnected, updated,
		// removals_confirmed, disconnected} (a OneDrive or SharePoint folder
		// connected as a project document folder, its reader changed, its
		// description edited, held removals confirmed, or the folder
		// disconnected; ids and counts only, never the description) = 288.
		// + 1 mcp.tool.argument_type_denied (a platform tool rejected a supplied JSON type) = 289.
		// + 1 featureFlag.cleanupExemptionUpdated = 290.
		// + 1 featureFlag.retentionPolicyUpdated = 291.
		// + 2 project.instructions.consolidation_{retried, synced} (a failed
		// move or copy started again, and a copy's one-way sync from its code
		// repository; repositories and counts only) = 293.
		// + 1 featureFlag.newFlagsReviewed (an instance admin acknowledged
		// flags an upgrade added in the off state; keys only) = 294.
		// + 1 project.transcript_folder.recordings_changed (a transcript
		// folder's MP4 recording transcription turned on or off; ids and the
		// new state only) = 295.
		// + 1 weave.session.plan_decided = 296.
		// + 1 project.overview.refresh_mode_changed (a project admin changed
		// how the project's Overview is refreshed; Fizzy #2188) = 297.
		// + 1 project.overview.refresh_started (a person started a refresh of
		// the project's Overview; run id, mode and override marker only;
		// Fizzy #2188) = 298.
		// + 1 project.overview.recommendations_decided (a person decided
		// Overview recommendations; per id the decision, its outcome and the
		// edit and confirmation markers, never the values; Fizzy #2188) = 299.
		// + 1 project.parlume.attendee_allowed (a project editor in the
		// meeting allowed one participant for that meeting only; ids and the
		// participant's printable name only) = 300.
		// Four peer-consent transitions and three saved query actions.
		// + 3 account.oauth.{client_registered, client_registration_refused,
		// authorization_refused} (an OAuth client registered itself, or its
		// registration or authorization request was refused; never a secret,
		// state or code challenge) = 310.
		expect(result.actions).toHaveLength(310);
		expect(result.actions).toEqual(
			expect.arrayContaining([
				"account.oauth.client_registered",
				"account.oauth.client_registration_refused",
				"account.oauth.authorization_refused",
			]),
		);
		expect(result.actions).toEqual(
			expect.arrayContaining([
				"time.access_requested",
				"time.access_approved",
				"time.access_denied",
				"time.access_revoked",
			]),
		);
		expect(result.actions).toContain("project.parlume.attendee_allowed");
		expect(result.actions).toContain(
			"project.overview.refresh_mode_changed",
		);
		expect(result.actions).toContain("project.overview.refresh_started");
		expect(result.actions).toContain(
			"project.overview.recommendations_decided",
		);
		expect(result.actions).toContain(
			"project.transcript_folder.recordings_changed",
		);
		expect(result.actions).toContain(
			"project.instructions.consolidation_retried",
		);
		expect(result.actions).toContain(
			"project.instructions.consolidation_synced",
		);
		expect(result.actions).toContain("mcp.tool.argument_type_denied");
		expect(result.actions).toContain(
			"project.meeting_digest.confidentiality_changed",
		);
		expect(result.actions).toContain("project.instructions.set_created");
		expect(result.actions).toContain("newsletter.screenshots.changed");
		expect(result.actions).toContain(
			"newsletter.screenshots.environment_changed",
		);
		expect(result.actions).toContain(
			"newsletter.screenshots.capture_started",
		);
		expect(result.actions).toContain("newsletter.screenshots.unpublished");
		expect(result.actions).toContain("time.report_exported");
		expect(result.actions).toEqual(
			expect.arrayContaining([
				"time.query_saved",
				"time.query_deleted",
				"time.query_favorite_changed",
			]),
		);
		expect(result.actions).toContain("project.instructions.removed");
		expect(result.actions).toContain(
			"project.instructions.consolidation_cleanup_merged",
		);
		expect(result.actions).toContain(
			"project.instructions.proposal_rebased",
		);
		expect(result.actions).toContain(
			"project.context_source.synced_files_reset",
		);
		expect(result.actions).toContain(
			"project.instructions.proposal_approved",
		);
		expect(result.actions).toContain("project.instructions_access.granted");
		expect(result.actions).toContain("project.instructions_access.revoked");
		expect(result.actions).toContain("project.instructions_access.failed");
		expect(result.actions).toContain("org.member.bulk_invited");
		expect(result.actions).toContain(
			"org.agent_execution.cancel_requested",
		);
		expect(result.actions).toContain("org.agent_schedule.updated");
		expect(result.actions).toContain("org.agent_execution.admitted");
		expect(result.actions).toContain("org.member.left");
		expect(result.actions).toContain("org.chat_approval.decided");
		expect(result.actions).toContain("org.chat_run.cancel_requested");
		expect(result.actions).toContain("org.agent_definition.imported");
		expect(result.actions).toContain("org.agent_definition.exported");
		expect(result.actions).toContain(
			"backlog.recurring_errors.scan_failed",
		);
		expect(result.actions).toContain("project.problem_log.status_changed");
		expect(result.actions).toContain("project.problem_log.reviewed");
		expect(result.actions).toContain(
			"project.proposal_artifact.export_started",
		);
		expect(result.actions).toContain(
			"project.proposal_artifact.section_revised",
		);
		expect(result.actions).toContain("project.document_analysis.responded");
		expect(result.actions).toContain("project.document_analysis.cleared");
		expect(result.actions).toContain("project.document_analysis.resolved");
		expect(result.actions).toContain(
			"project.document_analysis.rerun_started",
		);
		expect(result.actions).toContain(
			"project.context.memory_write_submitted",
		);
		expect(result.actions).toContain(
			"project.context.memory_write_settled",
		);
		expect(result.actions).toContain(
			"project.context.write_target_created",
		);
		expect(result.actions).toContain(
			"project.context.write_target_updated",
		);
		expect(result.actions).toContain(
			"project.context.write_target_deleted",
		);
		expect(result.actions).toContain(
			"account.chatgpt_plan.organization_use_changed",
		);
		expect(result.actions).toContain("org.chatgpt_plan.terms_acknowledged");
		expect(result.actions).toContain("org.chatgpt_plan.api_fallback_used");
		expect(result.actions).toContain(
			"org.chatgpt_plan.interactive_api_fallback_used",
		);
		expect(result.actions).toContain(
			"project.instructions.pull_request_merge_observed",
		);
		expect(result.actions).toContain(
			"project.instructions.repository_migration_started",
		);
		expect(result.actions).toContain(
			"project.instructions.repository_migration_canceled",
		);
		expect(result.actions).toContain(
			"project.instructions.repository_migration_completed",
		);
		expect(result.actions).toContain(
			"project.instructions.consolidation_started",
		);
		expect(result.actions).toContain("project.instructions.committed");
		expect(result.actions).toContain(
			"project.instructions.commit_fell_back_to_pull_request",
		);
		expect(result.actions).toContain("org.ai_provider.configured");
		expect(result.actions).toContain("account.ai_provider.deleted");
		expect(result.actions).toContain(
			"org.company_context.metadata_updated",
		);
		expect(result.actions).toContain("project.parlume.session_started");
		expect(result.actions).toContain("project.parlume.session_stopped");
		expect(result.actions).toContain("project.parlume.action_confirmed");
		expect(result.actions).toContain("project.parlume.action_executed");
		expect(result.actions).toContain("project.parlume.request_answered");
		expect(result.actions).toContain("project.parlume.speech_stopped");
		expect(result.actions).toContain("project.parlume.listening_paused");
		expect(result.actions).toContain("project.parlume.listening_resumed");
		expect(result.actions).toContain("project.parlume.reading_continued");
		expect(result.actions).toContain("project.parlume.session_deleted");
		expect(result.actions).toContain("project.parlume.auto_join_changed");
		expect(result.actions).toContain("project.parlume.notes_regenerated");
		expect(result.actions).toContain(
			"project.parlume.action_item_proposed",
		);
		expect(result.actions).toContain(
			"project.context.repository_sync_configured",
		);
		expect(result.actions).toContain(
			"project.context.repository_sync_started",
		);
		expect(result.actions).toContain(
			"project.context.repository_sync_completed",
		);
		expect(result.actions).toContain(
			"project.context.repository_sync_disabled",
		);
		// + 4 project.instructions.repository_sync_{configured, started,
		// completed, disabled} (a project's coding instructions pointed at a
		// repository branch, a run requested, a run's outcome, and the source
		// released by a member or by disconnecting the integration; repository
		// and branch names and a commit SHA, never a credential or file
		// content, Fizzy #2538) = 147.
		expect(result.actions).toContain(
			"project.instructions.repository_sync_configured",
		);
		expect(result.actions).toContain(
			"project.instructions.repository_sync_completed",
		);
		// + 5 project.instructions.pull_request_{opened, reconciled,
		// close_requested, retry_requested, merge_sync_requested} (a
		// suggestion's pull request opened or adopted, reconciled to merged,
		// closed or canceled, closure requested by its author, re-issued by a
		// human retry, and the merge sync it triggered acknowledged; operation
		// id, provider, external id and codes, never a URL, Fizzy #2563) = 152.
		// + 1 project.instructions.pull_request_branch_updated (a member
		// proposal branch changed state, head or pull request; branch id,
		// operation id and codes, never a URL, Fizzy #2738) = 153.
		expect(result.actions).toContain(
			"project.instructions.pull_request_opened",
		);
		expect(result.actions).toContain(
			"project.instructions.pull_request_reconciled",
		);
		expect(result.actions).toContain(
			"project.instructions.pull_request_close_requested",
		);
		expect(result.actions).toContain(
			"project.instructions.pull_request_retry_requested",
		);
		expect(result.actions).toContain(
			"project.instructions.pull_request_merge_sync_requested",
		);
		expect(result.actions).toContain(
			"project.instructions.pull_request_branch_updated",
		);
		// The To Do list's writes. Completion is one toggle key; unsnoozing is
		// its own, because "returned this to everyone's open view" is not a
		// weaker form of "hid it".
		expect(result.actions).toContain("org.todo.created");
		expect(result.actions).toContain("org.todo.completion_changed");
		expect(result.actions).toContain("org.todo.snoozed");
		expect(result.actions).toContain("org.todo.unsnoozed");
		expect(result.actions).toContain("org.todo.assigned");
		expect(result.actions).toContain("org.todo.bulk_resolved");
		expect(result.actions).toContain("auth.login.success");
		expect(result.actions).toContain("project.document_generation.failed");
		expect(result.actions).toContain("audit.retention.purged");
		expect(result.actions).toContain("project.pull_request.comment_posted");
		expect(result.actions).toContain("statusUpdate.published");
		expect(result.actions).toContain("statusUpdate.revised");
		expect(result.actions).toContain("prompt.deletion_impact_viewed");
		expect(result.actions).toContain("prompt.system_deleted");
		// Meeting lifecycle: archive-on-unlink, restore, and stop-syncing.
		expect(result.actions).toContain("project.meeting.deleted");
		expect(result.actions).toContain("project.meeting.restored");
		expect(result.actions).toContain("project.meeting.sync_stopped");
		// Channel/chat context-source lifecycle: pause-or-resume, and the
		// rebind of whose account a monitor collects under.
		expect(result.actions).toContain("project.context_source.scan_stopped");
		expect(result.actions).toContain("project.context_source.reconnected");
		// Metadata edits (type label + AI instructions) from either surface.
		expect(result.actions).toContain(
			"project.context_source.metadata_updated",
		);
		// Synced knowledge files, created or replaced by path, from either surface.
		expect(result.actions).toContain(
			"project.context_source.content_upserted",
		);
		// ...and deleted by path, compare-and-set, from the API or the CLI.
		expect(result.actions).toContain(
			"project.context_source.synced_file_deleted",
		);
		// Organization deletion corridor: taking a deactivated organization
		// back, and the scheduled purge that ends the window.
		expect(result.actions).toContain("org.restored");
		expect(result.actions).toContain("org.purged");
		// PM terminal-status auto-close + reopen-unhide (#1360).
		expect(result.actions).toContain("story.auto_hidden");
		expect(result.actions).toContain("story.auto_unhidden");
		// FLAG_MISSING accept severs the dead PM link (#1360).
		expect(result.actions).toContain("story.pm_ticket_unlinked");
		// FLAG_MISSING auto-dismiss on ticket reappearance (#1360).
		expect(result.actions).toContain(
			"story.pm_flag_missing_auto_dismissed",
		);
		// Roadmap Priority AI re-prioritization run (one row per run, incl.
		// no-ops).
		expect(result.actions).toContain("story.reprioritized");
		// A status move the hourly PM status sync applied (Fizzy #2304).
		expect(result.actions).toContain("story.pm_status_synced");
		// D17 incident actions are in the closed taxonomy.
		expect(result.actions).toContain("incident.fired");
		expect(result.actions).toContain("incident.re_fired");
		expect(result.actions).toContain("incident.acknowledged");
		expect(result.actions).toContain("incident.commented");
		expect(result.actions).toContain("incident.auto_resolved");
		expect(result.actions).toContain("incident.manual_resolved");
		// Public-REST-API additions.
		expect(result.actions).toContain("account.api_key.created");
		expect(result.actions).toContain("account.api_key.revoked");
		expect(result.actions).toContain("account.api_key.rotated");
		expect(result.actions).toContain("org.api_key.rotated");
		expect(result.actions).toContain("audit.api_request");
		// Weave / CodingRun session lifecycle additions — emitted from
		// the workflow's finally block and the watchdog cron.
		expect(result.actions).toContain("weave.session.terminated_on_exit");
		expect(result.actions).toContain("weave.session.terminated_stale");
		expect(result.actions).toContain(
			"weave.session.continuation_requested",
		);
		expect(result.actions).toContain("weave.session.recovery_closed");
		expect(result.actions).toContain("weave.session.plan_decided");
		// Atlas analysis lifecycle + per-node regenerate
		// + monitored-branch configuration.
		expect(result.actions).toContain("atlas.analysis.requested");
		expect(result.actions).toContain("atlas.analysis.cancelled");
		expect(result.actions).toContain("atlas.analysis.completed");
		expect(result.actions).toContain("atlas.analysis.failed");
		expect(result.actions).toContain("atlas.node.regenerated");
		expect(result.actions).toContain("atlas.node.edited");
		expect(result.actions).toContain("atlas.branch.changed");
		expect(result.actions).toContain("atlas.branches.pinned");
		// Atlas edge (connection) edits: description override + manual create +
		// soft-delete + restore (solo and System-map cross-repo).
		expect(result.actions).toContain("atlas.edge.edited");
		expect(result.actions).toContain("atlas.edge.created");
		expect(result.actions).toContain("atlas.edge.deleted");
		expect(result.actions).toContain("atlas.edge.restored");
		// Backlog AI-Update apply-proposal recovery — emitted from the manual
		// cancel procedure and the stuck-apply watchdog cron.
		expect(result.actions).toContain("backlog.proposal.cancelled");
		expect(result.actions).toContain("backlog.proposal.timed_out");
		// Project invitation welcome-widget dismissal (#1457).
		expect(result.actions).toContain("project.invitation.widget_dismissed");
		// Per-project embeddable release-notes widget owner actions.
		expect(result.actions).toContain("newsletter.widget.enabled");
		expect(result.actions).toContain("newsletter.widget.disabled");
		expect(result.actions).toContain("newsletter.widget.token_rotated");
		// Newsletter approval gate — requirement toggle + reviewer
		// approve/reject decisions.
		expect(result.actions).toContain(
			"newsletter.approval.required_changed",
		);
		expect(result.actions).toContain("newsletter.send.approved");
		expect(result.actions).toContain("newsletter.send.rejected");
		// User Activity dashboard meta-event (#1709) — mirrors `audit.viewed`.
		expect(result.actions).toContain("userActivity.viewed");
		// Meeting Digest v2 action-item completion toggle (#1814).
		expect(result.actions).toContain(
			"project.meeting_digest.action_item_toggled",
		);
		// Daily Brief release-notes curation — per-project hide/unhide of a PR
		// from the Release Notes panel.
		expect(result.actions).toContain("dailyBrief.releaseNote.hidden");
		expect(result.actions).toContain("dailyBrief.releaseNote.unhidden");
		// AI decision pre-check override — logged when a user accepts AI output
		// that contradicts a logged architecture decision.
		expect(result.actions).toContain("decision.override_accepted");
		// Project-scoped role/function tag management (Role/Function Tags
		// Stage 1, Task 7).
		expect(result.actions).toContain(
			"project.member.function_tags_changed",
		);
		// A member confirming their own project role (Fizzy #2264).
		expect(result.actions).toContain(
			"project.member.function_tags_confirmed",
		);
		// Instance-admin global feature-flag toggle (DB-backed override).
		expect(result.actions).toContain("featureFlag.updated");
		expect(result.actions).toContain("featureFlag.reset");
		expect(result.actions).toContain("featureFlag.cleanupExemptionUpdated");
		expect(result.actions).toContain("featureFlag.retentionPolicyUpdated");
		expect(result.actions).toContain("featureFlag.newFlagsReviewed");
		expect(result.actions).toContain("featureFlag.orgUpdated");
		expect(result.actions).toContain("featureFlag.orgReset");

		// Starting a run in the customer's own CI with a stored credential.
		expect(result.actions).toContain("project.ci_run.triggered");
		expect(result.actions).toContain("project.environment.created");
		expect(result.actions).toContain("project.environment.updated");
		expect(result.actions).toContain("project.environment.deleted");
		expect(result.actions).toContain("project.qa_settings.updated");
		expect(result.actions).toContain("project.qa_webhook.created");
		expect(result.actions).toContain("project.qa_webhook.rotated");
		expect(result.actions).toContain("project.qa_webhook.expiry_updated");
		expect(result.actions).toContain("project.qa_webhook.revoked");

		// Glossy Version Export (Fizzy #2589, KTD24): build lifecycle, the two
		// reviewable moments inside a build, the recipient-brand pair, and the
		// one organization-scoped action.
		expect(result.actions).toContain(
			"project.glossy_edition.build_started",
		);
		expect(result.actions).toContain("project.glossy_edition.built");
		expect(result.actions).toContain("project.glossy_edition.build_failed");
		expect(result.actions).toContain(
			"project.glossy_edition.opportunities_detected",
		);
		expect(result.actions).toContain(
			"project.glossy_edition.visual_regenerated",
		);
		expect(result.actions).toContain(
			"project.glossy_edition.visual_reviewed",
		);
		expect(result.actions).toContain("project.recipient_brand.fetched");
		expect(result.actions).toContain("project.recipient_brand.updated");
		expect(result.actions).toContain("org.brand_kit.updated");
		expect(result.actions).toContain("org.brand_kit.site_fetched");
		expect(result.actions).toContain(
			"org.company_context.metadata_updated",
		);

		expect(result.categories).toEqual([
			"auth",
			"org",
			"account",
			"project",
			"story",
			"audit",
			"error",
			"incident",
			"weave",
			"atlas",
			"backlog",
			"newsletter",
			"mcp",
			"dailyBrief",
			"decision",
			"featureFlag",
			"statusUpdate",
			// Machine-derived long-tail activity, captured automatically for
			// every successful mutation. Its own category so the viewer can
			// separate curated security events from everyday activity.
			"activity",
		]);
		expect(result.errorActions).toHaveLength(8);
		expect(result.errorActions).toContain("error.permission_denied");
		expect(result.errorActions).toContain("error.internal");
		expect(result.errorActions).toContain("error.validation");
		expect(result.errorActions).toContain("error.rate_limited");
	});
});
