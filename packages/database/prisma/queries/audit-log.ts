/**
 * Audit log helpers.
 *
 * - `recordAudit` is the DB-level helper used by Temporal activities and
 *   other non-API callers. It is fire-and-forget: the call returns `void`
 *   synchronously, the insert happens in the background, and any failure
 *   routes through `onAuditWriteFailure` (structured log, counter, stdout
 *   fallback) so the caller never has to handle it.
 * - `recordAuditTx` is the transactional form. It accepts a Prisma
 *   transaction client and awaits the insert, so the audit row commits or
 *   rolls back with the originating action. Errors propagate.
 * - `redactSensitiveKeys` is the metadata redactor. It is run
 *   unconditionally inside both helpers before insert — callers are NOT
 *   trusted to redact themselves. See D15 for the denylist and the rules.
 *
 * Snapshot fields (`actorEmailSnapshot`, `actorNameSnapshot`,
 * `resourceName`) are populated at write time from the input and never
 * updated after insert (D11).
 *
 * Full spec:
 *   docs/audit-log/README.md §7
 */

import {
	type AuditEventType,
	type AuditSeverity,
	logAuditEvent,
	logger,
} from "@repo/logs";
import { getCorrelationIdFromContext } from "@repo/utils/correlation-id";
import { redactSensitiveKeys } from "@repo/utils/sensitive-keys";
import { db, type Prisma } from "../client";

// ============================================================================
// Closed taxonomy (D2)
// ============================================================================

/**
 * Closed set of audit action keys per D2. The set spans user-triggered events
 * (auth/org/account/project/story/newsletter) and system-emitted ones (e.g.
 * `audit.retention.purged` from the Temporal retention activity, the
 * incident/weave lifecycle bridges). Any action not in this set is rejected by
 * `buildAuditRow` so a typo never silently lands in the ledger. The exact count
 * is asserted by the audit-taxonomy test — update it there when adding keys.
 */
