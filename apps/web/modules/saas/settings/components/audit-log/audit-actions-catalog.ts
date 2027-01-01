/**
 * Audit-action catalog
 *
 * Plain-language descriptions for every action key the audit log can
 * emit. Powers two surfaces:
 *
 *  1. `AuditLogActionsHelpButton` — the (?) help dialog next to the
 *     Action filter that lets operators learn what each event means.
 *  2. Per-option hover tooltips inside the Action filter dropdown, so
 *     selecting from a long list doesn't require memorizing the
 *     closed-taxonomy keys.
 *
 * Keep entries:
 *  - **Specific** — name the trigger (e.g., "fired when a member
 *    accepts an org invite") rather than restating the label.
 *  - **Operator-friendly** — the audience is admins and SREs, not the
 *    developer who emitted the row. Cite the user-visible cause, not
 *    the internal procedure name.
 *  - **Short** — one sentence. If you need more, link to docs.
 *
 * If you add an action key to the taxonomy:
 *  1. Add a translation entry under `settings.auditLog.actions.*`.
 *  2. Add an entry here (key + categoryId + description).
 *  3. Append the categoryId to `CATEGORY_ORDER` if it's a new category.
 *
 * Spec: docs/audit-log/README.md §3 (event taxonomy).
 */

type AuditCategoryId =
	| "auth"
	| "org"
	| "account"
	| "project"
	| "story"
	| "audit"
	| "admin"
	| "incident"
	| "error"
	| "weave"
	| "newsletter"
	| "dailyBrief";

export interface AuditActionEntry {
	/** Canonical action key as stored in the database. */
	key: string;
	/** Category id — controls grouping in the help dialog. */
	categoryId: AuditCategoryId;
	/** Human-readable label translation key (under `settings.auditLog.actions.*`). */
	labelKey: string;
	/** One-line operator-facing description. */
	description: string;
}

export interface AuditCategory {
	id: AuditCategoryId;
	label: string;
	description: string;
}

/**
 * Display order for category sections in the help dialog. Frequency-
 * leading: auth + org + project + story (the everyday events) appear
 * before audit/admin (forensic events) and incident/error (failure
 * states).
 */
const CATEGORY_ORDER: AuditCategoryId[] = [
	"auth",
	"org",
	"account",
	"project",
	"story",
	"audit",
	"admin",
	"incident",
	"error",
	"weave",
	"newsletter",
	"dailyBrief",
];

const CATEGORIES: Record<AuditCategoryId, AuditCategory> = {
	auth: {
		id: "auth",
		label: "Authentication",
		description:
			"Sign-in, sign-out, MFA, password, and impersonation events.",
	},
	org: {
		id: "org",
		label: "Organization",
		description:
			"Organization lifecycle, members, API keys, and integration config.",
	},
	account: {
		id: "account",
		label: "Personal account",
		description: "Events scoped to a single user account (no org context).",
	},
	project: {
		id: "project",
		label: "Project",
		description: "Project lifecycle and project-level membership changes.",
	},
	story: {
		id: "story",
		label: "Feature",
		description:
			"Feature (a.k.a. user story) lifecycle — creation, edits, status, and PM-tool pushes.",
	},
	audit: {
		id: "audit",
		label: "Audit log",
		description:
			"Forensic events that record access to the audit log itself.",
	},
	admin: {
		id: "admin",
		label: "Staff actions",
		description:
			"Fabric staff cross-tenant actions taken via the admin surface.",
	},
	incident: {
		id: "incident",
		label: "Incidents",
		description:
			"Monitoring incident lifecycle from the error-rate, integration, and component streams.",
	},
	error: {
		id: "error",
		label: "Errors",
		description:
			"Synthesized rows that capture failed requests so operators can correlate without re-querying app logs.",
	},
	weave: {
		id: "weave",
		label: "Weave sessions",
		description:
			"Weave / CodingRun control-plane session lifecycle — clean teardowns at workflow exit and watchdog kills for stale runs.",
	},
	newsletter: {
		id: "newsletter",
		label: "Newsletter",
		description:
			"Release-notes newsletter public-exposure controls: the embeddable widget and the reviewer approval gate.",
	},
	dailyBrief: {
		id: "dailyBrief",
		label: "Daily Brief",
		description:
			"Per-project Daily Brief content curation — hiding or restoring a PR on the Release Notes panel.",
	},
};

export const AUDIT_ACTIONS: AuditActionEntry[] = [
	// ---- Authentication -------------------------------------------------
	{
		key: "auth.login.success",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.login.success",
		description:
			"User signed in successfully — captures the session/correlation IDs for trace lookup.",
	},
	{
		key: "auth.login.failure",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.login.failure",
		description:
			"Sign-in attempt failed (wrong credentials, expired magic link, locked account, etc.). Useful for brute-force investigations.",
	},
	{
		key: "auth.logout",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.logout",
		description:
			"User signed out — either explicitly via the menu or because their session was invalidated.",
	},
	{
		key: "auth.mfa.enabled",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.mfa.enabled",
		description:
			"Multi-factor authentication enrolled on this account (TOTP or passkey).",
	},
	{
		key: "auth.mfa.disabled",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.mfa.disabled",
		description:
			"MFA removed from this account. Treat as a sensitive control change.",
	},
	{
		key: "auth.password.changed",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.password.changed",
		description:
			"Account password rotated — either by the user or through a reset flow.",
	},
	{
		key: "auth.impersonation.started",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.impersonation.started",
		description:
			"A staff member began acting as this user. Every action emitted between this row and the matching `auth.impersonation.ended` carries the impersonator's user id.",
	},
	{
		key: "auth.impersonation.ended",
		categoryId: "auth",
		labelKey: "settings.auditLog.actions.auth.impersonation.ended",
		description:
			"Staff impersonation session closed — actions after this row come from the user themselves again.",
	},
	// ---- Organization ---------------------------------------------------
	{
		key: "org.created",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.created",
		description: "New organization provisioned (paid tier or trial).",
	},
	{
		key: "org.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.updated",
		description:
			"Organization profile fields changed (name, slug, branding, billing email, etc.).",
	},
	{
		key: "org.deleted",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.deleted",
		description:
			"Organization marked for deletion. All members lose access immediately; data purges per retention policy.",
	},
	{
		key: "org.restored",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.restored",
		description:
			"A deactivated organization was brought back inside its recovery window and every member regained access. It comes back whole because nothing had been deleted — the projects, features and integrations were untouched for the length of the corridor. Read alongside the `org.deleted` row it cancels: without this one, an organization that recovered is indistinguishable from one that was never deleted.",
	},
	{
		key: "org.purged",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.purged",
		description:
			"The recovery window expired and the organization was permanently deleted, taking every project, feature, document and integration it owned. Written by the scheduled purge rather than by a person, so this is one of the few rows whose actor is the system. It is the point after which restoring is no longer possible — this row and the audit log itself outlive everything it describes.",
	},
	{
		key: "org.settings.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.settings.updated",
		description:
			"Org-level configuration changed (default model, integration credentials at the org level, etc.).",
	},
	{
		key: "org.chat_approval.decided",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.chat_approval.decided",
		description:
			"A member approved or rejected a pending Orchestrator or Weave checkpoint. The row records the run id, checkpoint id and boolean decision, never the prompt or feedback text.",
	},
	{
		key: "org.chat_run.cancel_requested",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.chat_run.cancel_requested",
		description:
			"A member requested cancellation of an in-flight Direct or Orchestrator chat run. The row records the execution and run ids, never conversation content.",
	},
	{
		key: "org.agent_definition.imported",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.agent_definition.imported",
		description:
			"A portable agent definition (`fabric.ai/v1`) was imported into the organization, creating a new draft agent instance. API version, skill count and requirement count are recorded with the new instance id; prompt text is excluded from the audit metadata.",
	},
	{
		key: "org.agent_definition.exported",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.agent_definition.exported",
		description:
			"An organization agent instance was exported as a portable `fabric.ai/v1` JSON or YAML definition. Format, version and instance id are recorded; prompt text is excluded from the audit metadata.",
	},
	{
		key: "org.member.invited",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.member.invited",
		description:
			"Email invite sent to add a new member to the organization.",
	},
	{
		key: "org.member.role_changed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.member.role_changed",
		description:
			"Member role changed (Owner / Admin / Member). The `metadata.from` and `metadata.to` fields carry the before/after roles.",
	},
	{
		key: "org.member.removed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.member.removed",
		description:
			"Member removed from the organization — they lose access to every project in this org.",
	},
	{
		key: "org.member.left",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.member.left",
		description: "Member voluntarily left the organization.",
	},
	{
		key: "org.member.bulk_invited",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.member.bulk_invited",
		description:
			"A pasted list of addresses was invited. Records how many of each outcome, not the addresses.",
	},
	{
		key: "org.api_key.created",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.api_key.created",
		description:
			"Organization-scoped API key issued. `metadata.keyPrefix` carries the first 12 characters for forensic lookup.",
	},
	{
		key: "org.api_key.revoked",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.api_key.revoked",
		description:
			"Organization API key revoked — any subsequent request signed with that key returns 401.",
	},
	{
		key: "org.api_key.rotated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.api_key.rotated",
		description:
			"Organization API key rotated. The old key continues to work for the configured grace window before it 401s.",
	},
	{
		key: "org.integration.connected",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.integration.connected",
		description:
			"Org connected a third-party integration (GitLab, Slack, Teams, MCP server, etc.).",
	},
	{
		key: "org.integration.disconnected",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.integration.disconnected",
		description:
			"Integration disconnected — credentials revoked and the OAuth handshake undone.",
	},
	{
		key: "org.integration.config_updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.integration.config_updated",
		description:
			"Integration configuration changed (channel mappings, scopes, webhook URLs, etc.). Captured even when the connection itself is unchanged.",
	},
	{
		key: "org.credential.created",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.credential.created",
		description:
			"An organization-owned outbound credential (token, key or app installation) was saved. The row records provider, kind, label and scopes; never the secret.",
	},
	{
		key: "org.credential.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.credential.updated",
		description:
			"An organization-owned credential's label, secret or scopes changed. The row records which fields changed and whether a new secret was supplied; never the secret.",
	},
	{
		key: "org.credential.shared",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.credential.shared",
		description:
			"A member made their own credential usable by other members of the organization.",
	},
	{
		key: "org.credential.unshared",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.credential.unshared",
		description:
			"A member stopped sharing their own credential with the organization.",
	},
	{
		key: "org.credential.deleted",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.credential.deleted",
		description:
			"An organization-owned credential was deleted. The row records provider, kind and label.",
	},
	{
		key: "account.credential.created",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.credential.created",
		description:
			"A member saved their own outbound credential. The row records provider, kind, label and scopes; never the secret.",
	},
	{
		key: "account.credential.updated",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.credential.updated",
		description:
			"A member changed their own credential's label, secret or scopes. Never the secret.",
	},
	{
		key: "account.credential.deleted",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.credential.deleted",
		description:
			"A member deleted their own credential. The row records provider, kind and label.",
	},
	{
		key: "org.ai_provider.configured",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.ai_provider.configured",
		description:
			"An AI provider credential was saved for the first time. The key itself is never recorded, only that one was supplied, with the endpoint, deployment and default flags it was saved with.",
	},
	{
		key: "org.ai_provider.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.ai_provider.updated",
		description:
			"An existing AI provider configuration was overwritten. The row records what changed (endpoint, deployment, credential mode, default flags) before and after, and whether a new key was supplied; the key is never recorded.",
	},
	{
		key: "org.ai_provider.default_changed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.ai_provider.default_changed",
		description:
			"The provider that serves AI requests by default was switched. The row names the previous default and how many model preferences were cleared as a result.",
	},
	{
		key: "org.ai_provider.embedding_changed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.ai_provider.embedding_changed",
		description:
			"The provider used for document embeddings was switched. Changing it affects which vectors new documents are indexed with; the row names the previous provider.",
	},
	{
		key: "org.ai_provider.enabled_providers_changed",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.ai_provider.enabled_providers_changed",
		description:
			"The list of sub-providers enabled behind an AI gateway was changed. The row records the list before and after.",
	},
	{
		key: "org.ai_provider.deleted",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.ai_provider.deleted",
		description:
			"An AI provider configuration and its stored credential were deleted. The row records the endpoint and flags it had, and which provider became the default afterwards, if any.",
	},
	{
		key: "org.chatgpt_plan.account_connected",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.account_connected",
		description:
			"An organization admin connected a ChatGPT plan account for the organization's shared work with the Fabric CLI. The sign-in is stored encrypted; the row records the account's label and email domain only.",
	},
	{
		key: "org.chatgpt_plan.account_shared_from_personal",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.account_shared_from_personal",
		description:
			"A member turned their own ChatGPT plan into one of the organization's shared accounts without signing in again. The sign-in moved as stored, encrypted; only that member can take it back.",
	},
	{
		key: "org.chatgpt_plan.account_returned_to_personal",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.account_returned_to_personal",
		description:
			"The member who connected a shared ChatGPT plan account took it back as their own plan. It no longer serves the organization's shared work.",
	},
	{
		key: "org.chatgpt_plan.account_updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.chatgpt_plan.account_updated",
		description:
			"An admin changed a shared ChatGPT plan account's label, or whether it is enabled, serves members' interactive work, or serves background jobs. Values before and after are in the metadata.",
	},
	{
		key: "org.chatgpt_plan.account_disconnected",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.account_disconnected",
		description:
			"An admin disconnected a shared ChatGPT plan account — the sign-in was revoked with OpenAI and deleted from Fabric, so nothing routes to it any more.",
	},
	{
		key: "org.chatgpt_plan.policy_changed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.chatgpt_plan.policy_changed",
		description:
			"An admin changed how the organization pools its ChatGPT plan accounts: what happens when every plan is spent, or the headroom kept for people. Values before and after are in the metadata.",
	},
	{
		key: "org.chatgpt_plan.fallback_model_changed",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.fallback_model_changed",
		description:
			"An admin changed the model a ChatGPT plan call retries on when the plan does not serve the chosen one, or turned that retry off. The model before and after is in the metadata.",
	},
	{
		key: "org.chatgpt_plan.terms_acknowledged",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.terms_acknowledged",
		description:
			"An organization owner accepted the terms for sharing ChatGPT plan accounts across the organization. Pooling cannot be turned on before this.",
	},
	{
		key: "org.chatgpt_plan.api_fallback_used",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.api_fallback_used",
		description:
			"Every shared ChatGPT plan was spent, and the policy lets background work run on the organization's own AI provider, so this job was billed there. The job type is in the metadata.",
	},
	{
		key: "org.chatgpt_plan.interactive_api_fallback_used",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.interactive_api_fallback_used",
		description:
			"Every ChatGPT plan that serves this member was spent, and the policy lets people's own work use API billing, so their work ran on the organization's own AI provider. In the Advisor chats the member also sees a note under the reply. The member is the actor.",
	},
	{
		key: "org.chatgpt_plan.api_override_approved",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.chatgpt_plan.api_override_approved",
		description:
			"A member chose Run now on API billing for a scan, review, grouping or batch generation that was paused waiting for a ChatGPT plan reset. That one run resumes at once on the organization's own AI provider; the policy is unchanged. The run kind and project are in the metadata.",
	},
	{
		key: "org.todo.created",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.todo.created",
		description:
			"Somebody wrote a to-do by hand, rather than it arriving from a meeting. Records whether it was filed against a project or left at organization level; the title is deliberately not stored, because this ledger cannot be redacted later and a to-do's text is the person's own words.",
	},
	{
		key: "org.todo.completion_changed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.todo.completion_changed",
		description:
			"A to-do was ticked off or reopened. One action for both directions, because the interesting question when reading back is who changed their mind and when, not which of the two clicks it was — the row carries the new state. For a meeting-sourced to-do the completion lives on the meeting's action item, so the same change is visible in the digest.",
	},
	{
		key: "org.todo.snoozed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.todo.snoozed",
		description:
			"A to-do was put out of sight until a date the person chose. It leaves the working list without being finished or deleted, so a row that quietly disappeared from someone's page is explained here rather than looking lost.",
	},
	{
		key: "org.todo.unsnoozed",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.todo.unsnoozed",
		description:
			"A snoozed to-do was brought back before its date. Separate from the snooze itself so that pulling work forward is legible on its own — it is usually somebody reacting to something that changed.",
	},
	{
		key: "org.todo.assigned",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.todo.assigned",
		description:
			"A to-do was handed to a member, to a non-member contact, or to nobody. Ids only, never names: the contact register can be erased, and a name written here would outlive the erasure. Confirming the matcher's guess is an assignment too, which is what separates a machine's suggestion from a person's decision.",
	},
	{
		key: "org.todo.bulk_resolved",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.todo.bulk_resolved",
		description:
			"A batch of to-dos was cleared in one action, normally from the age-hidden list. The summary counts what happened; each row also writes its own completion entry, so a partial batch — the designed outcome, since the rows commit one at a time — can be read row by row rather than inferred from the totals.",
	},
	{
		key: "org.contact.created",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.contact.created",
		description:
			"A person with no account was added to the organization's contact register, so work can be assigned to them. They gain no access of any kind — the register is a list of names the product can point at, not an invitation.",
	},
	{
		key: "org.contact.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.contact.updated",
		description:
			"A contact's details were corrected. Which fields changed is recorded, never their values, for the same reason the erasure exists: this ledger is append-only and an old name kept here would survive the removal of the new one.",
	},
	{
		key: "org.contact.redacted",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.contact.redacted",
		description:
			"A contact was ERASED — the name, email and company of a person who never had an account are anonymised in place, every to-do assigned to them is detached, and their name is stripped from the stored suggestion lists that had denormalised it. This is the receipt for an erasure request, and it is the one contact action that cannot be undone. The counts say how much moved; the person's details appear nowhere in this row, which is the point.",
	},
	// ---- Personal account -----------------------------------------------
	{
		key: "account.role_changed",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.role_changed",
		description:
			"The global admin role was removed because operator organization membership ended. Other account roles are preserved.",
	},
	{
		key: "account.api_key.created",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.api_key.created",
		description:
			"User minted a personal API key (`fab_…`) for SDK/CLI use against their own data.",
	},
	{
		key: "account.api_key.revoked",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.api_key.revoked",
		description: "Personal API key revoked — token immediately 401s.",
	},
	{
		key: "account.api_key.rotated",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.api_key.rotated",
		description:
			"Personal API key rotated. Old key honored through the configured grace window.",
	},
	{
		key: "account.oauth.consent_granted",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.oauth.consent_granted",
		description:
			"User approved a coding agent to sign in as them for one organization. The scopes granted are in the metadata; the agent holds no key, only tokens that expire.",
	},
	{
		key: "account.oauth.consent_revoked",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.oauth.consent_revoked",
		description:
			"User revoked a connected coding agent — its consent and every token issued under it were deleted, so its next request is refused.",
	},
	{
		key: "account.oauth.client_registered",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.oauth.client_registered",
		description:
			"An OAuth client registered itself through dynamic client registration. Client type, requested scopes and redirect URI hosts are in the metadata.",
	},
	{
		key: "account.oauth.client_registration_refused",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.oauth.client_registration_refused",
		description:
			"An OAuth client registration was refused. The metadata carries a reason code only, or 'unspecified' when the answer named none.",
	},
	{
		key: "account.oauth.authorization_refused",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.oauth.authorization_refused",
		description:
			"An OAuth authorization request was refused. The metadata carries a reason code and, when the answer identifies it, the refused parameter's name. Refusals the provider delivers to the client's own redirect URI are not recorded, and only about ten are recorded per client address each minute.",
	},
	{
		key: "account.integration.config_updated",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.integration.config_updated",
		description:
			"A personal search or scraper provider key or setting was saved. The row records the provider and whether a new key was supplied; the key and the endpoint are never recorded.",
	},
	{
		key: "account.integration.disconnected",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.integration.disconnected",
		description:
			"A personal search or scraper provider key was removed. The row records the provider only.",
	},
	{
		key: "account.chatgpt_plan.connected",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.chatgpt_plan.connected",
		description:
			"User connected their own ChatGPT plan with the Fabric CLI. The sign-in is stored encrypted; the row records only the account's email domain.",
	},
	{
		key: "account.chatgpt_plan.disconnected",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.chatgpt_plan.disconnected",
		description:
			"User disconnected their ChatGPT plan — the sign-in was revoked with OpenAI and deleted from Fabric, so their AI work is back on the organization's provider.",
	},
	{
		key: "account.chatgpt_plan.organization_use_changed",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.chatgpt_plan.organization_use_changed",
		description:
			"User turned use of their ChatGPT plan on or off in this organization, or changed whether it also serves their background jobs and agents. Both settings are in the metadata.",
	},
	{
		key: "account.ai_provider.configured",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.ai_provider.configured",
		description:
			"An AI provider credential was saved for the first time. The key itself is never recorded, only that one was supplied, with the endpoint, deployment and default flags it was saved with.",
	},
	{
		key: "account.ai_provider.updated",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.ai_provider.updated",
		description:
			"An existing AI provider configuration was overwritten. The row records what changed (endpoint, deployment, credential mode, default flags) before and after, and whether a new key was supplied; the key is never recorded.",
	},
	{
		key: "account.ai_provider.default_changed",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.ai_provider.default_changed",
		description:
			"The provider that serves AI requests by default was switched. The row names the previous default and how many model preferences were cleared as a result.",
	},
	{
		key: "account.ai_provider.embedding_changed",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.ai_provider.embedding_changed",
		description:
			"The provider used for document embeddings was switched. Changing it affects which vectors new documents are indexed with; the row names the previous provider.",
	},
	{
		key: "account.ai_provider.enabled_providers_changed",
		categoryId: "account",
		labelKey:
			"settings.auditLog.actions.account.ai_provider.enabled_providers_changed",
		description:
			"The list of sub-providers enabled behind an AI gateway was changed. The row records the list before and after.",
	},
	{
		key: "account.ai_provider.deleted",
		categoryId: "account",
		labelKey: "settings.auditLog.actions.account.ai_provider.deleted",
		description:
			"An AI provider configuration and its stored credential were deleted. The row records the endpoint and flags it had, and which provider became the default afterwards, if any.",
	},
	// ---- Project --------------------------------------------------------
	{
		key: "project.ci_run.triggered",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.ci_run.triggered",
		description:
			"Fabric started a run in the project's connected CI pipeline using a stored credential. Recorded for refused attempts too, including ones rejected before any provider was contacted.",
	},
	{
		key: "project.agentic_run.dispatched",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.agentic_run.dispatched",
		description:
			"Fabric started a browser-driven test run against one of the project's environments, signing in with a stored credential. Recorded for refused attempts too — over the per-run cost cap, or a production target nobody confirmed.",
	},
	{
		key: "project.environment_credential.updated",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.environment_credential.updated",
		description:
			"A sign-in credential for one of the project's deployment targets was stored, changed or cleared. Unlike a repository token this one logs in to the running application, so the row records whether the target was a production environment.",
	},
	{
		key: "project.environment.created",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.environment.created",
		description:
			"A deployment target was added to the project. The audit metadata records its type and URL origins without storing credentials or query strings.",
	},
	{
		key: "project.environment.updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.environment.updated",
		description:
			"A deployment target's name, type, or URL changed. Production-target changes are recorded with warning severity.",
	},
	{
		key: "project.environment.deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.environment.deleted",
		description:
			"A deployment target was removed from the project and any default-environment reference to it was cleared.",
	},
	{
		key: "project.qa_settings.updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_settings.updated",
		description:
			"The project's testing policy changed. Free-text rules are not copied into the audit row; metadata records which settings changed and whether evidence was disabled.",
	},
	{
		key: "project.qa_finding.dismissed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_finding.dismissed",
		description:
			"Someone stopped tracking a CI failure without it being fixed. Distinct from a finding the pipeline resolved on its own — this is a decision not to chase it, so the ledger records who made it.",
	},
	{
		key: "project.qa_finding.merged",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_finding.merged",
		description:
			"Duplicate findings were folded into one, combining their occurrence counts. Metadata records the surviving finding and every id merged into it, so the fold can be read back.",
	},
	{
		key: "project.qa_webhook.created",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_webhook.created",
		description:
			"An authenticated inbound endpoint for immediate pipeline-result delivery was created.",
	},
	{
		key: "project.qa_webhook.rotated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_webhook.rotated",
		description:
			"The testing webhook signing secret was rotated with a bounded overlap window for the previous secret. `metadata.overlapEndsAt` is when the previous secret stops being accepted.",
	},
	{
		key: "project.qa_webhook.expiry_updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_webhook.expiry_updated",
		description:
			"The expiry policy for the project's inbound testing webhook changed.",
	},
	{
		key: "project.qa_webhook.revoked",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.qa_webhook.revoked",
		description:
			"The project's inbound testing webhook and all of its accepted delivery identifiers were revoked.",
	},
	{
		key: "project.pull_request.read",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.pull_request.read",
		description:
			"Fabric fetched a pull request's diff from the project's connected repository, using that repository's own credential. Records who asked, which repository and which commit range — never the diff or the credential.",
	},
	{
		key: "project.pull_request.reviewed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.pull_request.reviewed",
		description:
			"A review lens ran over a pull request Fabric had already read — a judgement that spends model credits, unlike the read. Records the lens, the commit, how many findings survived grounding, and how many were dropped as ungrounded.",
	},
	{
		key: "project.pull_request.finding_judged",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.pull_request.finding_judged",
		description:
			'Someone accepted or dismissed a pull-request review finding. A dismissal reasoned "not correct" is what the lens\'s false-positive rate is measured from, so each one is attributable.',
	},
	{
		key: "project.pull_request.comment_posted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.pull_request.comment_posted",
		description:
			"Fabric wrote a review comment into the project's connected repository — the only action here that leaves the deployment and lands where the customer's whole team reads it. Records whether it created a comment or edited the existing one in place, how many findings it carried, and whether a person pressed the button or an opted-in webhook triggered it.",
	},
	{
		key: "project.databricks_knowledge.connected",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.databricks_knowledge.connected",
		description:
			"Project bound to a Databricks Vector Search integration and a set of its indexes. Read-only — Fabric queries the customer's own index, it never writes to it.",
	},
	{
		key: "project.databricks_knowledge.disconnected",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.databricks_knowledge.disconnected",
		description:
			"Project's Databricks Vector Search binding removed. Chat/agent tool access and retrieval fusion against the external index stop immediately.",
	},
	{
		key: "project.created",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.created",
		description: "New project provisioned inside an organization.",
	},
	{
		key: "project.updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.updated",
		description:
			"Project profile changed — name, description, default repo, default branch, etc.",
	},
	{
		key: "project.archived",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.archived",
		description:
			"Project archived — data preserved, but the project is hidden from default views and writes are blocked.",
	},
	{
		key: "project.deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.deleted",
		description:
			"Project soft-deleted (a permanent purge is scheduled per retention policy).",
	},
	{
		key: "project.member.invited",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.member.invited",
		description:
			"Project-level invite sent (membership is independent of org membership for fine-grained access).",
	},
	{
		key: "project.member.role_changed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.member.role_changed",
		description:
			"Project-level role changed (Owner / Admin / Editor / Commenter / Viewer).",
	},
	{
		key: "project.member.function_tags_changed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.member.function_tags_changed",
		description: "Project-level role/function tags changed for a member.",
	},
	{
		key: "project.member.function_tags_confirmed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.member.function_tags_confirmed",
		description:
			"A member confirmed their own role/function tags on this project. An administrator's edit clears that confirmation; only the member can restore it.",
	},
	{
		key: "project.member.removed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.member.removed",
		description:
			"Member removed from this project — they keep org-level access if any.",
	},
	{
		key: "project.meeting_digest.inclusion_changed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.meeting_digest.inclusion_changed",
		description:
			"A project admin included or excluded a recurring meeting series from the Meeting Digest. `metadata.included` carries the new state.",
	},
	{
		key: "project.meeting_digest.action_item_toggled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.meeting_digest.action_item_toggled",
		description:
			"A project member checked or unchecked a Meeting Digest action item. `metadata.completed` carries the new state.",
	},
	{
		key: "project.meeting_digest.confidentiality_changed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.meeting_digest.confidentiality_changed",
		description:
			"A project administrator marked a linked meeting series confidential, which keeps its transcripts out of later answers, recaps and agendas, or turned that off. `metadata.confidential` carries the new state.",
	},
	{
		key: "project.meeting.deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.meeting.deleted",
		description:
			"A meeting was unlinked, which permanently deletes every transcript, action item and agenda it captured along with their search vectors. An archive is written first and the deletion can be undone for 7 days. `metadata.transcriptCount` carries how much was taken, `metadata.archiveId` identifies the archive to restore from, and `metadata.payloadTruncated` is true when the transcripts were too large to archive — in which case the meeting can come back but its text cannot. The subject is deliberately absent: a meeting title can name a real client, and this row outlives the meeting it describes.",
	},
	{
		key: "project.meeting.restored",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.meeting.restored",
		description:
			"A deleted meeting was rebuilt from its archive inside the 7-day recovery window and its transcripts re-embedded, so the content answers questions again. `metadata.transcriptsRestored` carries how much came back and `metadata.archiveId` which archive was consumed. It comes back with syncing stopped: resuming is a separate, deliberate act. Action items, agendas and the links from meeting action items to work items are NOT restored — the work items themselves were never affected, but a restored meeting no longer shows as their source.",
	},
	{
		key: "project.document_folder.connected",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.document_folder.connected",
		description:
			"A OneDrive or SharePoint folder was connected to a project as a document folder, so its files are imported as project context and kept in sync with the source. The row names the folder and the reader whose Microsoft connection reads it; the folder's description is never recorded.",
	},
	{
		key: "project.document_folder.reconnected",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_folder.reconnected",
		description:
			"A connected document folder was connected again, making the person who did it the folder's reader. `metadata.previousReaderId` and `metadata.readerId` show whose Microsoft connection reads the folder before and after, because the reader decides which SharePoint files are visible to the import.",
	},
	{
		key: "project.document_folder.updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.document_folder.updated",
		description:
			"A document folder's description was changed. The description is shown to the AI as guidance for every file from the folder; the row records that it changed, never the text itself.",
	},
	{
		key: "project.document_folder.removals_confirmed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_folder.removals_confirmed",
		description:
			"An editor confirmed removals that a document folder had held because many files disappeared from it in one read. `metadata.heldRemovalCount` carries how many files were waiting; those still missing are removed from project context.",
	},
	{
		key: "project.document_folder.disconnected",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_folder.disconnected",
		description:
			"A document folder was disconnected. Fabric stops reading it, keeps every file already imported as ordinary project context, and no longer applies the folder's description to them.",
	},
	{
		key: "project.transcript_folder.recordings_changed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.transcript_folder.recordings_changed",
		description:
			"Transcription of a meeting transcript folder's MP4 recordings was turned on or off. `metadata.transcribeRecordings` is the new state. While it is on, the recordings' audio is sent to the organization's own OpenAI or Groq key to be transcribed.",
	},
	{
		key: "project.overview.refresh_mode_changed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.overview.refresh_mode_changed",
		description:
			"A project admin changed the project's Overview refresh mode: whether a refresh determines the current state from context, recommends a target state, or does both. Edits of the Overview's items are recorded as `project.updated`.",
	},
	{
		key: "project.overview.refresh_started",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.overview.refresh_started",
		description:
			"A person started a refresh of the project's Overview, which reads the project's sources and proposes changes for review. `metadata.runId` names the run, `metadata.mode` the refresh mode it used, and `metadata.modeOverridden` whether that mode was a one-time choice instead of the project's default.",
	},
	{
		key: "project.overview.recommendations_decided",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.overview.recommendations_decided",
		description:
			"A person decided recommendations a refresh proposed for the project's Overview: accepted (as proposed or edited), rejected, kept a flag, or removed a flagged item. `metadata.decisions` lists, per recommendation, the decision, its outcome (including refusals such as outdated or already decided), the classification an accepted item landed as, whether the value was edited, and whether the reviewer confirmed an item as current without remaining evidence. `metadata.changedFields` names the project fields the call rewrote. Proposed and edited values are not recorded.",
	},
	{
		key: "project.meeting.sync_stopped",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.meeting.sync_stopped",
		description:
			"Syncing was stopped or resumed for a linked meeting; `metadata.active` carries the new state. Stopping destroys nothing — every transcript and context already captured stays and keeps answering questions — it only ends the pull of new occurrences. This has its own key because a meeting that quietly stopped feeding a project is indistinguishable from one that was never linked, and that silence is what this row exists to break.",
	},
	{
		key: "project.context_source.scan_stopped",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.scan_stopped",
		description:
			"Scanning was paused or resumed for one linked Teams channel, Teams chat or Slack channel; `metadata.provider` names which and `metadata.active` carries the new state. Pausing destroys nothing — the conversation context already captured stays and keeps answering questions, and the seen-message ledger and polling cursor survive so resuming continues rather than rescanning. It has its own key because a conversation that quietly stopped feeding a project is indistinguishable from one that was never linked.",
	},
	{
		key: "project.context_source.reconnected",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.reconnected",
		description:
			"A channel or chat monitor was rebound to a different account. `metadata.previouslyBoundTo` carries the account it left, `metadata.reachableCount` and `metadata.unreachableCount` what the preflight found, and for Slack `metadata.huddleIngestRebound` whether huddle ingest moved with it. Each monitor runs as one workflow carrying one user's delegated token, so this row records a change of whose access the whole project collects under — which previously existed only inside a Temporal workflow argument and left no trace anywhere.",
	},
	{
		key: "project.context_source.metadata_updated",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.metadata_updated",
		description:
			"A context source's type label or AI instructions changed — the text injected alongside that source into every AI prompt that retrieves it. `metadata.before` and `metadata.after` carry both fields, `metadata.changed` names which moved, and `metadata.via` says whether the edit came from the Context tab (`web`) or an MCP client (`mcp-gateway`). The resource name is the source's title; its content is never recorded. A save that changed nothing, or that was refused because someone else had edited the source in the meantime, writes no row.",
	},
	{
		key: "project.context_source.content_upserted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.content_upserted",
		description:
			"A synced knowledge file was pushed into a project's Context by its path, from the app (`web`), an MCP client (`mcp-gateway`) or the public API (`v1-api`), as `metadata.via` says. `metadata.outcome` is `created` for a new path, `updated` when it replaced the stored version, which it only does when the caller named that version's hash, or `moved` when the file was renamed and the same version now lives under a new path; `metadata.sourcePath`, `metadata.contentHash`, `metadata.bytes`, on an update `metadata.previousContentHash`, and on a move `metadata.previousSourcePath` identify what was written and what it replaced. The resource name is the file's title; its content is never recorded. A push of unchanged content, of content already present as another source, or one refused because someone else changed the file first writes no row.",
	},
	{
		key: "project.context_source.synced_file_deleted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.synced_file_deleted",
		description:
			"A synced knowledge file was deleted from a project's Context by its path, from the app (`web`) or the public API (`v1-api`, which `fabric context push --prune` uses), as `metadata.via` says. The delete only happens when the caller named the stored version's hash, so a file someone else changed since is never deleted by it; `metadata.sourcePath` and `metadata.contentHash` identify the version that was deleted. The resource name is the file's title; its content is never recorded. A delete of a path that no longer exists, or one refused because the file changed first, writes no row. Deleting a source from the Context tab is recorded separately, not as this action.",
	},
	{
		key: "project.context_source.synced_files_reset",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.synced_files_reset",
		description:
			"A project's Living Memory was reset: every synced knowledge file in the project was deleted at once, from the app (`web`) or the public API (`v1-api`, which `fabric context reset` uses), as `metadata.via` says. `metadata.deletedCount` is how many files were deleted and `metadata.scope` is `project`, the whole project. Their entries in the search index were queued for removal in the same step. No path or content is recorded. A reset of a project that held no synced files writes no row, and a project with a connected repository sync is refused until the sync is disconnected.",
	},
	{
		key: "project.context.repository_sync_configured",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.repository_sync_configured",
		description:
			"Pointed the project's Living Memory at selected folders and files of a branch in one of its connected repositories. The repository becomes the author of record for every file a sync brings in, and other surfaces refuse to overwrite or delete those files. The branch was checked on the remote before anything was saved, and no sync runs until one is requested. The resource names the repository; `metadata.provider`, `metadata.pathCount`, `metadata.refChanged` and `metadata.pathsChanged` say what was set or changed, and `metadata.generation` is the configuration version any run in flight is now fenced against. The selected paths themselves are not recorded.",
	},
	{
		key: "project.context.repository_sync_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.repository_sync_started",
		description:
			'Asked Fabric to sync the project\'s Living Memory from the configured repository now. Written only when a run actually started; a request refused because a run was already in progress, the sync was not configured, or its repository connection needed attention writes nothing. `metadata.trigger` is "MANUAL".',
	},
	{
		key: "project.context.repository_sync_completed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.repository_sync_completed",
		description:
			"A Living Memory repository sync run finished, attributed to the member it acted as. `metadata.status` is the outcome (succeeded, partial, unchanged or failed) with `metadata.error` naming why a run failed; `metadata.commitSha` is the commit it applied, and the counts say how many files it created, updated, adopted and removed and how many need attention. Never a credential, file path or file content.",
	},
	{
		key: "project.context.repository_sync_disabled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.repository_sync_disabled",
		description:
			'The project\'s Living Memory stopped syncing from a repository: the configuration was removed and the files it had brought in were kept as ordinary synced files. `metadata.reason` is "user" when a member turned it off, or "integration_disconnected" when the repository it read from was disconnected; `metadata.managedCount` is how many files were released. A run in progress at that moment stops at its next step without writing.',
	},
	{
		key: "project.context.write_target_created",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.write_target_created",
		description:
			"Named a folder of the project's Living Memory sync that agents' files are written into. `metadata.mode` is PULL_REQUEST, where each write opens a pull request that a person merges, or DIRECT_PUSH, where agents commit to the synced branch themselves; DIRECT_PUSH can only be chosen by a project admin or owner, and this row is who turned it on and when. `metadata.folder` is the repository folder. No file content is recorded.",
	},
	{
		key: "project.context.write_target_updated",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.write_target_updated",
		description:
			"Changed the folder or the mode of a Living Memory write folder. `metadata.previousMode` and `metadata.previousFolder` are what it was, `metadata.mode` and `metadata.folder` what it is now, and `metadata.version` the new version of the folder. A change to DIRECT_PUSH, or a re-pointing of a DIRECT_PUSH folder, is when agents gain the right to commit to the synced branch without a pull request there, and needs a project admin or owner. No file content is recorded.",
	},
	{
		key: "project.context.write_target_deleted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.write_target_deleted",
		description:
			"Removed a Living Memory write folder, so agents can no longer write into it. `metadata.folder` and `metadata.mode` are what it was. Files already written stay in the repository, and the record of each write already admitted through it is kept.",
	},
	{
		key: "project.context.memory_write_submitted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.memory_write_submitted",
		description:
			"A request to write files into a Living Memory write folder was admitted and handed to the write workflow. `metadata.folder` and `metadata.mode` are the folder and how its files land (PULL_REQUEST or DIRECT_PUSH), `metadata.via` is the surface it came through, `metadata.fileCount` how many paths it names and `metadata.oauthClientId` the agent's OAuth client when it came through one. It is admitted on static checks only; what reached the repository is the `memory_write_settled` row. Neither file content nor the message is recorded.",
	},
	{
		key: "project.context.memory_write_settled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context.memory_write_settled",
		description:
			'An admitted Living Memory write ended. `metadata.status` is COMMITTED (a commit is on the synced branch, `metadata.sha`), PULL_REQUEST (a pull request is open from `metadata.branch`; `metadata.reason` is "configured" when the folder opens pull requests, or "protected" when a direct push was refused by the branch), CONFLICT (a path changed under the caller; nothing was written), REFUSED (the write is ruled out; `metadata.code`) or FAILED (`metadata.code`, `metadata.retryable`). A COMMITTED row is the one that shows a write reaching the synced branch without a pull request. Neither file content nor the message is recorded.',
	},
	{
		key: "project.document_generation.failed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_generation.failed",
		description:
			"Document generation could not reach the generation agent, so a fallback path ran. The row is written whether or not that fallback then succeeded — a degraded-but-successful generation still produces one, which is the point: it is otherwise invisible. `metadata.error` carries the PRIMARY failure, which the document's own error field deliberately does not, because that field renders verbatim to every project member. `metadata.phase` names which call failed and `metadata.documentType` which document was being generated.",
	},
	{
		key: "project.instructions.upload_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.upload_started",
		description:
			'Uploaded a coding-instructions folder for validation — written before checks run, so a rejected upload still leaves a trace. `metadata.keptCount` and `metadata.excludedCount` carry how many files were kept and skipped by the ignore rules (the excluded count includes files the dialog left out client-side and never sent; `metadata.serverExcludedCount` is the part the server itself skipped), and `metadata.layer` which ignore-glob layer applied. A single-file edit, deletion or addition made in the tab records the same action with `metadata.mode: "derived"`, the `metadata.baseSnapshotId`/`baseVersion` it was edited from, and `metadata.putCount`/`deleteCount`/`inheritedCount` — never a file path, which is user content. A repository sync that found changes records it with `metadata.mode: "repository"` and `metadata.trigger`, attributed to the member the run acted as.',
	},
	{
		key: "project.instructions.published",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.published",
		description:
			"Published a coding-instructions snapshot as the version every coding agent on this project reads. Recorded only for the call that actually moved the pointer, so a retried request never doubles this row. `metadata.version` and `metadata.previousVersion` carry the version now published and the one it replaced, and `metadata.rollback` is true when someone chose an EARLIER version from History — a deliberate act, and the one this row would otherwise be read backwards. When History republished a version whose secret scan found possible secrets or could not finish (ISSUES_FOUND/INCOMPLETE), `metadata.publishBeforeScan` is true and `metadata.deferredScanStatus` names that verdict; both are absent for an ordinary, already-passed, or still-running version. Version numbers and scan status only: never a file path or any file content.",
	},
	{
		key: "project.instructions.rejected",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.rejected",
		description:
			"A coding-instructions upload failed validation and was rejected. `metadata.reasons` (each `{ reason, count }`) and `metadata.rules` carry the rejection reasons and the rule ids that fired — never the offending file paths or matched text, since a secret-scan hit is exactly what this row must not repeat.",
	},
	{
		key: "project.instructions.deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.deleted",
		description:
			"Deleted a coding-instructions snapshot version, removing an immutable historical upload. `metadata.fileCount` carries how many files it held; the currently published version cannot be deleted this way.",
	},
	{
		key: "project.instructions.removed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.removed",
		description:
			"Removed every coding-instructions version of the project at once, the published one included, so coding agents and members have no published instructions until a new upload. `metadata.removedSnapshotCount` carries how many versions were removed and `metadata.publishedVersion` the version that was published (null when none was). Counts and a version number only: never a file path or any file content.",
	},
	{
		key: "project.instructions.settings_updated",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.settings_updated",
		description:
			"Changed the project's coding-instructions ignore-glob override, which governs what the next upload silently excludes. `metadata.ignoreGlobCount` carries the new override's size — zero clears it back to the defaults.",
	},
	{
		key: "project.instructions.set_created",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.set_created",
		description:
			"Created a Coding Instructions set: a named group of instructions that applies to the code repositories chosen for it. `resource.name` is the set's name; `metadata.slug` its slug and `metadata.repositoryCount` how many code repositories it covers.",
	},
	{
		key: "project.instructions.set_updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.set_updated",
		description:
			"Renamed a Coding Instructions set or changed which code repositories it applies to. `metadata.renamed` says whether the name changed; `metadata.repositoryCount` and `metadata.previousRepositoryCount` carry the coverage after and before.",
	},
	{
		key: "project.instructions.set_deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.set_deleted",
		description:
			"Deleted a Coding Instructions set from Fabric. Its files stay in the instructions repository and its history is kept; its code repositories no longer get its instructions. `metadata.slug` carries the set's slug.",
	},
	{
		key: "project.import.started",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.import.started",
		description:
			"Started reading one of the project's connected repositories to propose what Fabric should hold: the stack, the documents, context, decisions and open work it found. Nothing is created until the person reviews the proposal. The resource names the project; `metadata.provider` names the repository's host.",
	},
	{
		key: "project.import.applied",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.import.applied",
		description:
			"Created in Fabric what the person kept from a repository import's proposal. `metadata` counts what was created by kind (documents, contexts, decisions, backlog proposals, knowledge entries) and whether project fields were updated; titles and paths are not recorded.",
	},
	{
		key: "project.instructions.repository_sync_configured",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_sync_configured",
		description:
			"Pointed the project's coding instructions at a branch and folder of one of its connected repositories, making the repository the source of truth and this member the one sync runs act as. The branch was checked on the remote before anything was saved. The resource names the repository; `metadata.provider`, `metadata.refChanged` and `metadata.rootChanged` say what changed, and `metadata.generation` is the configuration version any run in flight is now fenced against.",
	},
	{
		key: "project.instructions.repository_sync_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_sync_started",
		description:
			'A member pressed "Sync now" and a repository sync run started. Written only when a run actually started; a request made while one was already running is refused and writes nothing. `metadata.trigger` is always "MANUAL": automatic runs, started by the scheduled check or a GitHub push, write no start row and are recorded by their completion.',
	},
	{
		key: "project.instructions.repository_sync_completed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_sync_completed",
		description:
			'A repository sync run finished, attributed to the member it acted as: the requester for "Sync now", and for an automatic run the member who last configured the sync. `metadata.trigger` is "MANUAL" for "Sync now", "POLL" for the scheduled check (including a check that paused the sync because the branch was deleted or the member lost permission) and "WEBHOOK" for a GitHub push. `metadata.status` is the outcome (published, unchanged, not published, rejected, failed or skipped), with `metadata.error` and `metadata.note` naming why when it did not publish. `metadata.commitSha` is the commit it read and `metadata.snapshotId` the version it produced, if any. Written with warning severity when the run failed or its snapshot was rejected. Never a credential, file path or file content.',
	},
	{
		key: "project.instructions.repository_sync_disabled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_sync_disabled",
		description:
			'The project\'s coding instructions stopped syncing from a repository and went back to upload mode. `metadata.reason` is "user" when a member switched it off, or "integration_disconnected" when the repository it read from was disconnected; `metadata.hadConfiguration` is false when the project was only flipped back from a repository mode with nothing configured. When a move of uploaded instructions into the repository was open, `metadata.endedMigration` names the state it was in (switching over or blocked are the only two that allow this), and a `repository_migration_canceled` row with reason `switched_to_uploads` records the move ending.',
	},
	{
		key: "project.instructions.pull_request_opened",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_opened",
		description:
			"A suggested change to a repository-backed project's coding instructions opened a pull request in the connected repository, attributed to the member who proposed it. `metadata.adopted` is true when Fabric found a pull request it had already opened rather than creating one. `metadata.operationId` names the proposal's pull-request operation, with `metadata.provider`, `metadata.version` and the provider's `metadata.externalId`. Never a URL or file content.",
	},
	{
		key: "project.instructions.pull_request_reconciled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_reconciled",
		description:
			'A suggestion\'s pull request reached a final state. `metadata.outcome` is "merged" or "closed" as the repository reported it, or "canceled" when the suggestion was withdrawn, rejected by validation or abandoned before any pull request existed; `metadata.code` names why, and `metadata.targetMismatch` is true when the pull request had been retargeted away from the branch Fabric syncs. Merged does not mean published in Fabric: the merged content arrives through repository sync.',
	},
	{
		key: "project.instructions.pull_request_close_requested",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_close_requested",
		description:
			"The author withdrew a suggestion whose pull request was queued or already opened, attributed to the member who withdrew it. `metadata.stateBefore` is the operation's state at that moment; Fabric then closes any pull request and deletes only the branch it provably owns. `metadata.operationId` names the operation.",
	},
	{
		key: "project.instructions.pull_request_retry_requested",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_retry_requested",
		description:
			'A member pressed "Retry opening" on a suggestion whose pull request could not be confirmed or was refused. Fabric first adopts any pull request it finds for the operation and only otherwise opens one on a new branch. `metadata.operationId` names the operation.',
	},
	{
		key: "project.instructions.pull_request_merge_observed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_merge_observed",
		description:
			"A merged legacy suggestion was acknowledged while the project reads instructions directly from Git. No snapshot import was started. `metadata.branchId` identifies the retained proposal branch; `metadata.readState` is DIRECT.",
	},
	{
		key: "project.instructions.pull_request_merge_sync_requested",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_merge_sync_requested",
		description:
			"A merged suggestion's repository sync was acknowledged: a sync run Fabric started for the merge, on the repository configuration it dispatched for, finished with an outcome a second run could not change. `metadata.syncRunKey` names that run and `metadata.operationId` the operation.",
	},
	{
		key: "project.instructions.published_unscanned",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.published_unscanned",
		description:
			"A coding-instructions version was published before its content secret scan ran, because the member who uploaded or edited it chose to and acknowledged the risk. The actor is that member; `metadata.version` and `metadata.fileCount` describe the version.",
	},
	{
		key: "project.instructions.proposal_approved",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.proposal_approved",
		description:
			"A reviewer approved a coding-instructions file proposal that still needs more approvals under the project's review policy. Nothing was published. `metadata.approvals` and `metadata.requiredApprovals` carry the count after this approval; the approval that meets the policy records `project.instructions.published` instead.",
	},
	{
		key: "project.instructions.proposal_rebased",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.proposal_rebased",
		description:
			"The proposer rebased a stale coding-instructions proposal onto the version now published. The resource is the replaced proposal, closed in the same transaction that created its replacement; `metadata.rebasedSnapshotId` and `metadata.rebasedVersion` name the new proposal, with the base versions and change counts. Never a path or file content.",
	},
	{
		key: "project.instructions.deferred_scan_issues_found",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.deferred_scan_issues_found",
		description:
			"The secret scan of a version published before its scan found possible secrets. The version stays published until a member publishes a fixed or earlier one. Counts and rule ids only (`metadata.findingCount`, `metadata.reasons`, `metadata.rules`), never file content.",
	},
	{
		key: "project.instructions.deferred_scan_incomplete",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.deferred_scan_incomplete",
		description:
			"The secret scan of a version published before its scan could not finish, so the version was not fully checked. `metadata.reason` says whether the scan failed after its retries or its workflow stopped before recording a result. When the scan could not read some files, `metadata.reasons` counts them under `scan_failed`, next to anything it found in the rest (`metadata.findingCount`, `metadata.rules`); never a path or file content.",
	},
	{
		key: "project.instructions.pull_request_branch_updated",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.pull_request_branch_updated",
		description:
			"An established push on a member's proposal branch — a change added or withdrawn (`metadata.kind`), confirmed directly or by observing the pull request (`metadata.recovered: true`) — or the branch was retired or stopped being tracked (`metadata.change`). Never the pull request itself opening, merging or closing: those are separate actions. `metadata.branchId` names the branch.",
	},
	{
		key: "project.instructions.committed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.instructions.committed",
		description:
			"A member committed to the synced branch of a repository-backed project from Fabric, as one commit authored as them. A revert of an earlier commit is recorded the same way, with `metadata.revertOf` naming the commit it undid. `metadata.sha` and `metadata.ref` name the commit and branch and `metadata.fileCount` how many files it touched; never a path, a message or file content. The resource is the snapshot the commit was made from, or, for a revert, the commit itself (`project_instruction_commit`).",
	},
	{
		key: "project.instructions.commit_fell_back_to_pull_request",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.commit_fell_back_to_pull_request",
		description:
			"A member's commit to the synced branch was not pushed, because the branch refused it (`metadata.reason` is `protected`) or kept moving (`busy`), so the same change was opened as a pull request instead. `metadata.operationId` names the pull-request operation; the pull request itself opening is a separate action.",
	},
	{
		key: "project.instructions.repository_migration_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_migration_started",
		description:
			"Started moving a project's uploaded coding instructions into a repository: one pull request carries the published files, and the project switches to syncing from that folder once it merges. The resource names the repository; `metadata.provider`, `metadata.ref` and `metadata.folder` say where, `metadata.fileCount` how many files, and `metadata.snapshotId` and `metadata.branchId` name the proposal and its branch. Never a file path or file content. The instructions stay uploaded, and every change to them is paused, until the move ends.",
	},
	{
		key: "project.instructions.consolidation_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.consolidation_started",
		description:
			"Created a separate instructions repository for a project and started moving or copying the AI tool files of its code repository there: one commit on the new repository and Coding Instructions read from it. A move (`metadata.mode` MOVE) also opens a pull request removing the files from the code repository; a copy (COPY) leaves the code repository untouched. The resource names the new repository; `metadata.sourceRepository` names the code repository and `metadata.fileCount` how many files. Never a file path or file content.",
	},
	{
		key: "project.instructions.consolidation_cleanup_merged",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.consolidation_cleanup_merged",
		description:
			"Merged, from Fabric and after a confirmation, the pull request that removes the AI tool files from a project's code repository once they moved to its instructions repository. The resource names the code repository; `metadata.pullRequest` is the pull request number, `metadata.mergeMethod` how it merged and `metadata.fileCount` how many files it removes. Never a file path, file content or a token.",
	},
	{
		key: "project.instructions.consolidation_retried",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.consolidation_retried",
		description:
			"Started a failed move or copy of a code repository's AI tool files again, on the instructions repository it already created. The resource names that repository; `metadata.mode` is MOVE or COPY. Never a file path or file content.",
	},
	{
		key: "project.instructions.consolidation_synced",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.consolidation_synced",
		description:
			"Started a one-way sync of copied AI tool files from a project's code repository into its instructions repository: the copied files are updated or removed there in one commit, and the code repository is only read. The resource names the instructions repository; `metadata.syncNumber` counts the copy's syncs and `metadata.fileCount` how many files the copy tracks. Never a file path or file content.",
	},
	{
		key: "project.instructions_access.granted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions_access.granted",
		description:
			"Gave a project member read access to the project's coding-instructions repository so they can install the instructions plugin: membership of the project's GitHub team on an organization repository, or a collaborator invitation on a personal one. GitHub may send an invitation the member must accept first. The resource is the member's grant; `metadata.githubLogin` and `metadata.repository` say who and where. Never a token.",
	},
	{
		key: "project.instructions_access.revoked",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions_access.revoked",
		description:
			"Took back read access to the coding-instructions repository that Fabric had granted a member. Access the member had before Fabric granted any is never removed. `metadata.githubLogin` and `metadata.repository` say who and where. Never a token.",
	},
	{
		key: "project.instructions_access.failed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions_access.failed",
		description:
			"A grant or revoke of read access to the coding-instructions repository failed at GitHub; the person who acted was shown GitHub's reason. `metadata.githubLogin` and `metadata.repository` say who and where. Never a token.",
	},
	{
		key: "project.instructions.repository_migration_canceled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_migration_canceled",
		description:
			"A move of uploaded coding instructions into a repository ended without its files landing. `metadata.reason` is `canceled` (a member canceled it), `pull_request_closed` (its pull request was closed without merging, or merged into a branch the sync does not read), `switched_to_uploads` (a member switched the project back to upload mode, the way out of a move that was switching over or blocked) or `integration_disconnected` (the repository was disconnected); those last two also carry `metadata.state`, the stage the move was in. The actor is the member who acted, and the system when the pull request ended on its own or the repository was disconnected. The instructions stay uploaded and the sync the move created is removed. A move that failed before it had a pull request (`start_failed`) writes no row.",
	},
	{
		key: "project.instructions.repository_migration_completed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.instructions.repository_migration_completed",
		description:
			"A move of uploaded coding instructions into a repository finished, recorded in two steps. `metadata.stage` `switched` is the merged pull request switching the project to syncing from that folder; `synced` is the first sync from the repository taking effect, which ends the move. The actor is the member who started the move; `metadata.startedAt` says when, and the `synced` row's `metadata.snapshotId` names the version that sync published.",
	},
	// ---- Feature / story ------------------------------------------------
	{
		key: "story.created",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.created",
		description:
			"New feature created (a.k.a. UserStory in the backend, displayed as F-XXX in the app).",
	},
	{
		key: "story.updated",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.updated",
		description:
			"Feature title, description, or any structured field edited.",
	},
	{
		key: "story.reprioritized",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.reprioritized",
		description:
			"An AI re-prioritization run over the project's work items — recorded even when it changed nothing. `metadata.considered` and `metadata.changed` carry the counts; per-item band moves live in each item's priority history.",
	},
	{
		key: "story.deleted",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.deleted",
		description: "Feature deleted from the project.",
	},
	{
		key: "story.status_changed",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.status_changed",
		description:
			"Feature status moved between workflow columns. `metadata.from` and `metadata.to` carry the before/after states.",
	},
	{
		key: "story.pm_pushed",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.pm_pushed",
		description:
			"Feature synced to a PM tool (Jira / Linear / GitHub Projects). The external id appears in `metadata`.",
	},
	{
		key: "document_assistant.conversation.created",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.document_assistant.conversation.created",
		description:
			"A feature-editor AI assistant conversation was started for a document.",
	},
	{
		key: "document_assistant.conversation.renamed",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.document_assistant.conversation.renamed",
		description: "An assistant conversation was renamed.",
	},
	{
		key: "document_assistant.conversation.archived",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.document_assistant.conversation.archived",
		description: "An assistant conversation was archived.",
	},
	{
		key: "document_assistant.conversation.deleted",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.document_assistant.conversation.deleted",
		description: "An assistant conversation was deleted.",
	},
	{
		key: "document_assistant.conversation.spilled",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.document_assistant.conversation.spilled",
		description:
			"An assistant conversation hit its turn cap and spilled into a linked continuation conversation. `metadata` links the two.",
	},
	{
		key: "document_assistant.conversation.visibility_changed",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.document_assistant.conversation.visibility_changed",
		description:
			"An assistant conversation was toggled between shared and private visibility.",
	},
	// ---- Audit ----------------------------------------------------------
	{
		key: "audit.viewed",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.audit.viewed",
		description:
			"A user opened the audit log viewer for an org or personal scope. Captures who looked at the trail.",
	},
	{
		key: "audit.exported",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.audit.exported",
		description:
			"Audit data exported to CSV or NDJSON. The metadata carries the row count, format, and the filter snapshot used.",
	},
	{
		key: "audit.retention.purged",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.audit.retention.purged",
		description:
			"Scheduled retention job purged rows older than the configured window. `metadata.rowsDeleted` carries the count.",
	},
	{
		key: "audit.api_request",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.audit.api_request",
		description:
			"A REST API call against `/api/v1/*` succeeded. Records the route, status, and rate-limit headers — useful for confirming SDK / CLI usage.",
	},
	{
		key: "userActivity.viewed",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.userActivity.viewed",
		description:
			"A user opened the User Activity dashboard (org member list or a single member's login history). `metadata.endpoint` distinguishes the two, and `metadata.targetUserId` names the viewed member for the history view.",
	},
	{
		key: "prompt.deletion_impact_viewed",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.prompt.deletion_impact_viewed",
		description:
			"A platform administrator previewed what deleting a system prompt would remove, across every tenant on the platform rather than only their own. `metadata` carries the totals they were shown \u2014 how many prompt rows share the key, how many bindings and document types go with them, how many organizations and how many people with a personal override are affected \u2014 and names none of them.",
	},
	{
		key: "prompt.system_deleted",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.prompt.system_deleted",
		description:
			"A platform administrator deleted a system prompt. Every prompt row carrying the same key goes together, along with the bindings that hung off their versions in any organization or personal library. `metadata` carries what was actually removed \u2014 not the preview shown beforehand \u2014 and whether the key was recorded as retired, which is what stops a later catalogue seed recreating the prompt.",
	},
	{
		key: "time.report_exported",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.report_exported",
		description:
			"Someone exported time entries as a CSV for their own time, a project, an organization or everything they had permission to export. The audit row records the scope, date range, filters and row count, not the time entries.",
	},
	{
		key: "time.query_saved",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.query_saved",
		description:
			"Someone saved a private or project-shared time query. The audit row records the query ID, not its name, filters or time entries.",
	},
	{
		key: "time.query_deleted",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.query_deleted",
		description:
			"Someone deleted a saved time query. This removes the saved filters but does not delete any time entries.",
	},
	{
		key: "time.query_favorite_changed",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.query_favorite_changed",
		description:
			"Someone added a saved time query to their favorites or removed it from their favorites.",
	},
	{
		key: "time.access_requested",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.access_requested",
		description:
			"A project member asked to view another member's time entries in that project. The request does not grant access.",
	},
	{
		key: "time.access_approved",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.access_approved",
		description:
			"A project member approved a request to share their time entries. The audit details record the approved start date and whether CSV export was allowed.",
	},
	{
		key: "time.access_denied",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.access_denied",
		description:
			"A project member declined a request to share their time entries. No access was granted.",
	},
	{
		key: "time.access_revoked",
		categoryId: "audit",
		labelKey: "settings.auditLog.actions.time.access_revoked",
		description:
			"One of the two members ended a time-sharing request or approval for the project.",
	},
	// ---- Admin / staff --------------------------------------------------
	{
		key: "admin.auditLog.viaApiKey",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.admin.auditLog.viaApiKey",
		description:
			"Fabric staff queried a customer's audit log via the admin explorer, using an API key the customer provided. The acting admin and the targeted tenant are both captured.",
	},
	// ---- Errors ---------------------------------------------------------
	{
		key: "error.permission_denied",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.permission_denied",
		description:
			"A request reached a procedure the caller is not authorized to invoke. The procedure path lives in `metadata.path`.",
	},
	{
		key: "error.not_found",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.not_found",
		description:
			"A request targeted a resource that does not exist (or that the caller cannot see under XOR isolation).",
	},
	{
		key: "error.validation",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.validation",
		description:
			"Input failed the Zod schema validation step before reaching the handler.",
	},
	{
		key: "error.rate_limited",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.rate_limited",
		description:
			"Caller exceeded the rate-limit budget (e.g., 600 req/min for the auditExternal preset).",
	},
	{
		key: "error.unavailable",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.unavailable",
		description:
			"A required dependency (DB, Temporal, LLM provider, etc.) was unreachable and the request short-circuited.",
	},
	{
		key: "error.timeout",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.timeout",
		description:
			"The procedure took longer than the configured ceiling and was aborted.",
	},
	{
		key: "error.conflict",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.conflict",
		description:
			"A concurrent write produced a state collision (optimistic-lock failure or duplicate key).",
	},
	{
		key: "error.internal",
		categoryId: "error",
		labelKey: "settings.auditLog.actions.error.internal",
		description:
			"An unhandled exception bubbled to the error-mapping middleware. The correlation id links this row to the traceback in App Insights.",
	},
	// ---- Incidents ------------------------------------------------------
	{
		key: "incident.fired",
		categoryId: "incident",
		labelKey: "settings.auditLog.actions.incident.fired",
		description:
			"A monitoring rule started firing — error-rate alert, integration probe failure, or component health regression.",
	},
	{
		key: "incident.re_fired",
		categoryId: "incident",
		labelKey: "settings.auditLog.actions.incident.re_fired",
		description:
			"An auto-resolved incident re-opened because the underlying signal breached again before the cool-down window expired.",
	},
	{
		key: "incident.acknowledged",
		categoryId: "incident",
		labelKey: "settings.auditLog.actions.incident.acknowledged",
		description:
			"An admin clicked Acknowledge — paging stops while the incident stays open. The actor is the admin who claimed it.",
	},
	{
		key: "incident.commented",
		categoryId: "incident",
		labelKey: "settings.auditLog.actions.incident.commented",
		description:
			"An admin added a note to an incident. The note text is in `metadata.note` and forms part of the post-mortem trail.",
	},
	{
		key: "incident.auto_resolved",
		categoryId: "incident",
		labelKey: "settings.auditLog.actions.incident.auto_resolved",
		description:
			"Incident auto-cleared after the recovery hysteresis window saw the signal healthy for the required duration.",
	},
	{
		key: "incident.manual_resolved",
		categoryId: "incident",
		labelKey: "settings.auditLog.actions.incident.manual_resolved",
		description:
			"An admin manually resolved the incident from the dialog. Resolve note (if any) lives in `metadata.note`.",
	},
	// ---- Weave / CodingRun sessions -------------------------------------
	{
		key: "weave.session.terminated_on_exit",
		categoryId: "weave",
		labelKey: "settings.auditLog.actions.weave.session.terminated_on_exit",
		description:
			"Background Agent control-plane session torn down because the owning orchestrator or coding-run workflow finished (success, failure, OAuth-block, cancel, exception). `metadata.exitReason` carries the workflow's chosen terminal state and `metadata.runDurationMs` the total run time.",
	},
	{
		key: "weave.session.terminated_stale",
		categoryId: "weave",
		labelKey: "settings.auditLog.actions.weave.session.terminated_stale",
		description:
			"Watchdog cron killed a Weave or coding-run row that exceeded `WEAVE_MAX_RUN_MINUTES` / `CODING_RUN_MAX_MINUTES`. Fires when the orchestrator's polite teardown never ran (worker crash, force-terminate, control-plane hang). `metadata.runDurationMs` shows how long the row had been non-terminal.",
	},
	// ---- Newsletter approval gate ---------------------------------------
	{
		key: "newsletter.approval.required_changed",
		categoryId: "newsletter",
		labelKey:
			"settings.auditLog.actions.newsletter.approval.required_changed",
		description:
			"A project OWNER turned the release-notes approval gate on or off. When on, every send is held for reviewer sign-off before delivery.",
	},
	{
		key: "newsletter.screenshots.changed",
		categoryId: "newsletter",
		labelKey: "settings.auditLog.actions.newsletter.screenshots.changed",
		description:
			"Someone turned release-notes images on or off. When on, reviewers can attach images to a held send, and approved images are published under public links in the email.",
	},
	{
		key: "newsletter.screenshots.environment_changed",
		categoryId: "newsletter",
		labelKey:
			"settings.auditLog.actions.newsletter.screenshots.environment_changed",
		description:
			"Someone chose or cleared the environment release-notes screenshots are captured from. Choosing one records their confirmation that it shows sample data only, and lets Fabric sign in there with its stored credential.",
	},
	{
		key: "newsletter.screenshots.capture_started",
		categoryId: "newsletter",
		labelKey:
			"settings.auditLog.actions.newsletter.screenshots.capture_started",
		description:
			"A reviewer started a screenshot capture for a held newsletter, new or again. Fabric signs in to the capture environment and drives a browser there; each newsletter allows a limited number of captures.",
	},
	{
		key: "newsletter.screenshots.unpublished",
		categoryId: "newsletter",
		labelKey:
			"settings.auditLog.actions.newsletter.screenshots.unpublished",
		description:
			"Someone removed the published images of a sent newsletter. The images disappear from emails already delivered and from the archive.",
	},
	{
		key: "newsletter.organization_distribution.changed",
		categoryId: "newsletter",
		labelKey:
			"settings.auditLog.actions.newsletter.organization_distribution.changed",
		description:
			"Someone turned sending release notes to the entire organization on or off. Turning it off removes the people it added.",
	},
	{
		key: "newsletter.send.approved",
		categoryId: "newsletter",
		labelKey: "settings.auditLog.actions.newsletter.send.approved",
		description:
			"A reviewer approved a held newsletter draft, clearing it for delivery.",
	},
	{
		key: "newsletter.send.rejected",
		categoryId: "newsletter",
		labelKey: "settings.auditLog.actions.newsletter.send.rejected",
		description:
			"A reviewer rejected a held newsletter draft — it will not be sent. `metadata.rejectionReason` carries the reviewer's optional note.",
	},
	// ---- Daily Brief release-notes curation -----------------------------
	{
		key: "dailyBrief.releaseNote.hidden",
		categoryId: "dailyBrief",
		labelKey: "settings.auditLog.actions.dailyBrief.releaseNote.hidden",
		description:
			"A project OWNER hid a PR from the Daily Brief's Release Notes panel. The PR is excluded from future generations until unhidden.",
	},
	{
		key: "dailyBrief.releaseNote.unhidden",
		categoryId: "dailyBrief",
		labelKey: "settings.auditLog.actions.dailyBrief.releaseNote.unhidden",
		description:
			"A project OWNER restored a previously hidden PR to the Daily Brief's Release Notes panel.",
	},
	{
		key: "project.invitation.widget_dismissed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.invitation.widget_dismissed",
		description:
			"A member dismissed the pending-invitation prompt on the project dashboard. The invitation itself is untouched.",
	},
	{
		key: "story.auto_hidden",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.auto_hidden",
		description:
			"Fabric hid a feature from the roadmap automatically — no person chose this, so look here before assuming someone removed it.",
	},
	{
		key: "story.auto_unhidden",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.auto_unhidden",
		description:
			"Fabric restored a previously auto-hidden feature to the roadmap once the condition that hid it cleared.",
	},
	{
		key: "story.pm_ticket_unlinked",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.pm_ticket_unlinked",
		description:
			"The link between a Fabric feature and its ticket in the connected PM tool was removed. Later syncs will not update that ticket.",
	},
	{
		key: "story.pm_flag_missing_auto_dismissed",
		categoryId: "story",
		labelKey:
			"settings.auditLog.actions.story.pm_flag_missing_auto_dismissed",
		description:
			"Fabric cleared its own 'PM card missing' warning after the ticket reappeared, without anyone acting on it.",
	},
	{
		key: "story.pm_status_synced",
		categoryId: "story",
		labelKey: "settings.auditLog.actions.story.pm_status_synced",
		description:
			"Fabric moved a feature or bug to the status its linked PM ticket maps to, because the project keeps status in sync with its PM tool. No person made this move.",
	},
	{
		key: "atlas.analysis.requested",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.analysis.requested",
		description:
			"Someone started a code-understanding analysis run for a connected repository.",
	},
	{
		key: "atlas.analysis.cancelled",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.analysis.cancelled",
		description:
			"A running Atlas analysis was cancelled before it finished. Partial results may remain.",
	},
	{
		key: "atlas.analysis.completed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.analysis.completed",
		description:
			"An Atlas analysis finished and its graph was published to the project. `metadata.usageTotal` is the model tokens the run used and `metadata.costMicroUsd` what they cost.",
	},
	{
		key: "atlas.analysis.failed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.analysis.failed",
		description:
			"An Atlas analysis stopped with an error — commonly repository access or clone failure. The stored graph is unchanged.",
	},
	{
		key: "atlas.node.regenerated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.node.regenerated",
		description:
			"The AI description for one Atlas node was regenerated, replacing the previous text.",
	},
	{
		key: "atlas.node.edited",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.node.edited",
		description:
			"A person edited an Atlas node by hand, overriding what the analysis produced.",
	},
	{
		key: "atlas.edge.edited",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.edge.edited",
		description: "A person edited a relationship between two Atlas nodes.",
	},
	{
		key: "atlas.edge.created",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.edge.created",
		description:
			"A person added a relationship the analysis did not infer.",
	},
	{
		key: "atlas.edge.deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.edge.deleted",
		description:
			"A person removed a relationship from the Atlas graph. It can be restored.",
	},
	{
		key: "atlas.edge.restored",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.edge.restored",
		description: "A previously deleted Atlas relationship was restored.",
	},
	{
		key: "atlas.branch.changed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.branch.changed",
		description:
			"The branch Atlas indexes was changed. This does not affect which branch testing reads CI results from.",
	},
	{
		key: "atlas.branches.pinned",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.atlas.branches.pinned",
		description:
			"The set of branches Atlas keeps indexed was pinned, so later default-branch changes do not silently move the index.",
	},
	{
		key: "backlog.proposal.cancelled",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.backlog.proposal.cancelled",
		description:
			"A person cancelled an in-flight AI backlog proposal before it was applied.",
	},
	{
		key: "backlog.proposal.timed_out",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.backlog.proposal.timed_out",
		description:
			"An AI backlog proposal was abandoned by the watchdog after running too long. Nothing was applied.",
	},
	{
		key: "backlog.recurring_errors.scan_failed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.backlog.recurring_errors.scan_failed",
		description:
			"The scheduled recurring-error scan could not read the project's log source, or could not file a bug proposal for a recurring error.",
	},
	{
		key: "newsletter.widget.enabled",
		categoryId: "newsletter",
		labelKey: "settings.auditLog.actions.newsletter.widget.enabled",
		description:
			"The public subscribe widget was turned on, making its token-authenticated endpoint reachable.",
	},
	{
		key: "newsletter.widget.disabled",
		categoryId: "newsletter",
		labelKey: "settings.auditLog.actions.newsletter.widget.disabled",
		description:
			"The public subscribe widget was turned off. Existing subscribers are unaffected.",
	},
	{
		key: "newsletter.widget.token_rotated",
		categoryId: "newsletter",
		labelKey: "settings.auditLog.actions.newsletter.widget.token_rotated",
		description:
			"The widget's token was rotated. Any embed still using the old token stops working immediately.",
	},
	{
		key: "mcp.config.created",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.mcp.config.created",
		description:
			"A Model Context Protocol server configuration was added, giving Fabric a new external tool connection.",
	},
	{
		key: "mcp.config.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.mcp.config.updated",
		description:
			"An MCP server configuration was changed — endpoint, credentials or enablement.",
	},
	{
		key: "mcp.config.deleted",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.mcp.config.deleted",
		description:
			"An MCP server configuration was removed. Features depending on it stop working.",
	},
	{
		key: "mcp.session.organization_denied",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.mcp.session.organization_denied",
		description:
			"A protocol request named an organization its caller does not belong to, and was refused. The row records the attempt, since a refused request never reaches a tenant-scoped query and would otherwise leave no trace.",
	},
	{
		key: "mcp.tool.argument_type_denied",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.mcp.tool.argument_type_denied",
		description:
			"A platform tool refused an argument with the wrong JSON type. The record identifies the tool, argument path, types, entry point, and credential kind.",
	},
	{
		key: "decision.override_accepted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.decision.override_accepted",
		description:
			"Someone accepted an override of a previously settled project decision, replacing the recorded outcome.",
	},
	{
		key: "featureFlag.updated",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.featureFlag.updated",
		description:
			"An administrator changed a feature flag, altering what is available to users without a deploy.",
	},
	{
		key: "featureFlag.reset",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.featureFlag.reset",
		description:
			"An administrator reset a feature flag to its default value.",
	},
	{
		key: "featureFlag.cleanupExemptionUpdated",
		categoryId: "admin",
		labelKey:
			"settings.auditLog.actions.featureFlag.cleanupExemptionUpdated",
		description:
			"An instance administrator exempted a feature flag from cleanup review or ended its exemption.",
	},
	{
		key: "featureFlag.retentionPolicyUpdated",
		categoryId: "admin",
		labelKey:
			"settings.auditLog.actions.featureFlag.retentionPolicyUpdated",
		description:
			"An instance administrator changed the deployment-wide feature flag retention period.",
	},
	{
		key: "featureFlag.newFlagsReviewed",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.featureFlag.newFlagsReviewed",
		description:
			"An instance administrator acknowledged feature flags that an upgrade added in the off state. Their state did not change.",
	},
	{
		key: "featureFlag.orgUpdated",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.featureFlag.orgUpdated",
		description:
			"An administrator enabled or disabled a feature flag for a single organization, overriding the deployment-wide value for it alone.",
	},
	{
		key: "featureFlag.orgReset",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.featureFlag.orgReset",
		description:
			"An administrator cleared an organization's feature-flag override, so it follows the deployment-wide value again.",
	},
	{
		key: "statusUpdate.published",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.statusUpdate.published",
		description:
			"An administrator published a platform status announcement, visible to every customer on the System Health page.",
	},
	{
		key: "statusUpdate.revised",
		categoryId: "admin",
		labelKey: "settings.auditLog.actions.statusUpdate.revised",
		description:
			"An administrator added a progress update to a published status announcement, changing what customers are told.",
	},
	{
		key: "project.glossy_edition.build_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.glossy_edition.build_started",
		description:
			"A Glossy Version Export build was claimed and started for a Proposal or Business Case.",
	},
	{
		key: "project.glossy_edition.built",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.glossy_edition.built",
		description:
			"A Glossy edition build finished successfully and the edition's content was published.",
	},
	{
		key: "project.glossy_edition.build_failed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.glossy_edition.build_failed",
		description:
			"A Glossy edition build failed; the row carries a fixed error code rather than free text.",
	},
	{
		key: "project.glossy_edition.opportunities_detected",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.glossy_edition.opportunities_detected",
		description:
			"An editor ran Align-first detection and Fabric proposed visual opportunities for a Proposal or Business Case.",
	},
	{
		key: "project.glossy_edition.visual_regenerated",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.glossy_edition.visual_regenerated",
		description:
			"A member asked Fabric to regenerate one visual in a Glossy edition.",
	},
	{
		key: "project.glossy_edition.visual_reviewed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.glossy_edition.visual_reviewed",
		description:
			"A member accepted or rejected one visual in a Glossy edition during review.",
	},
	{
		key: "project.parlume.session_started",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.session_started",
		description:
			"A project administrator started a Parlume meeting session with a selected project agent.",
	},
	{
		key: "project.parlume.session_stopped",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.session_stopped",
		description:
			"A project administrator requested that Parlume leave a meeting and finalize its session.",
	},
	{
		key: "project.parlume.speech_stopped",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.speech_stopped",
		description:
			"A project member stopped the answer Parlume was giving in a meeting, from the Parlume page.",
	},
	{
		key: "project.parlume.listening_paused",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.listening_paused",
		description:
			"A project member paused Parlume's listening in a meeting, from the Parlume page. While paused, Parlume hears and stores nothing.",
	},
	{
		key: "project.parlume.listening_resumed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.listening_resumed",
		description:
			"A project member let Parlume listen again in a meeting, from the Parlume page.",
	},
	{
		key: "project.parlume.reading_continued",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.reading_continued",
		description:
			"A project member asked Parlume to read the next part of a long chat post aloud in a meeting, from the Parlume page.",
	},
	{
		key: "project.parlume.suggestion_spoken",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.suggestion_spoken",
		description:
			"A project member had Parlume say one of its suggestions in a meeting, from the Parlume page. Refused while a guest is in the meeting.",
	},
	{
		key: "project.parlume.suggestion_dismissed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.parlume.suggestion_dismissed",
		description:
			"A project member dismissed one of Parlume's suggestions on the Parlume page. It is no longer listed for anyone.",
	},
	{
		key: "project.parlume.session_deleted",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.session_deleted",
		description:
			"The person who invited Parlume, or a project manager, deleted a finished meeting's transcript, requests and suggestions. The meeting notes stay.",
	},
	{
		key: "project.parlume.notes_regenerated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.notes_regenerated",
		description:
			"The person who invited Parlume, or a project manager, had a finished meeting's notes written again from its transcript. The new notes replace the earlier ones for everyone who reads them.",
	},
	{
		key: "project.parlume.action_item_proposed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.parlume.action_item_proposed",
		description:
			"A member who may read a meeting's transcript proposed an action item from its Parlume notes as a ticket. The proposal waits in the Proposal Inbox for approval and links to the transcript line, without a copy of the transcript.",
	},
	{
		key: "project.parlume.confidential_marked",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.parlume.confidential_marked",
		description:
			"A project member marked a Parlume meeting confidential from the Parlume page: from that moment while Parlume was in the meeting, or the whole meeting once it was over. Its notes, requests, suggestions and transcript then read only for the people Fabric confirmed in the meeting and the project's managers.",
	},
	{
		key: "project.parlume.confidential_cleared",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.parlume.confidential_cleared",
		description:
			"The person who invited Parlume, or a project manager, ended a meeting's confidential part or removed its confidential mark from the Parlume page.",
	},
	{
		key: "project.parlume.auto_join_changed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.auto_join_changed",
		description:
			"A project administrator turned Parlume's automatic joining of a linked meeting series on or off, with the mode, suggestions and recap, and who sees them, that its joins use.",
	},
	{
		key: "project.parlume.action_confirmed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.action_confirmed",
		description:
			"A project member confirmed a change Parlume proposed in a meeting. The change runs with that member's permissions, and its result is recorded in Parlume history.",
	},
	{
		key: "project.parlume.action_executed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.action_executed",
		description:
			"The agent Fabric Parlume ran a change a project member confirmed, as that member. The row records whether the change was made and any work item it created, never the meeting's words.",
	},
	{
		key: "project.parlume.action_dismissed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.action_dismissed",
		description:
			"A project member dismissed a change Parlume proposed in a meeting. Nothing was changed.",
	},
	{
		key: "project.parlume.attendee_allowed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.attendee_allowed",
		description:
			"A project Editor or Admin who was in a meeting allowed one participant Parlume could not confirm, for that meeting only, and Parlume rejoined it. The participant gets no access to Fabric or the project. The row names the participant as the meeting showed them, never the link.",
	},
	{
		key: "project.parlume.request_answered",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.parlume.request_answered",
		description:
			"The agent Fabric Parlume answered a request in a meeting, reading project data with the access of the person who invited it. The row records the outcome and the tools used, never the question or the answer.",
	},
	{
		key: "project.recipient_brand.fetched",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.recipient_brand.fetched",
		description:
			"Fabric fetched brand colors and a logo from a recipient's own website for a Glossy edition — the host and outcome only, never page content.",
	},
	{
		key: "project.recipient_brand.updated",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.recipient_brand.updated",
		description:
			"A member confirmed a fetched or uploaded logo and colors as the project's recipient brand.",
	},
	{
		key: "org.brand_kit.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.brand_kit.updated",
		description:
			"An organization's brand kit — its accent colors and guidance text for Glossy exports — was changed.",
	},
	{
		key: "org.brand_kit.site_fetched",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.brand_kit.site_fetched",
		description:
			"Fabric fetched the brand colors an organization's own website declares, for its Proposals — the host and outcome only, never page content.",
	},
	{
		key: "project.document_analysis.responded",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_analysis.responded",
		description:
			"A member confirmed or answered a finding of a Proposal's Internal Analysis; the answer informs later generations as a settled decision. Records the finding key, answer kind and run ids, never the answer text.",
	},
	{
		key: "project.document_analysis.cleared",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.document_analysis.cleared",
		description:
			"A member cleared an answer to a finding of a Proposal's Internal Analysis, so it no longer informs later generations. Records the finding key and answer kind only.",
	},
	{
		key: "project.document_analysis.resolved",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_analysis.resolved",
		description:
			"A member saved a revision that applied a finding's recommendation from a Proposal's Internal Analysis, recording the finding as Resolved. Records the finding key, run id and answer version, never text.",
	},
	{
		key: "project.document_analysis.rerun_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.document_analysis.rerun_started",
		description:
			"A member started a re-run of a Proposal's Internal Analysis over its current content — a model call billed to the organization. Records the new run and the run whose sources it reads.",
	},
	{
		key: "project.proposal_artifact.export_started",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.proposal_artifact.export_started",
		description:
			"A member or a project guest started a PDF or Word export of a client-ready Proposal. Records the format, the export id and whether the starter is a project guest, never the document's content.",
	},
	{
		key: "project.proposal_artifact.section_revised",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.proposal_artifact.section_revised",
		description:
			"A member saved a section of a client-ready Proposal that the AI revised on their own instruction (Revise this section). Records the document version it was revised from and the version saved, never the instruction or the section's text.",
	},
	{
		key: "org.company_context.metadata_updated",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.company_context.metadata_updated",
		description:
			"An admin changed the type label or AI instructions of a company context source — guidance every Proposal and Business Case the organization generates follows. Both values are recorded before and after.",
	},
	{
		key: "weave.session.continuation_requested",
		categoryId: "weave",
		labelKey:
			"settings.auditLog.actions.weave.session.continuation_requested",
		description:
			"A project member requested a follow-up continuation on an existing coding run session, recording the prompt identifier and target execution runtime without storing the raw prompt text.",
	},
	{
		key: "weave.session.recovery_closed",
		categoryId: "weave",
		labelKey: "settings.auditLog.actions.weave.session.recovery_closed",
		description:
			"A project editor closed a coding run with an unknown remote outcome after checking the original server for orphaned work. Closing the record releases the active slot without claiming remote work stopped.",
	},
	{
		key: "weave.session.plan_decided",
		categoryId: "weave",
		labelKey: "settings.auditLog.actions.weave.session.plan_decided",
		description:
			"A project member approved, asked to revise or rejected the plan a Fabric Loop server proposed for a coding run. Records the decision, the checkpoint and the run, never the note.",
	},
	{
		key: "org.agent_execution.admitted",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.agent_execution.admitted",
		description:
			"An agent run passed deployment and quota admission and was recorded for execution. Records the deployment, instance and workflow IDs and whether an idempotency key was supplied, never prompt text.",
	},
	{
		key: "org.agent_execution.cancel_requested",
		categoryId: "org",
		labelKey:
			"settings.auditLog.actions.org.agent_execution.cancel_requested",
		description:
			"An authorized caller requested cancellation of an in-flight managed agent execution. Records the workflow and run IDs, never execution input or output.",
	},
	{
		key: "org.agent_schedule.updated",
		categoryId: "org",
		labelKey: "settings.auditLog.actions.org.agent_schedule.updated",
		description:
			"A member or API caller created, updated or paused a managed agent's recurring run schedule. Records the instance and deployment IDs, whether scheduling is enabled, cron expression and timezone.",
	},
	{
		key: "project.context_quality.binding_configured",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_quality.binding_configured",
		description:
			"A project administrator verified and saved the Databricks destination binding for saved context-quality evaluations, recording whether evaluations are enabled.",
	},
	{
		key: "project.context_quality.binding_disabled",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_quality.binding_disabled",
		description:
			"A project administrator disabled saved context-quality evaluations for the project while retaining its destination binding, saved history and cleanup receipts.",
	},
	{
		key: "project.context_quality.binding_deleted",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_quality.binding_deleted",
		description:
			"A project administrator disconnected the Databricks evaluation destination and permanently deleted the project's saved context-quality evaluation history after runs and snapshot cleanup settled.",
	},
	{
		key: "project.context_quality.run_requested",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_quality.run_requested",
		description:
			"A project member admitted and started a saved context-quality evaluation run against the project's configured Databricks destination. Records the binding ID, never source snapshots.",
	},
	{
		key: "project.context_quality.cancel_requested",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_quality.cancel_requested",
		description:
			"A project member requested cancellation of a saved context-quality evaluation run, recording durable cancellation intent and signaling the evaluation workflow.",
	},
	{
		key: "project.context_source.workspace_document_linked",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.workspace_document_linked",
		description:
			"A workspace document was linked into a project as a live context reference without copying document bytes or widening workspace access. Records the pinned source revision.",
	},
	{
		key: "project.context_source.workspace_document_unlinked",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.context_source.workspace_document_unlinked",
		description:
			"A workspace document link was removed from a project's context sources while leaving the underlying workspace document intact.",
	},
	{
		key: "project.problem_log.status_changed",
		categoryId: "project",
		labelKey:
			"settings.auditLog.actions.project.problem_log.status_changed",
		description:
			"A Problem Log entry moved between Open and Resolved — by a member, or by the system when a resolved problem happened again. Records the previous and new status and the optional note.",
	},
	{
		key: "project.problem_log.reviewed",
		categoryId: "project",
		labelKey: "settings.auditLog.actions.project.problem_log.reviewed",
		description:
			"A member confirmed or dismissed a Problem Log entry Fabric drafted from a meeting. Records the decision, the source type and which fields the reviewer edited, never the edited text.",
	},
];

/**
 * Look up the description for an action key. Falls back to a generic
 * sentence when the action is new and the catalog hasn't been updated
 * yet — better than returning empty so the tooltip never collapses.
 */
export function describeActionKey(key: string): string {
	const entry = AUDIT_ACTIONS.find((a) => a.key === key);
	if (entry) {
		return entry.description;
	}
	return "Custom action emitted by this deployment. See the action key for the originating procedure.";
}

/**
 * Build the catalog grouped by category, preserving `CATEGORY_ORDER`.
 * The help dialog uses this to render section headers.
 */
export function getActionsByCategory(): Array<{
	category: AuditCategory;
	actions: AuditActionEntry[];
}> {
	return CATEGORY_ORDER.map((id) => ({
		category: CATEGORIES[id],
		actions: AUDIT_ACTIONS.filter((a) => a.categoryId === id),
	}));
}