export const AUDIT_ACTIONS = [
	// auth (8)
	"auth.login.success",
	"auth.login.failure",
	"auth.logout",
	"auth.mfa.enabled",
	"auth.mfa.disabled",
	"auth.password.changed",
	"auth.impersonation.started",
	"auth.impersonation.ended",
	// org (24)
	"org.created",
	"org.updated",
	"org.deleted",
	// The other two ends of the deletion corridor (#2462). `org.deleted` is now
	// a deactivation that stays recoverable for a fixed window, so the ledger
	// needs the row for someone taking it back and the row for the window
	// running out. Without them a deletion reads as permanent the moment it
	// happens and an organization that came back looks like one that was never
	// deleted — the restore is what makes the first row's outcome legible.
	"org.restored",
	// Written by the scheduled purge, not by a person: the only row here whose
	// actor is the system, and the point after which nothing can be brought
	// back.
	"org.purged",
	"org.settings.updated",
	"org.chat_approval.decided",
	"org.chat_run.cancel_requested",
	// Portable definitions create a new draft on import (apiVersion, skillCount,
	// requirementCount); export records format and version. Both identify the
	// instance as the resource and exclude prompt text from metadata.
	"org.agent_definition.imported",
	"org.agent_definition.exported",
	"org.agent_execution.admitted",
	"org.agent_execution.cancel_requested",
	"org.agent_schedule.updated",
	"org.member.invited",
	"org.member.role_changed",
	"org.member.removed",
	"org.member.left",
	"org.member.bulk_invited",
	"org.api_key.created",
	"org.api_key.revoked",
	"org.api_key.rotated",
	"org.integration.connected",
	"org.integration.disconnected",
	"org.integration.config_updated",
	// Credential manager: an outbound credential (token, key, grant, app
	// installation) owned by the organization, or a member's credential shared
	// with or withdrawn from it. Metadata names provider, kind, label and
	// scopes; never the secret.
	"org.credential.created",
	"org.credential.updated",
	"org.credential.shared",
	"org.credential.unshared",
	"org.credential.deleted",
	// AI provider credential configuration: which endpoint receives tenant
	// prompts and which key authenticates them. Metadata never carries the
	// key or client secret, only whether a new one was supplied.
	"org.ai_provider.configured",
	"org.ai_provider.updated",
	"org.ai_provider.default_changed",
	"org.ai_provider.embedding_changed",
	"org.ai_provider.enabled_providers_changed",
	"org.ai_provider.deleted",
	// ChatGPT plan accounts an admin connected for the organization's shared
	// work, its pooling policy, the owner's acknowledgement of the terms, and
	// each background call that fell back to the organization's provider
	// because every shared plan was spent (Fizzy #2770). Never a token in the
	// metadata.
	"org.chatgpt_plan.account_connected",
	"org.chatgpt_plan.account_updated",
	"org.chatgpt_plan.account_disconnected",
	// One ChatGPT account moved between a member's own plan and the shared
	// accounts without a new sign-in (Fizzy #2770 I1).
	"org.chatgpt_plan.account_shared_from_personal",
	"org.chatgpt_plan.account_returned_to_personal",
	"org.chatgpt_plan.policy_changed",
	"org.chatgpt_plan.terms_acknowledged",
	"org.chatgpt_plan.api_fallback_used",
	// A member's own work moved to the organization's provider under the
	// interactive "Use API billing" policy (Fizzy #3048).
	"org.chatgpt_plan.interactive_api_fallback_used",
	"org.chatgpt_plan.api_override_approved",
	"org.chatgpt_plan.fallback_model_changed",
	// The non-member contact register (#2340): people with no Fabric account
	// whom the organization tracks deliverables against. Security-relevant
	// because the register holds names and contact details of client staff
	// across every project, so "who added, changed or erased an outsider's
	// record" is a question the ledger has to answer.
	//
	// NONE of these three rows carries the contact's name, email or company —
	// only the id, and for an edit the NAMES of the fields that changed. The
	// audit log is append-only, so any identifying value written here would
	// outlive the erasure `org.contact.redacted` exists to record, and the
	// redaction would be a redaction of everything except its own receipt.
	"org.contact.created",
	"org.contact.updated",
	// Deletion of a contact is a redaction, never a removal: the row is
	// anonymised in place and its to-dos detach. `detachedTodoCount` on the row
	// is what makes the erasure auditable without re-recording the person —
	// it says how many tracked obligations moved to Unassigned rather than
	// disappearing with them.
	"org.contact.redacted",
	// The consolidated To Do list's writes (#2340). Organization-scoped rather
	// than project-scoped because the page itself is: a to-do may carry no
	// project at all, so there is no project namespace every one of these rows
	// could honestly sit in.
	//
	// Security-relevant because the list is the surface on which one person's
	// commitments become another's. Completing, snoozing or reassigning someone
	// else's item is authorized by ownership or project reach, and the ledger is
	// what answers "who moved this off my plate" afterwards.
	//
	// NONE of these rows carries an assignee's name or email — a to-do's
	// assignee can be a non-member contact, and `org.contact.redacted` erases
	// such a person on request. The audit log is append-only, so a name written
	// here would outlive that erasure. Ids only, and the to-do's own title is
	// left out for the same reason: a meeting-sourced item's text routinely
	// names the person who owes the work.
	"org.todo.created",
	// One key for both directions, with `completed` in the metadata — the same
	// shape `project.meeting_digest.action_item_toggled` uses, and for the same
	// reason: ticking and un-ticking are one act a person repeats, not two
	// events worth separate filters.
	"org.todo.completion_changed",
	"org.todo.snoozed",
	// Its own key, not a `snoozed` row with a null date. Ending a snooze early
	// returns an item to everyone's open view, which is the opposite of what a
	// snooze row means, and a filter for "who hid this" must not also match it.
	"org.todo.unsnoozed",
	"org.todo.assigned",
	// A batch of completions, recorded once with its per-row outcome counts. A
	// row per item would bury the fact that they were one action, and the counts
	// are what make a partial batch legible.
	"org.todo.bulk_resolved",
	// Account-wide role changes.
	"account.role_changed",
	// account (3) — personal-context API key lifecycle for the
	// public audit-log REST API. Mirrors `org.api_key.*` but writes
	// rows scoped to `userId` (personal) instead of the org.
	"account.api_key.created",
	"account.api_key.revoked",
	"account.api_key.rotated",
	// A person approved, or later revoked, a coding agent signing in as them.
	"account.oauth.consent_granted",
	"account.oauth.consent_revoked",
	// An OAuth client registered itself, or its registration or authorization
	// request was refused. Written with a system actor and no organization.
	"account.oauth.client_registered",
	"account.oauth.client_registration_refused",
	"account.oauth.authorization_refused",
	"account.ai_provider.configured",
	"account.ai_provider.updated",
	"account.ai_provider.default_changed",
	"account.ai_provider.embedding_changed",
	"account.ai_provider.enabled_providers_changed",
	"account.ai_provider.deleted",
	// A person saved a third-party search or scraper provider key in their own
	// account (Fizzy #3074). Never the key in the metadata.
	"account.integration.config_updated",
	// ... and removed one (Fizzy #3074).
	"account.integration.disconnected",
	// A member saved, changed or removed their own outbound credential.
	"account.credential.created",
	"account.credential.updated",
	"account.credential.deleted",
	// A person connected or disconnected their own ChatGPT plan, or changed
	// whether it serves their work (and their background jobs and agents) in
	// one organization (Fizzy #2939). Never a token in the metadata.
	"account.chatgpt_plan.connected",
	"account.chatgpt_plan.disconnected",
	"account.chatgpt_plan.organization_use_changed",
	// project (32)
	"project.ci_run.triggered",
	// Fabric dispatched a browser-driving test run against one of the project's
	// environments. One row per attempt, including refusals (cost cap, or a
	// production target nobody confirmed).
	"project.agentic_run.dispatched",
	// A sign-in credential for a deployment target was stored, changed or
	// cleared. Distinct from a repo token: this one logs in to the CUSTOMER's own
	// running system, so the row records whether the target was production.
	"project.environment_credential.updated",
	"project.environment.created",
	"project.environment.updated",
	"project.environment.deleted",
	"project.qa_settings.updated",
	// A person hid a CI failure from the findings list, or folded duplicate rows
	// into one. Both are judgements about what the team will act on rather than
	// observations, so unlike ingestion's own RESOLVED they belong in the ledger:
	// "why did this failure stop being tracked" has a person's name on it.
	"project.qa_finding.dismissed",
	"project.qa_finding.merged",
	"project.qa_webhook.created",
	"project.qa_webhook.rotated",
	"project.qa_webhook.expiry_updated",
	"project.qa_webhook.revoked",
	// Fabric reached out to the customer's forge with their own repository
	// credential and pulled a pull request's source diff in. Unlike ingesting a
	// CI result — which the customer's pipeline pushes — this is Fabric reading
	// their code because a person asked it to, so the row names who asked, which
	// repository, and which commit range (CC7.2).
	"project.pull_request.read",
	// A review LENS ran over a read pull request — a judgement that costs model
	// credits, unlike the read itself. The row carries how many findings survived
	// grounding and how many were dropped, because a run that discards most of
	// what it produced is the earliest signal the prompt or model has drifted.
	"project.pull_request.reviewed",
	// A person accepted or dismissed a finding. A dismissal reasoned INCORRECT is
	// what the false-positive rate is measured from, and a measurement nobody can
	// attribute is not evidence.
	"project.pull_request.finding_judged",
	// Fabric WROTE into the customer's repository — the only action here that
	// leaves the deployment and lands where their whole team reads it. It was
	// emitted from the posting procedure but missing from this list, so every
	// row logged `audit.unknown_action` and fell outside the set the admin
	// viewer filters on: the one event most worth finding was the one hardest to
	// find. `mode` distinguishes a new comment from an edit in place.
	"project.pull_request.comment_posted",
	"project.created",
	"project.updated",
	"project.context_quality.binding_configured",
	"project.context_quality.binding_disabled",
	"project.context_quality.binding_deleted",
	"project.context_quality.run_requested",
	"project.context_quality.cancel_requested",
	"project.archived",
	"project.deleted",
	"project.member.invited",
	"project.member.role_changed",
	"project.member.function_tags_changed",
	// A member CONFIRMED their own role on a project — self-service, and the
	// thing an administrator's own tag change deliberately does NOT do. An
	// admin edit clears confirmation; only the member can restore it. Without
	// this row, "who agreed to hold this role, and when" has no answer.
	"project.member.function_tags_confirmed",
	"project.member.removed",
	// Project-level Databricks Vector Search knowledge binding. Connecting
	// points every agent/retrieval flow in the project at an external
	// customer corpus via a stored org credential — exactly the kind of
	// event a CC6 review filters for by action.
	"project.databricks_knowledge.connected",
	"project.databricks_knowledge.disconnected",
	"project.invitation.widget_dismissed",
	"project.meeting_digest.inclusion_changed",
	"project.meeting_digest.action_item_toggled",
	// A series marked confidential keeps its transcripts out of every later
	// answer, recap and agenda; turning that off brings them back.
	"project.meeting_digest.confidentiality_changed",
	// Meeting context lifecycle (#2355). Unlinking destroys every transcript a
	// meeting produced and the context extracted from them; a project lost ~200
	// meetings that way with no record of who did it or when. These three are
	// that record.
	"project.meeting.sync_stopped",
	"project.meeting.deleted",
	"project.meeting.restored",
	// Document folder lifecycle (#2808). A connected folder feeds a project's
	// context with its reader's Microsoft access, and a confirmed removal
	// deletes context in bulk, so who connected, changed the reader, rewrote
	// the guidance, released held removals or disconnected needs a record.
	"project.document_folder.connected",
	"project.document_folder.reconnected",
	"project.document_folder.updated",
	"project.document_folder.removals_confirmed",
	"project.document_folder.disconnected",
	// A meeting transcript folder's MP4 recordings switched on or off (#3634).
	// On sends the recordings' audio to the organization's AI provider, so who
	// allowed that, for which folder, needs a record.
	"project.transcript_folder.recordings_changed",
	// A project admin changed the project's Overview refresh mode (Fizzy
	// #2188): whether a refresh determines the current state from context,
	// recommends a target state, or does both. Who changed it, and to what,
	// needs a record. Edits of the Overview's items stay `project.updated`.
	"project.overview.refresh_mode_changed",
	// A person started a refresh of the project's Overview (Fizzy #2188),
	// which reads the project's sources and spends model calls. The run, its
	// mode and whether that mode was a one-time override need a record.
	"project.overview.refresh_started",
	// A person decided Overview recommendations (Fizzy #2188): accepted,
	// rejected, kept or removed what a refresh proposed. Accepting changes the
	// project's accepted content, and a rejection or a kept flag suppresses the
	// same recommendation in later refreshes, so who decided what needs a
	// record.
	"project.overview.recommendations_decided",
	"project.parlume.session_started",
	"project.parlume.action_confirmed",
	// The confirmed change ran: Parlume, as an agent acting for the member
	// who confirmed it, made it or did not.
	"project.parlume.action_executed",
	// Parlume, as an agent acting for the person who invited it, answered a
	// request asked in a meeting, reading project data with their access.
	"project.parlume.request_answered",
	"project.parlume.action_dismissed",
	// A project editor who was in the meeting allowed one participant Parlume
	// could not confirm, for that meeting only, and Parlume rejoined.
	"project.parlume.attendee_allowed",
	"project.parlume.session_stopped",
	// A member stopped Parlume's answer, paused or resumed its listening, or
	// had it read the next part of a long post, from the Parlume page.
	"project.parlume.speech_stopped",
	"project.parlume.listening_paused",
	"project.parlume.listening_resumed",
	"project.parlume.reading_continued",
	// A member had Parlume say a suggestion in the meeting, or dismissed one,
	// from the Parlume page.
	"project.parlume.suggestion_spoken",
	"project.parlume.suggestion_dismissed",
	// The inviter or a project manager deleted a finished meeting's
	// transcript, requests and suggestions; its notes stay.
	"project.parlume.session_deleted",
	// The inviter or a project manager had a finished meeting's notes written
	// again from its transcript.
	"project.parlume.notes_regenerated",
	// A reader of a meeting's transcript proposed one of its notes' action
	// items as a ticket, into the Proposal Inbox.
	"project.parlume.action_item_proposed",
	"project.parlume.auto_join_changed",
	// A meeting's discussion was marked confidential, or the mark removed,
	// from the Parlume page; it then reads only for its verified attendees
	// and the project's managers.
	"project.parlume.confidential_marked",
	"project.parlume.confidential_cleared",
	// Channel/chat context-source lifecycle (#2355). The same two intentions the
	// meeting rows record, for the Teams and Slack monitors: scanning was paused
	// or resumed, and the account a monitor collects under was changed. The second
	// is the one nothing could see before — the bound account lived only in a
	// Temporal workflow argument, so a project could silently switch whose access
	// it depended on with no trace at all.
	"project.context_source.scan_stopped",
	"project.context_source.reconnected",
	// A source's type label or AI instructions changed — the text injected into
	// every AI prompt that retrieves the source. Written by the Context tab's
	// source-details dialog and by the `fabric_update_project_context` MCP tool
	// (`metadata.via` says which), with both fields before and after, because
	// "who changed what the AI is told about this source" had no answer once an
	// API key could make the edit as well as a person.
	"project.context_source.metadata_updated",
	"project.context_source.workspace_document_linked",
	"project.context_source.workspace_document_unlinked",
	// A synced knowledge file's content was created or replaced by its path
	// (Fizzy #2616) — text every AI prompt that retrieves the project's context
	// can now draw on. Written by `projects.contexts.upsertSyncedFile` and the
	// `fabric_upsert_project_context` MCP tool (`metadata.via` says which), with
	// the path, the new and replaced hashes and the size, never the content:
	// "who put this text in front of the AI, and what did it replace" had no
	// answer once a CLI or an agent could push files as well as a person.
	"project.context_source.content_upserted",
	// A synced knowledge file was deleted by its path (Fizzy #2636) — the
	// `--prune` of `fabric context push`, through the v1 REST route or
	// `projects.contexts.deleteSyncedFile`. Compare-and-set: only the version
	// the caller named is deleted, and the row records that hash and the path,
	// never the content. Written by the deletion workflow in the row delete's
	// own transaction, keyed by `metadata.operationId` (the workflow id), so
	// no deletion goes unrecorded when its request dies. The Context tab's own
	// delete is not this row: it is captured under `activity.*`, which the
	// key-backed REST route never reaches.
	"project.context_source.synced_file_deleted",
	// A project's Living Memory was reset: every synced knowledge file of the
	// project deleted at once, from the Context tab or `fabric context reset`
	// (`metadata.via` says which), with the count and the scope, never a path
	// or content. Written in the delete's own transaction, so no reset goes
	// unrecorded. A reset that found nothing writes no row.
	"project.context_source.synced_files_reset",
	// Living Memory repository sync (design 2026-09-23 §5.1, §5.4, §8,
	// Fizzy #2657): the project's Context pointed at paths of a connected
	// repository's branch (configured), a run requested (started), each
	// run's outcome with the commit it applied and its counts (completed),
	// and the configuration removed — by a member, or because the integration
	// it read from was disconnected (disabled). Repository, branch, commit and
	// counts only; never a credential, a file path or file content. The rows
	// a run writes are the repository's, so per-file rows are not written.
	"project.context.repository_sync_configured",
	"project.context.repository_sync_started",
	"project.context.repository_sync_completed",
	"project.context.repository_sync_disabled",
	// Living Memory write folders (ADR-022): the folders of the sync that
	// agents' files are written into, and whether each opens a pull request or
	// pushes directly. Folder and mode only, with the previous values on an
	// update; never a credential or file content. Turning direct push on is the
	// row to look for: it is the one change that lets agents commit to the
	// synced branch without a pull request.
	"project.context.write_target_created",
	"project.context.write_target_updated",
	"project.context.write_target_deleted",
	// Living Memory writes (ADR-022): a member's request to write files into a
	// write folder was admitted, and later settled (committed, a pull request
	// opened, a conflict, a refusal or a failure). Counts, paths-free: the
	// folder, mode, status and the commit or branch, never file content or a
	// message. `settled` is the row to look at for what reached the repository.
	"project.context.memory_write_submitted",
	"project.context.memory_write_settled",
	// Document generation fell back because the generation agent could not be
	// reached. Written whether or not the fallback then succeeded: a generation
	// that quietly ran on the degraded path is exactly what nobody could see.
	// The row carries the PRIMARY failure —
	// the agent call — because the member-visible error on the document carries
	// only a plain sentence, deliberately: a transport error naming an internal
	// host and port is not something to render into a project's UI. Without this
	// row the first failure existed only as a warning log line, which is why
	// "manual refresh is broken" went two weeks without a cause (Fizzy #2210).
	"project.document_generation.failed",
	// Coding Instructions (9) — project instruction snapshot lifecycle. An
	// upload is a batch of files a member is handing to every coding agent
	// that reads this project, so each state transition of that batch is
	// audit-worthy: the upload starting (before validation even runs, so a
	// rejected upload still leaves a trace), the resulting snapshot being
	// rejected or published (the two ways an upload's validation can end),
	// a snapshot being deleted (removes an immutable historical version),
	// and the per-project ignore-glob settings changing (governs what the
	// next upload silently excludes).
	//
	// Repository sync (design 2026-09-23 §8.5): the project's instructions
	// pointed at a repository branch and folder (configured), a run requested
	// (started), each run's outcome with the commit it read (completed), and
	// the source released (disabled — by a member, or because the integration
	// it read from was disconnected). The snapshot a run creates still writes
	// its own upload_started/published/rejected rows.
	"project.instructions.upload_started",
	"project.instructions.published",
	"project.instructions.rejected",
	"project.instructions.deleted",
	// Every version of a project's coding instructions removed at once, the
	// published one included, so the project starts over with nothing
	// published. The count and the version that was published only, never a
	// path or content.
	"project.instructions.removed",
	"project.instructions.settings_updated",
	// Coding Instructions sets (spec 2026-11-11): a set created, renamed or
	// given other code repositories, and deleted from Fabric (its files stay in
	// git). Names, slugs and repository counts only.
	"project.instructions.set_created",
	"project.instructions.set_updated",
	"project.instructions.set_deleted",
	"project.instructions.repository_sync_configured",
	"project.instructions.repository_sync_started",
	"project.instructions.repository_sync_completed",
	"project.instructions.repository_sync_disabled",
	// Importing a project from its repository (specs/2026-10-23-repository-import):
	// the analysis requested (started), and the person's reviewed selection
	// created in Fabric (applied). What each created writes its own rows.
	"project.import.started",
	"project.import.applied",
	// Proposal pull requests (Fizzy #2563 spec §13.4): a suggestion on a
	// repository-backed project opens a pull request in the connected
	// repository, and review and merge happen there. Each row is written by
	// `recordAuditTx` in its transition's transaction: the pull request
	// opened (or adopted by recovery), reconciled to merged, closed or
	// canceled, its closure requested by the author's cancel, re-issued by a
	// human "Retry opening", and the merge sync it triggered acknowledged by a
	// consuming run receipt. Operation id, provider, external id and codes
	// only, never a URL or file content.
	"project.instructions.pull_request_opened",
	"project.instructions.pull_request_reconciled",
	"project.instructions.pull_request_close_requested",
	"project.instructions.pull_request_retry_requested",
	"project.instructions.pull_request_merge_sync_requested",
	"project.instructions.pull_request_merge_observed",
	// Publish first, scan afterwards (Fizzy #2737): a version published before
	// its content secret scan ran, at the member's acknowledged request
	// (written in the same transaction as the pointer move), and the scan's
	// verdict when it is not clean — possible secrets found, or a scan that
	// could not finish. A clean scan writes no row; History shows it. Counts
	// and rule ids only, never a path or matched text.
	"project.instructions.published_unscanned",
	// One reviewer's approval of an upload-mode proposal that did not yet
	// meet the project's review policy. The approval that meets it writes
	// `published` instead, so each approval leaves exactly one row.
	"project.instructions.proposal_approved",
	// The proposer rebased a stale upload-mode proposal onto the version now
	// published: a new proposal replaced it, written in the same transaction
	// that closed the old one. Ids, versions and counts only, never a path
	// or content.
	"project.instructions.proposal_rebased",
	"project.instructions.deferred_scan_issues_found",
	"project.instructions.deferred_scan_incomplete",
	// A member proposal branch (Fizzy #2738) changed state, head or pull
	// request: the branch-level counterpart of the per-proposal rows above.
	// Branch id, operation id, provider, external id and codes only, never a
	// URL, ref content or file content.
	"project.instructions.pull_request_branch_updated",
	// A direct commit to a repository-backed project's synced branch (Fizzy
	// #2878 §10): the commit Fabric pushed on a member's behalf, and the
	// pull request it became when the branch refused or kept moving under
	// the push. Written in the transaction that settles the snapshot. Commit
	// id, ref, file count and a code only, never a message, path or content.
	"project.instructions.committed",
	"project.instructions.commit_fell_back_to_pull_request",
	// Moving a project's uploaded coding instructions into a repository
	// (Fizzy #2878 §9): the admin started the move (the pull request is
	// opened by the member branch workflow), the move was canceled or its pull
	// request closed unmerged and uploads resumed, or the first sync from the
	// repository succeeded and the move is over. Repository, branch, folder and
	// counts or codes only, never a path or content.
	"project.instructions.repository_migration_started",
	"project.instructions.repository_migration_canceled",
	"project.instructions.repository_migration_completed",
	// Moving a code repository's AI files into a separate instructions
	// repository Fabric created (specs/2026-10-21-ai-artifacts-hub §5.2).
	// Repositories and counts only, never a path or content.
	"project.instructions.consolidation_started",
	// Its cleanup pull request merged from Fabric after the person confirmed.
	// Repository, pull request number and file count only.
	"project.instructions.consolidation_cleanup_merged",
	// A failed move or copy started again on the repository it created.
	"project.instructions.consolidation_retried",
	// A one-way sync of a copy from its code repository started
	// (specs/2026-12-01-copy-ai-files). Repository, sync number and file count only.
	"project.instructions.consolidation_synced",
	// Members' read access to the instructions repository (spec 2026-11-04
	// §4.4): Fabric granted it (team membership or collaborator invitation),
	// revoked a grant it had made, or a grant failed. GitHub login and
	// repository only, never a token.
	"project.instructions_access.granted",
	"project.instructions_access.revoked",
	"project.instructions_access.failed",
	// story (11)
	"story.created",
	"story.updated",
	"story.deleted",
	"story.status_changed",
	"story.pm_pushed",
	"story.auto_hidden",
	"story.auto_unhidden",
	"story.pm_ticket_unlinked",
	"story.pm_flag_missing_auto_dismissed",
	// One row per status move the hourly PM status sync applied (Fizzy #2304).
	// Its own key because the actor is `system`: under a generic key a synced
	// move would read as an AI edit in the story history.
	"story.pm_status_synced",
	// One row per AI re-prioritization RUN (resource = the project), including
	// runs that moved nothing — "someone ran AI triage" is itself auditable.
	// Per-item band moves live in StoryPriorityChange, not here.
	"story.reprioritized",
	// audit (4)
	"audit.viewed",
	"audit.exported",
	"audit.retention.purged",
	// Per-request hit on the public audit-log REST API. Emitted by the
	// `requireAuditLogApiKey` middleware on every authenticated call
	// (success or failure). Sampled at 100% in v1; the metadata column
	// carries the matched endpoint, status, and key prefix (never the
	// raw key).
	"audit.api_request",
	// incident (6) — bridged from `IncidentEvent` rows (D17). State
	// transitions only — raw metric crossings are NOT mirrored into audit_log.
	// The `IncidentEvent` ledger stays canonical; these rows are a view onto
	// state transitions so a single timeline can show user actions and
	// incident lifecycle alongside.
	"incident.fired",
	"incident.re_fired",
	"incident.acknowledged",
	"incident.commented",
	"incident.auto_resolved",
	"incident.manual_resolved",
	// weave (4) — Weave/CodingRun session lifecycle.
	// Termination is emitted from Temporal activities; continuation admission
	// and manual unknown-outcome closure are recorded at the API boundary.
	// `terminated_on_exit` is the happy-path teardown written by the
	// workflow's finally block on every exit (success, failure, OAuth
	// block, cancel, exception). `terminated_stale` is the watchdog
	// cron's force-kill of a row that exceeded its hard ceiling.
	"weave.session.terminated_on_exit",
	"weave.session.terminated_stale",
	"weave.session.continuation_requested",
	"weave.session.recovery_closed",
	"weave.session.plan_decided",
	// atlas (6) — Atlas analysis lifecycle + on-demand
	// node regeneration + monitored-branch configuration. `requested` is
	// user-initiated (UI Re-analyse); `cancelled` is the user-initiated
	// "Cancel analysis" (best-effort Temporal cancel + idempotent finalize to
	// FAILED with "Cancelled by user"); `completed`/`failed` are emitted from
	// the analysis workflow's finalize step; `node.regenerated` is the
	// per-node "Regenerate with AI"; `node.edited` is a saved user override
	// (description/category); `branch.changed` is the monitored-branch edit;
	// `branches.pinned` is the per-repo pinned-branch set update. `edge.edited`
	// saves a user description on a connection; `edge.created` is a user-drawn
	// (manual) connection (or the restore of a previously-deleted one);
	// `edge.deleted`/`edge.restored` soft-delete and revive a connection (solo or
	// System-map cross-repo).
	"atlas.analysis.requested",
	"atlas.analysis.cancelled",
	"atlas.analysis.completed",
	"atlas.analysis.failed",
	"atlas.node.regenerated",
	"atlas.node.edited",
	"atlas.edge.edited",
	"atlas.edge.created",
	"atlas.edge.deleted",
	"atlas.edge.restored",
	"atlas.branch.changed",
	"atlas.branches.pinned",
	// backlog (2) — AI Backlog Update apply-proposal recovery. Both are emitted
	// when a proposal stuck mid-apply is force-stopped: `cancelled` is the
	// user-initiated "Cancel apply" (manual, immediate); `timed_out` is the
	// stuck-apply watchdog cron's auto-stop after the apply exceeded its ceiling.
	// Both reuse the proposal's FAILED state so it stays retryable.
	"backlog.proposal.cancelled",
	"backlog.proposal.timed_out",
	// The scheduled recurring-error scan failed for a project: its log source
	// could not be read, or a proposal for a recurring error could not be
	// filed. System actor; stage and a short reason, never log content.
	"backlog.recurring_errors.scan_failed",
	// newsletter (3) — per-project embeddable release-notes widget owner actions.
	// A project OWNER turning the public widget on/off or rotating its embed
	// token is a public-exposure change, so each writes a row IN the same
	// transaction as the mutation (recordAuditTx). `enabled`/`disabled` fire only
	// on a REAL state transition (setPublicWidgetState.changed); `token_rotated`
	// fires on every regenerate (always a durable revocation of the prior token).
	"newsletter.widget.enabled",
	"newsletter.widget.disabled",
	"newsletter.widget.token_rotated",
	// newsletter approval gate (Fizzy 1869) — the release-notes approval gate is a
	// security-relevant external-publication control; changing the requirement or a
	// reviewer's approve/reject decision is audit-worthy.
	"newsletter.approval.required_changed",
	// Turning this on lets reviewers attach images that are then published
	// under public URLs, so it is audited like the approval requirement.
	"newsletter.screenshots.changed",
	// Choosing a capture environment lets the worker sign in there with its
	// stored credential, after an admin confirmed it shows sample data only.
	"newsletter.screenshots.environment_changed",
	// A reviewer started a screenshot capture, which signs in to the capture
	// environment and drives a browser and a model there.
	"newsletter.screenshots.capture_started",
	// A sent newsletter's public images were taken down, so they disappear
	// from emails already delivered.
	"newsletter.screenshots.unpublished",
	// Turning this on mails everyone in the organization.
	"newsletter.organization_distribution.changed",
	"newsletter.send.approved",
	"newsletter.send.rejected",
	// dailyBrief (2) — per-project release-notes curation (Fizzy 1869
	// follow-up). A project OWNER hiding/unhiding a PR from the Daily
	// Brief's Release Notes panel is a content-curation decision worth a
	// forensic trail, so both directions are recorded.
	"dailyBrief.releaseNote.hidden",
	"dailyBrief.releaseNote.unhidden",
	// user-activity (1) — meta-event mirroring `audit.viewed` (D12) for the
	// org-scoped User Activity dashboard. `userActivity.listMembers`
	// and `userActivity.memberHistory` both expose member login times, IPs, and
	// user agents, so every successful (authorized, flag-on) call of either
	// procedure emits this ONE action, with `metadata.endpoint` ("listMembers" |
	// "memberHistory") distinguishing which read occurred and, for
	// `memberHistory`, `metadata.targetUserId` naming the viewed member. Category
	// is explicitly "audit" (same forensic bucket as `audit.viewed`) rather than
	// derived from the action prefix.
	"userActivity.viewed",
	// prompt (1) — the platform-wide deletion impact read. `prompts.deletionImpact`
	// traverses prompt bindings with NO tenant predicate, because a SYSTEM prompt's
	// versions are bound by organizations and individuals other than the caller's.
	// It is a GET, so automatic activity capture drops it, which would leave the
	// only un-scoped cross-tenant read in that module with no trace at all.
	// `metadata` carries the totals returned — row/binding/organization/personal
	// override counts and the document types — and, like the read itself, names no
	// organization and no person. Category is explicitly "audit" (the forensic
	// bucket shared with `audit.viewed` and `userActivity.viewed`) rather than
	// derived from the action prefix.
	"prompt.deletion_impact_viewed",
	// prompt (1) — a SYSTEM prompt was deleted from the catalogue. The one
	// action in the prompts module that removes rows belonging to organizations
	// and individuals other than the caller's, and it takes every SYSTEM row
	// carrying the key rather than the single row the operator selected.
	// `metadata` carries what was ACTUALLY removed — derived from the deletion
	// itself rather than from the pre-flight impact snapshot, which a binding
	// written in between would have made stale — plus whether the key's
	// retirement record was written, since that is what stops the next
	// catalogue seed bringing the prompt back. Like the impact read above it,
	// the row names no organization and no person. Category is explicitly
	// "audit" so both halves of one operator decision sit in the same forensic
	// bucket; an ORG or USER prompt deletion is not recorded here, because it
	// is an ordinary tenant mutation the automatic activity capture already
	// covers.
	"prompt.system_deleted",
	// time (1) — a project or organization time report exported as CSV. The
	// file hands out every member's logged time, so each export leaves a row,
	// like `audit.exported`. `metadata` carries the scope, the project when
	// there is one, the work-date range, the filters and the row count, never
	// an entry's contents. Category is explicitly "audit" (the forensic bucket
	// shared with `audit.exported`) rather than derived from the action prefix.
	// Reading the report on screen is not recorded.
	"time.report_exported",
	"time.query_saved",
	"time.query_deleted",
	"time.query_favorite_changed",
	"time.access_requested",
	"time.access_approved",
	"time.access_denied",
	"time.access_revoked",
	// mcp (4) — MCP data-source credential-config lifecycle (SOC 2 CC7.2). A
	// tenant creating/updating/deleting an MCP config manages stored credentials,
	// so each mutation is recorded in the audit ledger.
	"mcp.config.created",
	"mcp.config.updated",
	"mcp.config.deleted",
	// A protocol request named an organization its caller is not a member of,
	// and the server refused to serve it. Recorded because the refusal is the
	// only trace the attempt leaves — the request never reaches a tenant-scoped
	// query, so nothing downstream would log it. `metadata.requestedOrganizationId`
	// carries the tenant that was named; the row's own `organizationId` stays
	// null, because the caller has no standing in it and the row must not appear
	// in that organization's log.
	"mcp.session.organization_denied",
	"mcp.tool.argument_type_denied",
	// decision (1) — AI decision pre-check override. Written server-side when a
	// user accepts AI output that contradicts a logged architecture decision
	// (backlog "Apply Selected", or the document "Keep anyway" acknowledge).
	// One immutable row per conflicting decision so the admin Overrides list
	// maps 1:1 to decisions; all rows for one accept share `metadata.artifactId`.
	// Category derives from the `decision.` prefix.
	"decision.override_accepted",
	// featureFlag (5) — instance-admin feature-flag changes (DB-backed
	// override replacing env-var-only flags). `updated` is one row per set-flag
	// call; `reset` is one row per clear-override call (returning a flag to its
	// env/registry default). `metadata` carries the before/after value and
	// source so an admin can see exactly what changed and where the prior value
	// was coming from.
	"featureFlag.updated",
	"featureFlag.reset",
	"featureFlag.cleanupExemptionUpdated",
	"featureFlag.retentionPolicyUpdated",
	"featureFlag.newFlagsReviewed",
	// The `org` pair is the per-organization override that outranks the global
	// row: `orgUpdated` enrols or explicitly excludes one organization,
	// `orgReset` deletes its row so it inherits again. Unlike the global pair
	// these rows DO carry a top-level `organizationId` — the subject of the
	// change is that organization, and the organization audit log filters
	// strictly on that column, so putting it in metadata alone would hide the
	// event from the very tenant whose features it altered.
	"featureFlag.orgUpdated",
	"featureFlag.orgReset",
	// statusUpdate (2) — customer-facing status announcements. Publishing text
	// that every customer reads, and every subsequent revision of it, is a
	// public-communication act and belongs in the forensic trail: "who told
	// customers what, when" is exactly the question an incident review asks.
	"statusUpdate.published",
	"statusUpdate.revised",
	// glossyEdition (9) — Glossy Version Export (Fizzy #2589). A build attempt
	// starting and its terminal outcomes (success/failure), which fire only
	// when the build's guarded write actually applied, never for a superseded
	// attempt (KTD4); Align-first detection proposing visual opportunities
	// before a build; and the review actions on a published edition: a single
	// visual regenerated, and a reviewer's decision on one. The recipient
	// brand pair covers fetching a prospective client's brand from their own
	// website (host and outcome code only, never page content) and confirming
	// a pending upload or fetch as the project's current recipient brand.
	// `org.brand_kit.updated` is organization-scoped: the colours, fonts, hero
	// image, website and guidance an organization sets for its own documents,
	// stored outside organization metadata. `org.brand_kit.site_fetched`
	// is the fetch of the organization's own website for the colours it
	// declares (Fizzy #2946): host and outcome code only, never page content.
	"project.glossy_edition.build_started",
	"project.glossy_edition.built",
	"project.glossy_edition.build_failed",
	"project.glossy_edition.opportunities_detected",
	"project.glossy_edition.visual_regenerated",
	"project.glossy_edition.visual_reviewed",
	"project.recipient_brand.fetched",
	"project.recipient_brand.updated",
	"org.brand_kit.updated",
	"org.brand_kit.site_fetched",
	// Proposal Internal Analysis review (Fizzy #2946): a member confirmed or
	// answered a finding, cleared an answer, or started a re-run of the
	// analysis. An answer feeds later generations of the client document as a
	// settled decision, so it is a write to that document's inputs. The rows
	// carry the finding's stable key, the answer's kind and version and run
	// ids only — never the answer's text or the finding's title.
	"project.document_analysis.responded",
	"project.document_analysis.cleared",
	"project.document_analysis.rerun_started",
	// A member saved a revision applying a finding's recommendation, which
	// recorded the finding as Resolved in the same transaction. The row
	// carries the stable key, run id and the answer's version only.
	"project.document_analysis.resolved",
	// Proposal export (Fizzy #2946): a member or a project guest started a
	// PDF or Word export of a client-document Proposal. The row carries the
	// format, the export id and whether the starter is a guest; never any
	// content.
	"project.proposal_artifact.export_started",
	// "Revise this section" (Fizzy #2946): a member saved a section of a
	// client-document Proposal revised on their own instruction, checked and
	// signed by the server. The row carries the base and saved versions only
	// — never the instruction, the section's text or its key, which holds the
	// heading's anchors.
	"project.proposal_artifact.section_revised",
	// Company context (Fizzy #2719): a company source's type label or
	// AI instructions changed. Those two fields steer every Proposal and
	// Business Case the organization generates, so the edit records both
	// values before and after, as `project.context_source.metadata_updated`
	// does for a project source. Adding and removing sources is captured
	// under `activity.organizations.companyContext.*`.
	"org.company_context.metadata_updated",
	// Problem Log (Fizzy #2277): a problem entry moved between OPEN and
	// RESOLVED, by a member or by the system reopening it on recurrence.
	// These rows ARE the entry's transition history (previous/new status,
	// optional note); the entry itself only stores its current status.
	"project.problem_log.status_changed",
	// Problem Log (Fizzy #2277): a member confirmed (optionally edited) or
	// dismissed an entry drafted from project context. Decision, source type
	// and the names of edited fields only, never the edited text.
	"project.problem_log.reviewed",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/**
 * Open-namespace error action keys (D16). Unlike `AUDIT_ACTIONS` (closed
 * success taxonomy), `ERROR_ACTIONS` is a small fixed list keyed off the
 * ORPCError code that the automatic error-capture middleware mapped the
 * thrown value to. It complements rather than replaces the closed set:
 * success emissions still use `AUDIT_ACTIONS`; only the middleware uses
 * these.
 *
 * Spec: docs/audit-log/README.md
 * D16 (automatic error capture).
 */
export const ERROR_ACTIONS = [
	"error.permission_denied", // ORPCError code: FORBIDDEN, UNAUTHORIZED
	"error.not_found", // NOT_FOUND
	"error.validation", // BAD_REQUEST, Zod input failures
	"error.rate_limited", // TOO_MANY_REQUESTS
	"error.unavailable", // SERVICE_UNAVAILABLE
	"error.timeout", // TIMEOUT
	"error.conflict", // CONFLICT (e.g. Prisma P2002)
	"error.internal", // INTERNAL_SERVER_ERROR or any uncaught Error
] as const;

export type ErrorAction = (typeof ERROR_ACTIONS)[number];

/** Category attribute used by every `error.*` action. */
export const ERROR_CATEGORY = "error" as const;

/**
 * Category and prefix for automatically-captured activity (D18).
 *
 * `AUDIT_ACTIONS` is a CLOSED taxonomy of curated, security-relevant events,
 * and that closedness is load-bearing: it is what makes a typo in a
 * hand-written action key observable instead of silent.
 *
 * But a closed taxonomy can only ever cover what somebody remembered to add,
 * and the long tail — every ordinary mutation across documents, workflows,
 * agents, test cases, prompts, reports — was therefore invisible in the
 * ledger. Extending the closed list to cover all of it would mean hundreds of
 * entries and hundreds of call sites, and would drift again the moment a new
 * procedure landed.
 *
 * So the coverage problem is solved by inversion instead: the activity
 * middleware derives an action key from the procedure path and writes it under
 * this OPEN namespace. `activity.*` keys are exempt from the closed-taxonomy
 * warning because they are machine-derived and cannot be misspelled by hand,
 * while every hand-written key keeps its guarantee.
 *
 * The two namespaces are deliberately distinguishable so the viewer can offer
 * "security events" separately from "all activity" — a curated ledger is
 * useless if the long tail buries it.
 */
export const ACTIVITY_CATEGORY = "activity" as const;
export const ACTIVITY_ACTION_PREFIX = "activity." as const;

/**
 * Is this a machine-derived activity key? Such keys are exempt from the
 * closed-taxonomy warning.
 */
export function isActivityAction(action: string): boolean {
	return action.startsWith(ACTIVITY_ACTION_PREFIX);
}

const AUDIT_ACTION_SET: ReadonlySet<string> = new Set([
	...AUDIT_ACTIONS,
	...ERROR_ACTIONS,
]);

/**
 * Closed set of action categories. Derived deterministically from the
 * leading dot-segment of each action key in `AUDIT_ACTIONS` plus the
 * `error` namespace populated by the error-capture middleware (D16).
 */
export const AUDIT_CATEGORIES = [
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
	// Machine-derived long-tail activity. Kept as its own category so the
	// viewer can separate curated security events from everyday activity —
	// a curated ledger is useless if the long tail buries it.
	ACTIVITY_CATEGORY,
] as const;

export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export type AuditSeverityLevel = "info" | "warning" | "error" | "critical";
export type AuditOutcome = "success" | "failure";
export type AuditActorType = "user" | "system" | "api_key" | "agent";

// ============================================================================
// Input shape
// ============================================================================

export interface AuditActor {
	type: AuditActorType;
	userId?: string | null;
	emailSnapshot?: string | null;
	nameSnapshot?: string | null;
	impersonatedById?: string | null;
}

export interface AuditResource {
	type: string;
	id?: string | null;
	name?: string | null;
}

export interface RecordAuditInput {
	/** Action key, must be a member of `AUDIT_ACTIONS`. */
	action: AuditAction | string;
	/** Optional — when omitted, derived from `action.split(".")[0]`. */
	category?: AuditCategory | string;
	/** Defaults to "info". */
	severity?: AuditSeverityLevel;
	/** Defaults to "success". */
	outcome?: AuditOutcome;
	actor: AuditActor;
	organizationId?: string | null;
	resource?: AuditResource;
	projectId?: string | null;
	metadata?: Record<string, unknown> | null;
	ipAddress?: string | null;
	userAgent?: string | null;
	requestId?: string | null;
	sessionId?: string | null;
	/**
	 * End-to-end correlation identifier. Persisted into
	 * `metadata.correlationId` rather than a dedicated column — OTEL
	 * convention places trace identity in attributes, not schema fields,
	 * and avoiding a migration keeps this addition backward-compatible.
	 * Callers SHOULD prefer reading from `getCorrelationIdFromContext()`
	 * (AsyncLocalStorage) so deeply-nested writers do not have to thread
	 * the id through every helper.
	 */
	correlationId?: string | null;
	/**
	 * Procedure latency in milliseconds. Populated by the
	 * `auditTimingMiddleware` for request-scoped emissions. Null/undefined
	 * for non-request emissions (Temporal activities, retention purges).
	 */
	durationMs?: number | null;
}

// ============================================================================
// Sensitive-key redactor (D15)
// ============================================================================

export { redactSensitiveKeys } from "@repo/utils/sensitive-keys";

// ============================================================================
// Row builder
// ============================================================================

/**
 * Resolve the row payload from a `RecordAuditInput`. Centralised so the
 * fire-and-forget and transactional helpers agree on every default.
 *
 * Responsibilities:
 *  1. Validate `action` against the closed taxonomy. Unknown keys still
 *     persist (we never lose an audit event) but emit a warning log so
 *     the typo is observable.
 *  2. Derive `category` from the action prefix when the caller did not
 *     specify one.
 *  3. Run `metadata` through `redactSensitiveKeys`.
 *  4. Default `severity: "info"` and `outcome: "success"`.
 *  5. Snapshot the actor's email/name into the row from the actor
 *     argument (callers are expected to read User.email/name at write
 *     time and pass them in — see D11).
 */
function buildAuditRow(input: RecordAuditInput): Prisma.AuditLogCreateInput {
	if (
		!AUDIT_ACTION_SET.has(input.action) &&
		!isActivityAction(input.action)
	) {
		logger.warn(
			{
				event: "audit.unknown_action",
				action: input.action,
			},
			"Audit action is outside the closed taxonomy",
		);
	}

	const category = input.category ?? deriveCategoryFromAction(input.action);
	const severity = input.severity ?? "info";
	const outcome = input.outcome ?? "success";

	// Fold correlationId into metadata so it's queryable from the viewer
	// without a schema migration. The redactor sees the merged object, but
	// "correlationid" is not on the SENSITIVE_KEY_SUBSTRINGS denylist (it's
	// non-secret tracing data, intentionally non-redacted).
	const mergedMetadata: Record<string, unknown> | null = input.correlationId
		? { ...(input.metadata ?? {}), correlationId: input.correlationId }
		: (input.metadata ?? null);
	const metadata =
		mergedMetadata !== null
			? (redactSensitiveKeys(mergedMetadata) as Prisma.InputJsonValue)
			: undefined;

	const data: Prisma.AuditLogCreateInput = {
		actorType: input.actor.type,
		actorEmailSnapshot: input.actor.emailSnapshot ?? null,
		actorNameSnapshot: input.actor.nameSnapshot ?? null,
		impersonatedById: input.actor.impersonatedById ?? null,
		action: input.action,
		category,
		severity,
		outcome,
		resourceType: input.resource?.type ?? null,
		resourceId: input.resource?.id ?? null,
		resourceName: input.resource?.name ?? null,
		ipAddress: input.ipAddress ?? null,
		userAgent: input.userAgent ?? null,
		requestId: input.requestId ?? null,
		sessionId: input.sessionId ?? null,
		durationMs:
			typeof input.durationMs === "number" &&
			Number.isFinite(input.durationMs) &&
			input.durationMs >= 0
				? Math.round(input.durationMs)
				: null,
	};

	if (metadata !== undefined) {
		data.metadata = metadata;
	}

	// FK back-relations: only attach the relation when an id is present so
	// the row's FK columns stay nullable in personal/system contexts.
	if (input.actor.userId) {
		data.user = { connect: { id: input.actor.userId } };
	}
	if (input.organizationId) {
		data.organization = { connect: { id: input.organizationId } };
	}
	if (input.projectId) {
		data.project = { connect: { id: input.projectId } };
	}

	return data;
}

function deriveCategoryFromAction(action: string): string {
	const prefix = action.split(".")[0];
	return prefix && prefix.length > 0 ? prefix : "audit";
}

// ============================================================================
// Observability counters (gap-friendly)
// ============================================================================

/**
 * Counter contract — implemented by `@repo/observability/lib/metrics.ts`
 * via the `auditWriteFailures` / `auditWritesTotal` Prometheus counters.
 * We import lazily through a no-op fallback so the database package can
 * stay free of an observability dependency at module load. Wiring is
 * completed by the API package's bootstrap (see `wireAuditObservability`
 * in `@repo/api/lib/audit`) before any real audit row is written; tests
 * can override via `__setAuditCountersForTest`.
 */
type AuditCounters = {
	incFailure: (action: string, category: string) => void;
	incWrite: (action: string, category: string, outcome: string) => void;
};

const noopCounters: AuditCounters = {
	incFailure: () => undefined,
	incWrite: () => undefined,
};

let auditCounters: AuditCounters = noopCounters;

/**
 * Wire real Prometheus counters from `@repo/observability`. Called once
 * at API/Temporal startup so the database package does not need a hard
 * dependency on the observability package. Safe to call multiple times.
 */
export function setAuditCounters(counters: AuditCounters): void {
	auditCounters = counters;
}

/** Test-only helper to replace or restore the counters. */
export function __setAuditCountersForTest(
	counters: AuditCounters | null,
): void {
	auditCounters = counters ?? noopCounters;
}

/**
 * Receives each fire-and-forget audit write, already guarded by the failure
 * handler. A serverless host freezes the function once the response is sent,
 * so a bare `void` write is suspended mid-query and fails minutes later on a
 * dead connection. The API bootstrap installs a scheduler that extends the
 * request's lifetime until the write settles. Long-lived processes (Temporal)
 * keep the default, where the already-running promise simply completes.
 */
type AuditWriteScheduler = (write: Promise<void>) => void;

const detachedAuditWrite: AuditWriteScheduler = () => undefined;

let scheduleAuditWrite: AuditWriteScheduler = detachedAuditWrite;

export function setAuditWriteScheduler(
	scheduler: AuditWriteScheduler | null,
): void {
	scheduleAuditWrite = scheduler ?? detachedAuditWrite;
}

// ============================================================================
// Legacy-event mapping (fallback path)
// ============================================================================

/**
 * Collapse a new dot-action key onto the legacy SCREAMING_SNAKE
 * `AuditEventType` set so the stdout/webhook fallback at
 * `@repo/logs/audit-logger.ts` still has a structurally valid event to
 * emit when DB writes fail. Unknown actions fall back to `DATA_CREATE`.
 */
export function mapToLegacyEventType(action: string): AuditEventType {
	switch (action) {
		case "auth.login.success":
			return "AUTH_LOGIN_SUCCESS";
		case "auth.login.failure":
			return "AUTH_LOGIN_FAILED";
		case "auth.logout":
			return "AUTH_LOGOUT";
		case "auth.mfa.enabled":
			return "AUTH_MFA_ENABLED";
		case "auth.mfa.disabled":
			return "AUTH_MFA_DISABLED";
		case "auth.password.changed":
			return "AUTH_PASSWORD_CHANGED";
		case "auth.impersonation.started":
		case "auth.impersonation.ended":
			return "ADMIN_USER_SUSPENDED";
		case "org.api_key.created":
		case "account.api_key.created":
			return "AUTH_API_KEY_CREATED";
		case "org.api_key.revoked":
		case "account.api_key.revoked":
			return "AUTH_API_KEY_REVOKED";
		case "org.api_key.rotated":
		case "account.api_key.rotated":
			return "AUTH_API_KEY_CREATED";
		case "audit.api_request":
			return "DATA_READ";
		case "org.member.invited":
		case "time.access_requested":
		case "time.access_approved":
		case "time.access_denied":
		case "time.access_revoked":
		case "org.member.role_changed":
		case "org.member.removed":
		case "org.member.left":
			return "AUTHZ_ROLE_CHANGED";
		case "org.integration.connected":
		case "org.credential.created":
		case "account.credential.created":
			return "ADMIN_INTEGRATION_ADDED";
		case "org.integration.disconnected":
		case "account.integration.disconnected":
		case "org.credential.deleted":
		case "account.credential.deleted":
			return "ADMIN_INTEGRATION_REMOVED";
		case "org.ai_provider.deleted":
		case "account.ai_provider.deleted":
		case "org.chatgpt_plan.account_disconnected":
			return "DATA_DELETE";
		case "org.chatgpt_plan.account_updated":
		case "org.chatgpt_plan.policy_changed":
		case "org.chatgpt_plan.fallback_model_changed":
		case "org.ai_provider.updated":
		case "org.ai_provider.default_changed":
		case "org.ai_provider.embedding_changed":
		case "org.ai_provider.enabled_providers_changed":
		case "account.ai_provider.updated":
		case "account.ai_provider.default_changed":
		case "account.ai_provider.embedding_changed":
		case "account.ai_provider.enabled_providers_changed":
		case "account.integration.config_updated":
		case "org.credential.updated":
		case "org.credential.shared":
		case "org.credential.unshared":
		case "account.credential.updated":
			return "DATA_UPDATE";
		case "audit.viewed":
		case "userActivity.viewed":
			return "DATA_READ";
		case "audit.exported":
		case "time.report_exported":
			return "DATA_EXPORT";
		case "audit.retention.purged":
			return "DATA_DELETE";
		case "time.query_deleted":
		case "org.deleted":
		case "org.purged":
		case "project.deleted":
		case "story.deleted":
			return "DATA_DELETE";
		case "time.query_favorite_changed":
		case "org.restored":
		case "org.updated":
		case "org.settings.updated":
		case "project.updated":
		case "project.overview.refresh_mode_changed":
		case "story.updated":
		case "story.status_changed":
		case "story.pm_pushed":
		case "story.pm_status_synced":
		case "story.reprioritized":
		case "org.integration.config_updated":
			return "DATA_UPDATE";
		case "project.archived":
			return "DATA_UPDATE";
		default:
			return "DATA_CREATE";
	}
}

function severityToLegacy(severity: AuditSeverityLevel): AuditSeverity {
	return severity;
}

// ============================================================================
// Failure handler (§7.2)
// ============================================================================

/**
 * Centralised handler for failed audit writes. Three actions per spec:
 *
 *  1. Structured `logger.error` with `event: "audit.write_failed"` so
 *     operators see the failure on stdout / in their log aggregator.
 *  2. Increment `fabric_audit_write_failures_total{action, category}` so
 *     dashboards can alert on a sustained increase.
 *  3. Fall back to the existing `@repo/logs/audit-logger.ts` (stdout +
 *     optional webhook) so the event itself is not lost even when the DB
 *     is unavailable. This is an emergency fallback, not a permanent
 *     dual-write — Phase 2 unifies the two paths.
 *
 * Exported for tests; production callers should NOT invoke directly.
 */
export function onAuditWriteFailure(
	input: RecordAuditInput,
	err: unknown,
): void {
	const action = input.action;
	const category =
		input.category ?? deriveCategoryFromAction(input.action) ?? "audit";

	const errorName =
		err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(err.name)
			? err.name
			: "UnknownError";
	const errorCode =
		err &&
		typeof err === "object" &&
		"code" in err &&
		typeof err.code === "string" &&
		/^[A-Z0-9_]{1,64}$/.test(err.code)
			? err.code
			: "UNKNOWN";
	// Prisma messages can contain query text, credentials and arbitrary values.
	// A bounded classification preserves the diagnostic without echoing the DB.
	const errorMessage =
		errorCode === "P2003"
			? "Audit foreign key constraint failed"
			: "Audit persistence failed";
	// Surface correlationId on every failure so operators can trace which
	// request the write attempt belongs to. Prefer the explicit input
	// (set by `recordAuditFromRequest`) over the AsyncLocalStorage fallback;
	// the explicit value is what landed (or would have landed) on the row.
	const correlationId =
		input.correlationId ?? getCorrelationIdFromContext() ?? null;

	logger.error(
		{
			event: "audit.write_failed",
			action,
			category,
			actorType: input.actor.type,
			correlationId,
			errorName,
			errorCode,
			errorMessage,
		},
		"Audit write failed",
	);

	auditCounters.incFailure(action, category);

	// Fire-and-forget the fallback emit; logAuditEvent itself never throws
	// but its internal transport sends can. We swallow any rejection so
	// the failure handler cannot itself become a failure source.
	void logAuditEvent(
		mapToLegacyEventType(action),
		`audit.write_failed: ${action}`,
		severityToLegacy(input.severity ?? "warning"),
		{
			userId:
				input.actor.type === "user" && input.actor.userId
					? input.actor.userId
					: undefined,
			organizationId: input.organizationId ?? undefined,
			resourceType: input.resource?.type,
			resourceId: input.resource?.id ?? undefined,
			clientIp: input.ipAddress ?? undefined,
			userAgent: input.userAgent ?? undefined,
		},
	).catch(() => undefined);
}

// ============================================================================
// Public helpers
// ============================================================================

/**
 * Fire-and-forget audit write. Returns `void` synchronously and never
 * throws — failures are routed to `onAuditWriteFailure` (structured log,
 * counter, stdout fallback). The default for API procedure callsites and
 * Temporal activities that don't need transactional parity with the
 * originating action.
 */
export function recordAudit(input: RecordAuditInput): void {
	scheduleAuditWrite(
		writeAuditRow(input).catch((err) => onAuditWriteFailure(input, err)),
	);
}

/**
 * Durable audit write. Awaits the insert (in its own transaction) and
 * PROPAGATES failures instead of routing them to the fire-and-forget failure
 * handler. Use when the row must be COMMITTED before a subsequent related
 * mutation — the canonical case is the `org.deleted` row written in
 * `beforeDeleteOrganization`: awaiting it there guarantees the row lands
 * BEFORE the organization-delete cascade, after which
 * `AuditLog.organizationId`'s ON DELETE SET NULL preserves it (a
 * fire-and-forget `recordAudit` races the cascade and can lose the row when
 * the delete's FK teardown wins). The caller decides whether a failure should
 * abort the operation or merely be logged.
 */
export async function recordAuditDurable(
	input: RecordAuditInput,
): Promise<void> {
	await writeAuditRow(input);
}

/**
 * Fill in the owning organization from the project when a caller omitted it.
 *
 * The organization audit log filters STRICTLY on `organizationId`, so a
 * project-scoped row written without one is persisted and then unreachable from
 * the surface that exists to read it. That is not hypothetical: every QA event —
 * a test run dispatched, a credential changed, a CI run triggered — was written
 * that way and invisible in the org log until each call site was found and fixed
 * individually. Deriving it here closes the class instead of the instances, so a
 * new project-scoped caller cannot reintroduce it.
 *
 * Derives ONLY when the field is absent. An explicit `null` is a caller SAYING
 * "personal context" — `audit-error-middleware.ts` returns exactly that to
 * distinguish it from "the input does not carry the field" — and overriding it
 * would move a row into an organization its author deliberately kept out of.
 * Omission is the only unambiguous "I don't know".
 *
 * A personal-context project has no organization, so this returns null for it
 * anyway: the correct value, not a fallback.
 */
async function resolveAuditOrganizationId(
	input: RecordAuditInput,
	client: Prisma.TransactionClient = db,
): Promise<string | null | undefined> {
	if (input.organizationId !== undefined || !input.projectId) {
		return input.organizationId;
	}
	try {
		const project = await client.project.findUnique({
			where: { id: input.projectId },
			select: { organizationId: true },
		});
		return project?.organizationId ?? null;
	} catch (err) {
		// An audit row with a null organization is bad; losing the row, or
		// failing the mutation it was auditing, is worse. Report and carry on
		// with whatever the caller gave us.
		logger.warn(
			{
				event: "audit.organization_derivation_failed",
				action: input.action,
				projectId: input.projectId,
				err: {
					message: err instanceof Error ? err.message : String(err),
				},
			},
			"Could not derive the audit row's organization from its project",
		);
		return input.organizationId;
	}
}

async function writeAuditRow(input: RecordAuditInput): Promise<void> {
	const organizationId = await resolveAuditOrganizationId(input);
	const data = buildAuditRow({ ...input, organizationId });
	await db.auditLog.create({ data });
	auditCounters.incWrite(
		input.action,
		input.category ?? deriveCategoryFromAction(input.action),
		input.outcome ?? "success",
	);
}

/**
 * Transactional audit write. Awaits the insert inside the caller's
 * transaction so the audit row commits or rolls back with the
 * originating action. Errors propagate — the caller can choose to
 * abandon the transaction (canonical use: a security-critical mutation
 * that must NOT happen if the audit row cannot be persisted).
 *
 * Note: `AuditLog.organizationId` is ON DELETE SET NULL (not cascade) as of
 * migration 20260702130000_audit_log_worm_tamper_evidence, so an `org.deleted`
 * row now SURVIVES the organization delete — the FK is nulled and the
 * actor/resource/metadata snapshots retain the org identity. The
 * `beforeDeleteOrganization` hook records it with `recordAuditDurable` (which
 * awaits the commit before the delete proceeds); this transactional form
 * remains available for callers that must commit an audit row atomically with
 * a security-critical mutation inside their own transaction.
 */
export async function recordAuditTx(
	tx: Prisma.TransactionClient,
	input: RecordAuditInput,
): Promise<void> {
	// Read the project through the caller's transaction, not a fresh connection:
	// a project created earlier in this same transaction is invisible outside it,
	// and an audit row for it must not lose its organization.
	const organizationId = await resolveAuditOrganizationId(input, tx);
	const data = buildAuditRow({ ...input, organizationId });
	await tx.auditLog.create({ data });
	auditCounters.incWrite(
		input.action,
		input.category ?? deriveCategoryFromAction(input.action),
		input.outcome ?? "success",
	);
}

const PLATFORM_ARGUMENT_REFUSAL_WINDOW_MS = 60_000;

type PlatformArgumentRefusalAudit = RecordAuditInput & {
	action: "mcp.tool.argument_type_denied";
	organizationId: string | null;
	actor: AuditActor & { userId: string };
	metadata: { toolName: string; argumentPath: string };
};

/** Record a refusal for a caller, tool and schema path within a short window. */
export async function recordAuditForPlatformArgumentRefusal(
	input: PlatformArgumentRefusalAudit,
): Promise<void> {
	const {
		action,
		organizationId,
		actor: { userId },
		metadata: { toolName, argumentPath },
	} = input;
	const lockKey = JSON.stringify([
		action,
		organizationId,
		userId,
		toolName,
		argumentPath,
	]);

	await db.$transaction(
		async (tx) => {
			const [{ acquired }] = await tx.$queryRaw<
				{ acquired: boolean }[]
			>`SELECT pg_try_advisory_xact_lock(hashtextextended(${lockKey}, 0)) AS acquired`;
			if (!acquired) {
				return;
			}
			const recent = await tx.auditLog.findFirst({
				where: {
					action,
					organizationId,
					userId,
					createdAt: {
						gte: new Date(
							Date.now() - PLATFORM_ARGUMENT_REFUSAL_WINDOW_MS,
						),
					},
					AND: [
						{ metadata: { path: ["toolName"], equals: toolName } },
						{
							metadata: {
								path: ["argumentPath"],
								equals: argumentPath,
							},
						},
					],
				},
				select: { id: true },
			});
			if (!recent) {
				await recordAuditTx(tx, input);
			}
		},
		{ isolationLevel: "ReadCommitted" },
	);
}

// ============================================================================
// Read API: filter / cursor / list / export (Task 2.3, 2.4)
// ============================================================================

/**
 * Shape of a returned `AuditLog` row. We intentionally avoid coupling the
 * API layer to the raw Prisma type so that the SELECT projection can stay
 * stable even if columns are added or renamed downstream.
 */
export interface AuditLogRow {
	id: string;
	organizationId: string | null;
	userId: string | null;
	actorType: string;
	actorEmailSnapshot: string | null;
	actorNameSnapshot: string | null;
	impersonatedById: string | null;
	action: string;
	category: string;
	severity: string;
	outcome: string;
	resourceType: string | null;
	resourceId: string | null;
	resourceName: string | null;
	projectId: string | null;
	ipAddress: string | null;
	userAgent: string | null;
	requestId: string | null;
	sessionId: string | null;
	metadata: unknown;
	/**
	 * Procedure latency in milliseconds. Populated by the
	 * `auditTimingMiddleware` for request-scoped emissions; null for rows
	 * written outside the request boundary (e.g., retention activities).
	 */
	durationMs: number | null;
	createdAt: Date;
}

/**
 * Filter shape shared by `listAuditLog` and `exportAuditLog`. Every field
 * is optional; an empty filter means "all rows visible to the current
 * tenant scope". The tenant scope itself (organizationId / userId) is
 * passed separately because the deployment-admin bypass changes who can
 * resolve which scope.
 */
export interface AuditLogFilter {
	actions?: string[];
	categories?: string[];
	actorIds?: string[];
	/**
	 * Filter to actor type buckets (`user`, `api_key`, `system`, `agent`).
	 * Allows operators to scope to API-key traffic or system writes without
	 * picking individual members.
	 */
	actorTypes?: string[];
	projectId?: string | null;
	severities?: string[];
	outcomes?: string[];
	dateFrom?: Date;
	dateTo?: Date;
	/**
	 * Exact-match filter on `metadata.correlationId`. Used by the viewer to
	 * pull every row participating in a single request flow.
	 */
	correlationId?: string;
	/**
	 * Case-insensitive substring match on `ipAddress`.
	 */
	ipAddressContains?: string;
	/**
	 * Case-insensitive substring match across the human-readable columns
	 * (`resourceName`, `actorNameSnapshot`, `actorEmailSnapshot`). Backs the
	 * history viewer's free-text search box.
	 */
	search?: string;
	/**
	 * User ids whose name/email matched the viewer's `search` term. ORed into
	 * the search clause so AI-attributed rows (whose actor snapshot is
	 * "Fabric AI") still surface when searching for the human who triggered
	 * them — keeping search consistent with the displayed attribution.
	 */
	searchUserIds?: string[];
}

/**
 * Sort order applied by `listAuditLog`. Default `newest` keeps the
 * existing (createdAt DESC, id DESC) plan so the BTREE index continues
 * to back the dominant query shape.
 */
export type AuditLogSort = "newest" | "oldest" | "severity_desc";

/**
 * Tenant scope for a list/export call. `organizationId` non-null selects
 * the org viewer; `organizationId === null` selects personal context and
 * also requires `userId` so we can constrain the query to that user.
 */
export interface AuditLogScope {
	organizationId: string | null;
	userId?: string | null;
}

const MAX_LIST_LIMIT = 200;
const DEFAULT_LIST_LIMIT = 50;
/**
 * Hard cap on export rows per D7. Beyond this the procedure rejects so
 * an operator can refine filters; v1 does not stream async export jobs.
 */
export const AUDIT_EXPORT_ROW_CAP = 50_000;

/**
 * Cursor payload — opaque to the client but a structured shape on the
 * server. Encoded as base64 of JSON `{ createdAt: ISO, id: string }` so
 * the (createdAt, id) page-tuple is round-trippable without ambiguity
 * when two rows share a millisecond timestamp.
 */
interface AuditLogCursorPayload {
	createdAt: string;
	id: string;
}

export function encodeAuditLogCursor(payload: {
	createdAt: Date;
	id: string;
}): string {
	const json = JSON.stringify({
		createdAt: payload.createdAt.toISOString(),
		id: payload.id,
	});
	return Buffer.from(json, "utf8").toString("base64");
}

/**
 * Decode an opaque cursor produced by `encodeAuditLogCursor`. Returns
 * null when the cursor is malformed so the caller can throw `BAD_REQUEST`
 * without us having to import `@orpc/server` from the database package.
 */
export function decodeAuditLogCursor(
	raw: string,
): AuditLogCursorPayload | null {
	try {
		const json = Buffer.from(raw, "base64").toString("utf8");
		const parsed = JSON.parse(json) as unknown;
		if (
			parsed === null ||
			typeof parsed !== "object" ||
			Array.isArray(parsed)
		) {
			return null;
		}
		const candidate = parsed as Record<string, unknown>;
		if (
			typeof candidate.createdAt !== "string" ||
			typeof candidate.id !== "string"
		) {
			return null;
		}
		const parsedDate = new Date(candidate.createdAt);
		if (Number.isNaN(parsedDate.getTime())) {
			return null;
		}
		return {
			createdAt: candidate.createdAt,
			id: candidate.id,
		};
	} catch {
		return null;
	}
}

/**
 * Compose the WHERE clause shared by list and count queries. Tenant
 * scoping is REQUIRED here — never call without a scope.
 *
 * The XOR pattern from AGENTS.md is enforced by the caller passing the
 * resolved scope; in personal context, `organizationId` is `null` AND
 * `userId` is set so the helper anchors the result on the caller's user
 * id.
 */
function buildAuditWhere(
	scope: AuditLogScope,
	filter: AuditLogFilter,
): Prisma.AuditLogWhereInput {
	const where: Prisma.AuditLogWhereInput = {};

	if (scope.organizationId) {
		where.organizationId = scope.organizationId;
	} else {
		// Personal context — XOR per D14. Requires userId so we cannot leak
		// rows from another user's personal context.
		where.organizationId = null;
		if (scope.userId) {
			where.userId = scope.userId;
		}
	}

	if (filter.actions && filter.actions.length > 0) {
		where.action = { in: filter.actions };
	}
	if (filter.categories && filter.categories.length > 0) {
		where.category = { in: filter.categories };
	}
	if (filter.actorIds && filter.actorIds.length > 0) {
		// SECURITY (SOC 2 CC7.2): actor filtering is only valid in ORG context,
		// where `where.organizationId` isolates the tenant. In personal context
		// the where is anchored to the caller's own `userId` above; overwriting
		// it with attacker-supplied actorIds would expose another user's
		// personal audit trail. In personal context the caller is the only
		// actor, so narrowing by actorIds is redundant anyway.
		if (scope.organizationId) {
			where.userId = { in: filter.actorIds };
		}
	}
	if (filter.actorTypes && filter.actorTypes.length > 0) {
		where.actorType = { in: filter.actorTypes };
	}
	if (filter.projectId) {
		where.projectId = filter.projectId;
	}
	if (filter.severities && filter.severities.length > 0) {
		where.severity = { in: filter.severities };
	}
	if (filter.outcomes && filter.outcomes.length > 0) {
		where.outcome = { in: filter.outcomes };
	}
	if (filter.dateFrom || filter.dateTo) {
		where.createdAt = {};
		if (filter.dateFrom) {
			where.createdAt.gte = filter.dateFrom;
		}
		if (filter.dateTo) {
			where.createdAt.lt = filter.dateTo;
		}
	}

	if (filter.correlationId && filter.correlationId.length > 0) {
		// Prisma's JSON filtering reaches into the metadata object via the
		// `path` notation. Postgres' jsonb operators back this so the existing
		// btree indexes on metadata-less columns are unaffected; for high
		// volume this would benefit from a partial GIN index, deferred to
		// Phase 2 (see performance-notes.md).
		where.metadata = {
			path: ["correlationId"],
			equals: filter.correlationId,
		};
	}

	if (filter.ipAddressContains && filter.ipAddressContains.length > 0) {
		where.ipAddress = {
			contains: filter.ipAddressContains,
			mode: "insensitive",
		};
	}

	if (filter.search && filter.search.trim().length > 0) {
		// Case-insensitive substring across the human-readable columns so the
		// history viewer's search box can match a ticket title or an actor.
		// `searchUserIds` (resolved by the caller from the same term) lets an
		// AI-attributed row surface when searching for the human who triggered
		// it, even though its actor snapshot reads "Fabric AI".
		const term = filter.search.trim();
		const searchOr: Prisma.AuditLogWhereInput[] = [
			{ resourceName: { contains: term, mode: "insensitive" } },
			{ actorNameSnapshot: { contains: term, mode: "insensitive" } },
			{ actorEmailSnapshot: { contains: term, mode: "insensitive" } },
		];
		if (filter.searchUserIds && filter.searchUserIds.length > 0) {
			searchOr.push({ userId: { in: filter.searchUserIds } });
		}
		// Push into `where.AND` (not top-level `where.OR`) so it composes
		// safely with the keyset cursor clause that `applyCursorToWhere` also
		// appends to `where.AND`.
		const searchClause: Prisma.AuditLogWhereInput = { OR: searchOr };
		where.AND = where.AND
			? Array.isArray(where.AND)
				? [...where.AND, searchClause]
				: [where.AND, searchClause]
			: [searchClause];
	}

	return where;
}

/**
 * Compose an `OR` clause that implements "(createdAt, id) < cursor" (or
 * `>` for ascending sort) with Prisma's strict-typed where shape.
 * Required because Prisma does not support tuple comparisons in `where`
 * directly; the cursor is applied as a strict less-than/greater-than on
 * `createdAt`, OR equal `createdAt` AND `id` less-than/greater-than. This
 * keeps tie-breaks at the millisecond level deterministic.
 */
function applyCursorToWhere(
	where: Prisma.AuditLogWhereInput,
	cursor: AuditLogCursorPayload,
	direction: "desc" | "asc" = "desc",
): Prisma.AuditLogWhereInput {
	const cursorDate = new Date(cursor.createdAt);
	const cursorClause: Prisma.AuditLogWhereInput =
		direction === "asc"
			? {
					OR: [
						{ createdAt: { gt: cursorDate } },
						{
							AND: [
								{ createdAt: cursorDate },
								{ id: { gt: cursor.id } },
							],
						},
					],
				}
			: {
					OR: [
						{ createdAt: { lt: cursorDate } },
						{
							AND: [
								{ createdAt: cursorDate },
								{ id: { lt: cursor.id } },
							],
						},
					],
				};
	// AND together whatever filter the user passed and the cursor.
	if (!where.AND) {
		return { ...where, AND: [cursorClause] };
	}
	const existing = Array.isArray(where.AND) ? where.AND : [where.AND];
	return { ...where, AND: [...existing, cursorClause] };
}

/**
 * Map a sort enum to a Prisma `orderBy` clause. `newest`/`oldest`
 * compose directly on (createdAt, id); `severity_desc` is implemented
 * via the BTREE-backed (createdAt, id) order with a post-fetch re-rank
 * by `SEVERITY_RANK` so the cursor encoding (`createdAt`,`id`) keeps
 * the cursor stable across pages.
 */
function buildAuditOrderBy(
	sort: AuditLogSort,
): Prisma.AuditLogOrderByWithRelationInput[] {
	if (sort === "oldest") {
		return [{ createdAt: "asc" }, { id: "asc" }];
	}
	// severity_desc and newest both fetch newest-first; severity_desc
	// re-ranks the page in JS by severity bucket (critical > error >
	// warning > info) before returning.
	return [{ createdAt: "desc" }, { id: "desc" }];
}

/**
 * Numerical rank for the severity string. Higher rank = more severe.
 * Used by the `severity_desc` sort to reorder the in-memory page after
 * the DB fetch.
 */
const SEVERITY_RANK: Record<string, number> = {
	critical: 4,
	error: 3,
	warning: 2,
	info: 1,
};

function rerankBySeverity(rows: AuditLogRow[]): AuditLogRow[] {
	return [...rows].sort((a, b) => {
		const ra = SEVERITY_RANK[a.severity] ?? 0;
		const rb = SEVERITY_RANK[b.severity] ?? 0;
		if (ra !== rb) {
			return rb - ra;
		}
		// Tie-break on createdAt DESC, then id DESC so identical severities
		// keep the chronological-newest order.
		const ta = a.createdAt.getTime();
		const tb = b.createdAt.getTime();
		if (ta !== tb) {
			return tb - ta;
		}
		return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
	});
}

/**
 * Read a page of audit-log rows. Default order is `createdAt DESC, id
 * DESC`. The returned `nextCursor` is opaque and can be passed back as
 * `input.cursor` to the next call to continue paginating.
 *
 * `totalCount` is populated ONLY when `cursor` is unset (initial query)
 * so the client export button can show a confirm dialog above 5k rows.
 * Subsequent pages skip the count query for performance.
 *
 * Sort:
 *  - `newest` (default): `(createdAt DESC, id DESC)` — direct index hit.
 *  - `oldest`:           `(createdAt ASC, id ASC)`  — index still used.
 *  - `severity_desc`:    fetches the page newest-first then reorders the
 *                        in-memory page by severity rank. The cursor is
 *                        still keyed off `(createdAt, id)` so subsequent
 *                        pages remain stable.
 */
export async function listAuditLog(args: {
	scope: AuditLogScope;
	filter: AuditLogFilter;
	cursor: string | null;
	limit: number;
	sort?: AuditLogSort;
}): Promise<{
	items: AuditLogRow[];
	nextCursor: string | null;
	totalCount?: number;
}> {
	const limit = Math.min(
		Math.max(1, args.limit || DEFAULT_LIST_LIMIT),
		MAX_LIST_LIMIT,
	);
	const sort: AuditLogSort = args.sort ?? "newest";

	const baseWhere = buildAuditWhere(args.scope, args.filter);

	let where = baseWhere;
	if (args.cursor) {
		const decoded = decodeAuditLogCursor(args.cursor);
		if (!decoded) {
			throw new Error("Invalid cursor");
		}
		where = applyCursorToWhere(
			baseWhere,
			decoded,
			sort === "oldest" ? "asc" : "desc",
		);
	}

	const orderBy = buildAuditOrderBy(sort);

	// Fetch limit+1 so we know whether another page exists without an
	// extra count query.
	const rows = await db.auditLog.findMany({
		where,
		orderBy,
		take: limit + 1,
	});

	const hasMore = rows.length > limit;
	const dbRows = (hasMore ? rows.slice(0, limit) : rows) as AuditLogRow[];

	// For severity_desc we re-rank the visible page in memory. The cursor
	// encoded below still uses the DB-order's last row so subsequent
	// pages remain index-backed.
	const items = sort === "severity_desc" ? rerankBySeverity(dbRows) : dbRows;
	const lastDbRow = dbRows.at(-1);

	const nextCursor =
		hasMore && lastDbRow
			? encodeAuditLogCursor({
					createdAt: lastDbRow.createdAt,
					id: lastDbRow.id,
				})
			: null;

	const result: {
		items: AuditLogRow[];
		nextCursor: string | null;
		totalCount?: number;
	} = { items, nextCursor };

	if (!args.cursor) {
		result.totalCount = await db.auditLog.count({ where: baseWhere });
	}

	return result;
}

/**
 * Count audit-log rows matching a scope+filter. Used by the export
 * procedure to enforce the 50k cap before streaming a file.
 */
export async function countAuditLog(args: {
	scope: AuditLogScope;
	filter: AuditLogFilter;
}): Promise<number> {
	const where = buildAuditWhere(args.scope, args.filter);
	return await db.auditLog.count({ where });
}

/**
 * Fetch all rows matching a scope+filter, ordered ASC by `createdAt`,
 * for export. Caller MUST call `countAuditLog` first and reject when
 * the count exceeds `AUDIT_EXPORT_ROW_CAP`. Returning ASC so analysts
 * reading the file top-to-bottom see oldest→newest.
 */
export async function fetchAuditLogForExport(args: {
	scope: AuditLogScope;
	filter: AuditLogFilter;
}): Promise<AuditLogRow[]> {
	const where = buildAuditWhere(args.scope, args.filter);
	const rows = await db.auditLog.findMany({
		where,
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
	});
	return rows as AuditLogRow[];
}

/** Default page size for the read-only decision-overrides list. */
const DECISION_OVERRIDE_LIST_LIMIT = 100;

/**
 * List the immutable `decision.override_accepted` rows for a single project,
 * newest-first. A thin wrapper over `listAuditLog` so the read-only Overrides
 * view in the Decisions tab reuses the same scope-aware WHERE (XOR tenant
 * isolation) and index plan instead of issuing its own query. Returns just the
 * rows (no pagination) — the view shows the most recent overrides, capped.
 */
export async function listDecisionOverrideAuditRows(args: {
	scope: AuditLogScope;
	projectId: string;
	limit?: number;
}): Promise<AuditLogRow[]> {
	const { items } = await listAuditLog({
		scope: args.scope,
		filter: {
			projectId: args.projectId,
			actions: ["decision.override_accepted"],
		},
		cursor: null,
		limit: args.limit ?? DECISION_OVERRIDE_LIST_LIMIT,
	});
	return items;
}

export interface AuditLogStatsResult {
	eventsToday: number;
	failuresToday: number;
	uniqueActorsToday: number;
	lastEventAt: Date | null;
	/**
	 * Most-frequent action key in today's window, with its count. Null
	 * when there are no events today.
	 */
	topAction: { action: string; count: number } | null;
	/**
	 * Hourly event counts for the rolling 24-hour window, oldest first
	 * (24 entries). Empty hours are zero.
	 */
	hourlyVolume: number[];
	/**
	 * Distinct sessionIds today — proxy for "active sessions across the
	 * tenant". Null-safe: rows without a session (REST API, system) are
	 * excluded.
	 */
	sessionsToday: number;
	/**
	 * Average procedure latency in milliseconds across the requested
	 * window (v2 item 5). NULL when no rows in the window carry a
	 * `durationMs` value.
	 */
	averageLatencyMs: number | null;
	/**
	 * Bucketed average latency over the requested window. Bucket count
	 * matches the resolution implied by `latencyWindow`:
	 *   1h  → 12 buckets of  5 min each
	 *   6h  → 12 buckets of 30 min each
	 *   24h → 24 buckets of  1 hr  each (default)
	 *   7d  →  7 buckets of  1 day each
	 *
	 * Each entry is the mean `durationMs` of rows landing in that bucket,
	 * or 0 if the bucket is empty.
	 */
	latencySparkline: number[];
	/**
	 * The window the latency stats were computed over. Echoed back so the
	 * caller doesn't need to remember which value it sent.
	 */
	latencyWindow: AuditLatencyWindow;
}

/**
 * Supported latency windows for the stats strip's average-latency card.
 */
export type AuditLatencyWindow = "1h" | "6h" | "24h" | "7d";

function latencyWindowConfig(window: AuditLatencyWindow): {
	durationMs: number;
	bucketCount: number;
} {
	switch (window) {
		case "1h":
			return { durationMs: 60 * 60 * 1000, bucketCount: 12 };
		case "6h":
			return { durationMs: 6 * 60 * 60 * 1000, bucketCount: 12 };
		case "7d":
			return { durationMs: 7 * 24 * 60 * 60 * 1000, bucketCount: 7 };
		default:
			return { durationMs: 24 * 60 * 60 * 1000, bucketCount: 24 };
	}
}

/**
 * Aggregate counts for the stats strip above the viewer.
 *
 * Uses the same scope-aware WHERE the list/export helpers build so RLS +
 * XOR isolation are preserved. "Today" is anchored at server-side
 * midnight UTC; clients display the result in their local timezone via
 * `formatDistanceToNow` so the boundary feels consistent. Two queries
 * back this:
 *
 *   1. Three count() calls with merged AND filters for events, failures,
 *      and the distinct-actors count via `findMany({ distinct })`.
 *   2. One `findFirst` to pick up the most recent event timestamp across
 *      the full scope (NOT bounded to today, so the strip is still useful
 *      on quiet days).
 *
 * Distinct on `userId` is null-safe — `null` is one of the distinct
 * values returned for system events, which we exclude in the count.
 */
export async function aggregateAuditLogStats(args: {
	scope: AuditLogScope;
	/**
	 * Time window for the latency aggregation (v2 item 5). Defaults to
	 * "24h" so callers that haven't yet adopted the selector get a
	 * sensible default.
	 */
	latencyWindow?: AuditLatencyWindow;
}): Promise<AuditLogStatsResult> {
	const now = new Date();
	const startOfToday = new Date(
		Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
	);
	// Hourly volume covers the last 24 hours (rolling), bucketed by
	// UTC hour. We fetch the per-row createdAt so the in-app aggregation
	// stays portable across Postgres versions (no date_trunc usage).
	const startOfWindow = new Date(now.getTime() - 24 * 60 * 60 * 1000);
	const latencyWindow: AuditLatencyWindow = args.latencyWindow ?? "24h";
	const { durationMs: latencyWindowMs, bucketCount: latencyBucketCount } =
		latencyWindowConfig(latencyWindow);
	const startOfLatencyWindow = new Date(now.getTime() - latencyWindowMs);
	const scopeWhere = buildAuditWhere(args.scope, {});
	const todayWhere: Prisma.AuditLogWhereInput = {
		...scopeWhere,
		createdAt: { gte: startOfToday },
	};
	const last24hWhere: Prisma.AuditLogWhereInput = {
		...scopeWhere,
		createdAt: { gte: startOfWindow },
	};
	const latencyWhere: Prisma.AuditLogWhereInput = {
		...scopeWhere,
		createdAt: { gte: startOfLatencyWindow },
		durationMs: { not: null },
	};
	const failuresWhere: Prisma.AuditLogWhereInput = {
		...todayWhere,
		outcome: "failure",
	};

	const [
		eventsToday,
		failuresToday,
		actorRows,
		latest,
		topActionRows,
		last24Rows,
		latencyRows,
		sessionRows,
	] = await Promise.all([
		db.auditLog.count({ where: todayWhere }),
		db.auditLog.count({ where: failuresWhere }),
		db.auditLog.findMany({
			where: { ...todayWhere, userId: { not: null } },
			distinct: ["userId"],
			select: { userId: true },
		}),
		db.auditLog.findFirst({
			where: scopeWhere,
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			select: { createdAt: true },
		}),
		// Group by action; Prisma's `_count` runs as a Postgres aggregate.
		// Top action today is bounded by the today window so the strip's
		// label "Top action today" is correct.
		db.auditLog.groupBy({
			by: ["action"],
			where: todayWhere,
			_count: { action: true },
			orderBy: { _count: { action: "desc" } },
			take: 1,
		}),
		// Volume: createdAt only — we bucket in JS to keep the query plan
		// trivial. Cardinality is bounded by event volume × 24h, which is
		// well within the indexed range for any sane org.
		db.auditLog.findMany({
			where: last24hWhere,
			select: { createdAt: true },
		}),
		// Latency rows. We pull only `(createdAt, durationMs)` so the
		// per-row payload stays tiny and the existing
		// `audit_log_idx_org_created` index covers the read. Aggregation
		// happens in JS so the bucket math is identical across DB
		// engines and we don't need a Postgres date_trunc dependency.
		db.auditLog.findMany({
			where: latencyWhere,
			select: { createdAt: true, durationMs: true },
		}),
		// Sessions today: distinct sessionIds (excluding NULL — system
		// writes don't carry one).
		db.auditLog.findMany({
			where: { ...todayWhere, sessionId: { not: null } },
			distinct: ["sessionId"],
			select: { sessionId: true },
		}),
	]);

	const topActionEntry = topActionRows[0];
	const topAction = topActionEntry
		? {
				action: topActionEntry.action as string,
				count: (topActionEntry._count?.action ?? 0) as number,
			}
		: null;

	const hourlyVolume = Array.from({ length: 24 }, () => 0) as number[];
	const windowStart = startOfWindow.getTime();
	for (const row of last24Rows) {
		const offsetMs = row.createdAt.getTime() - windowStart;
		if (offsetMs < 0) {
			continue;
		}
		const hourIdx = Math.floor(offsetMs / (60 * 60 * 1000));
		const safeIdx = Math.min(23, Math.max(0, hourIdx));
		hourlyVolume[safeIdx] = (hourlyVolume[safeIdx] ?? 0) + 1;
	}

	// Latency aggregate + per-bucket mean.
	let latencyTotal = 0;
	let latencyCount = 0;
	const latencyBucketSum = Array.from(
		{ length: latencyBucketCount },
		() => 0,
	);
	const latencyBucketCountArr = Array.from(
		{ length: latencyBucketCount },
		() => 0,
	);
	const latencyWindowStart = startOfLatencyWindow.getTime();
	const bucketMs = latencyWindowMs / latencyBucketCount;
	for (const row of latencyRows) {
		const dur =
			typeof row.durationMs === "number" &&
			Number.isFinite(row.durationMs)
				? row.durationMs
				: null;
		if (dur === null || dur < 0) {
			continue;
		}
		const offsetMs = row.createdAt.getTime() - latencyWindowStart;
		if (offsetMs < 0) {
			continue;
		}
		const bIdx = Math.min(
			latencyBucketCount - 1,
			Math.max(0, Math.floor(offsetMs / bucketMs)),
		);
		latencyTotal += dur;
		latencyCount += 1;
		latencyBucketSum[bIdx] = (latencyBucketSum[bIdx] ?? 0) + dur;
		latencyBucketCountArr[bIdx] = (latencyBucketCountArr[bIdx] ?? 0) + 1;
	}
	const averageLatencyMs =
		latencyCount > 0 ? latencyTotal / latencyCount : null;
	const latencySparkline = latencyBucketSum.map((sum, i) => {
		const c = latencyBucketCountArr[i] ?? 0;
		return c > 0 ? sum / c : 0;
	});

	return {
		eventsToday,
		failuresToday,
		uniqueActorsToday: actorRows.length,
		lastEventAt: latest?.createdAt ?? null,
		topAction,
		hourlyVolume,
		sessionsToday: sessionRows.length,
		averageLatencyMs,
		latencySparkline,
		latencyWindow,
	};
}
