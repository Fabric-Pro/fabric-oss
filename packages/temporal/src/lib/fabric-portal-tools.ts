/**
 * The Fabric portal tools Parlume's Fabric Agent may use in a meeting, and when
 * a turn needs their schemas.
 *
 * These are the gateway's platform tools: identity, organizations, projects,
 * features, tasks, bugs, documents, contexts, instructions, knowledge search
 * and workspaces. Fabric's agent runtime
 * reaches them only through an acting grant the web app mints for one
 * meeting's project, and the gateway holds that session to this list, to the
 * grant's organization and to that project. The worker offers the model the
 * same list, so each side checks the other. Pure and dependency-free, so the
 * web app, the worker and the workflow sandbox can all read it.
 *
 * The gateway test that reads its own platform tools fails when one is added
 * that is in none of these lists, so a new tool is either given to Parlume or
 * named in {@link FABRIC_PORTAL_EXCLUDED_TOOL_NAMES}, never silently left out.
 */

/**
 * The tools that act on a project and take a `projectId`, which the gateway
 * pins to the meeting's project (and fills in when the call leaves it out).
 */
export const FABRIC_PORTAL_PROJECT_TOOL_NAMES = [
	"fabric_list_projects",
	"fabric_get_project",
	// The accepted Overview, as any reader of the project sees it (Fizzy #2188).
	"fabric_get_project_overview",
	"fabric_update_project",
	"fabric_get_project_statuses",
	"fabric_list_features",
	"fabric_get_feature",
	"fabric_get_feature_decisions",
	"fabric_get_feature_versions",
	"fabric_update_feature_status",
	"fabric_complete_task",
	"fabric_create_feature_task",
	"fabric_create_bug",
	"fabric_create_feature",
	"fabric_update_task",
	"fabric_search_project_knowledge",
	"fabric_list_documents",
	"fabric_get_document",
	"fabric_create_document",
	"fabric_update_document",
	"fabric_list_project_contexts",
	"fabric_list_project_workspace_documents",
	"fabric_read_project_workspace_document",
	"fabric_get_project_context",
	"fabric_inspect_context_quality_source",
	"fabric_evaluate_context_quality",
	"fabric_context_quality_run_capabilities",
	"fabric_create_context_quality_run",
	"fabric_list_context_quality_runs",
	"fabric_get_context_quality_run",
	"fabric_cancel_context_quality_run",
	"fabric_compare_context_quality_runs",
	"fabric_update_project_context",
	"fabric_upsert_project_context",
	"fabric_list_project_instructions",
	"fabric_get_project_instruction",
	"fabric_get_project_instruction_bundle",
	"fabric_instruction_checks",
	"fabric_propose_project_instruction_change",
	"fabric_add_instruction_lesson",
	// Coding Instructions sets (spec 2026-11-11 §4.4): the agent manages a
	// project's sets as a person does in the tab, under the acting person's
	// live INSTRUCTION_UPDATE.
	"fabric_list_instruction_sets",
	"fabric_create_instruction_set",
	"fabric_update_instruction_set",
	"fabric_delete_instruction_set",
] as const;

/**
 * The tools that have no project to pin: they answer for the person in the
 * grant's organization (who they are, which organizations, a new project and
 * their workspaces). The gateway holds them to that user and organization, and
 * refuses a switch to another organization.
 */
export const FABRIC_PORTAL_TENANT_TOOL_NAMES = [
	"fabric_get_identity",
	"fabric_list_organizations",
	"fabric_switch_organization",
	"fabric_create_project",
	"fabric_list_workspaces",
	"fabric_get_workspace",
	"fabric_get_workspace_document",
	"fabric_query_workspace",
] as const;

export const FABRIC_PORTAL_TOOL_NAMES: readonly string[] = [
	...FABRIC_PORTAL_PROJECT_TOOL_NAMES,
	...FABRIC_PORTAL_TENANT_TOOL_NAMES,
];

/**
 * The inviter's own workspaces. The gateway serves them to a session pinned to
 * a project, as listed above, but a meeting turn is never offered them: a
 * meeting answer draws on the meeting's project, and anyone who can speak in
 * the meeting would hear what the inviter's workspaces hold.
 */
export const FABRIC_MEETING_WITHHELD_TOOL_NAMES: readonly string[] = [
	"fabric_list_workspaces",
	"fabric_get_workspace",
	"fabric_get_workspace_document",
	"fabric_query_workspace",
];

/**
 * The gateway's platform tools Parlume never gets, whatever its grant: the
 * three that manage delegated authority, and the memory and external project
 * connection reads, which have their own review path. Anything
 * the gateway adds belongs in this list or in the two above.
 */
export const FABRIC_PORTAL_EXCLUDED_TOOL_NAMES: readonly string[] = [
	// Work item categories are set while refining a backlog, not during a
	// meeting; keep them off the meeting's tool budget.
	"fabric_list_categories",
	"fabric_resolve_category_value",
	"fabric_set_feature_categories",
	"fabric_fill_feature_categories",
	"fabric_refill_categories",
	"fabric_get_category_refill",
	"fabric_update_category",
	// Investigating a backlog proposal spends AI credits on review work, not
	// on a meeting.
	"fabric_investigate_proposal",
	"fabric_get_proposal_investigation",
	"fabric_pre_investigate_feature",
	"fabric_get_feature_pre_investigation",
	"fabric_suggest_category_instruction",
	// Settings search spends AI credits on an explicit user's configuration query.
	"fabric_search_project_settings",
	// A prototype run spends the requester's AI credits and adds a page to the
	// feature; a person starts it, never a meeting turn (Fizzy #2611).
	"fabric_generate_prototype",
	"fabric_get_prototype_run",
	"fabric_read_publishing_topic",
	"fabric_update_publishing_topic",
	"fabric_list_implementation_candidates",
	"fabric_dismiss_implementation_candidate",
	"fabric_list_cross_project_draft_sources",
	"fabric_generate_cross_project_draft",
	// Dashboard reads use the caller's private grant and explicit user consent.
	"fabric_get_project_dashboard_status",
	"fabric_draft_project_dashboard_summary",
	"fabric_draft_project_dashboard",
	// The inviter's own AI chats and connected servers: anyone who can speak in
	// the meeting would hear them, and the meeting needs neither.
	"fabric_list_chats",
	"fabric_list_connected_servers",
	"fabric_link_workspace_document",
	"fabric_unlink_workspace_document",
	// Caller-owned exports and saved-run controls need an explicit user connection;
	// they do not extend the runtime service grant or attach private context automatically.
	"fabric_assemble_project_context",
	"fabric_inspect_agent_run_result",
	"fabric_check_agent_run_result",
	"fabric_list_agent_runs",
	"fabric_search_agent_runs",
	"fabric_get_agent_run",
	"fabric_cancel_agent_run",
	"fabric_get_agent_run_schedule",
	"fabric_set_agent_run_schedule",
	"fabric_list_project_pm_assigned_items",
	"fabric_get_project_pm_item_snapshots",
	"fabric_list_project_pm_work_item_types",
	"fabric_get_project_pm_connection",
	"fabric_list_project_pm_members",
	"fabric_get_project_work_item_counts",
	"fabric_request_authority",
	"fabric_revoke_authority",
	"fabric_check_authority",
	"fabric_memory_targets",
	"fabric_memory_read",
	"fabric_memory_write",
	"fabric_memory_write_status",
	// A project's reports: generating one spends the report owner's AI credits
	// and only the owner may start it, and they are created and their
	// instructions changed from a person's chat or the report page, so a
	// meeting's grant reaches none of the report tools.
	"fabric_list_project_reports",
	"fabric_list_report_templates",
	"fabric_create_project_report",
	"fabric_generate_report",
	"fabric_get_report_content",
	"fabric_update_report_prompt",
	// The Coding Instructions plugin's own tools (specs/2026-10-21-ai-artifacts-hub):
	// a person's coding tool uses them, the agent runtime does not.
	"fabric_change_instructions",
	"fabric_rules_for",
	"fabric_list_code_repositories",
	// Copying or moving a code repository's AI files into a new repository, a
	// copy's sync and a move's cleanup pull request (specs/2026-12-01-copy-
	// ai-files): repository administration a person starts, never a meeting turn.
	"fabric_get_instruction_ai_files",
	"fabric_preview_instruction_ai_files",
	"fabric_start_instruction_ai_files",
	"fabric_sync_instruction_ai_files",
	"fabric_retry_instruction_ai_files",
	"fabric_get_instruction_ai_files_cleanup_pr",
	"fabric_merge_instruction_ai_files_cleanup_pr",
	"fabric_semantic_search",
	"fabric_knowledge_types",
	"fabric_knowledge_add",
	"fabric_knowledge_search",
	"fabric_knowledge_topic",
	"fabric_knowledge_topics",
	// Undecided Overview recommendations are AI proposals only a person who
	// may edit the project reviews; anyone who can speak in a meeting would
	// hear them as if they were facts (Fizzy #2188).
	"fabric_list_project_overview_recommendations",
];

const PORTAL_TOOLS: ReadonlySet<string> = new Set(FABRIC_PORTAL_TOOL_NAMES);
const PORTAL_PROJECT_TOOLS: ReadonlySet<string> = new Set(
	FABRIC_PORTAL_PROJECT_TOOL_NAMES,
);

/**
 * A `projectId` anywhere in a call's arguments, nested ones included (a
 * workflow preset names its project inside `preset`), that is not `projectId`,
 * or null. An empty one is "not named": the gateway fills in the meeting's own.
 */
export function foreignProjectId(
	value: unknown,
	projectId: string,
	depth = 0,
): string | null {
	if (depth > 8 || typeof value !== "object" || value === null) {
		return null;
	}
	for (const [key, entry] of Object.entries(value)) {
		if (key === "projectId" && typeof entry === "string") {
			if (entry !== "" && entry !== projectId) {
				return entry;
			}
			continue;
		}
		const found = foreignProjectId(entry, projectId, depth + 1);
		if (found !== null) {
			return found;
		}
	}
	return null;
}

export function isFabricPortalTool(name: string): boolean {
	return PORTAL_TOOLS.has(name);
}

export function isFabricPortalProjectTool(name: string): boolean {
	return PORTAL_PROJECT_TOOLS.has(name);
}

/**
 * What a turn's words ask for that only the portal tools do: changing a
 * feature's status or a task, writing a document, a context or an
 * instruction, searching the project's knowledge, or reading a workspace. The
 * roadmap and document reads a plain question needs are already offered, so a
 * question such as "what's the status of F-12?" matches nothing here and does
 * not carry the portal schemas.
 */
const PORTAL_REQUEST_PATTERNS: readonly RegExp[] = [
	/\bcontext[- ]quality\b|\b(?:saved|compare|cancel|create|list|show)\b[^.?!]{0,40}\b(?:context )?evaluations?\b/i,
	/\b(?:update|change|set|move|mark|close|reopen|complete|finish|assign|rename|edit|rewrite|add|create|write|draft|record|propose|file)\b[^.?!]{0,60}\b(?:status|task|subtask|to-?do|checklist|document|doc|docs|spec|context|instruction|instructions|lesson|decision|estimate|priority)\b/i,
	/\b(?:move|change|set|update|mark|put|flip)\b[^.?!]{0,60}\b(?:to|as)\s+(?:done|completed?|in progress|in review|ready(?: for dev)?|blocked|closed|open|backlog|published|declined)\b/i,
	/\b(?:mark|set)\b[^.?!]{0,40}\b(?:done|completed?|blocked|closed)\b/i,
	/\b(?:search|look up|find)\b[^.?!]{0,40}\b(?:knowledge|project knowledge|docs|documentation|documents|contexts?)\b/i,
	/\b(?:workspaces?|library|libraries)\b/i,
	/\b(?:coding )?instructions?\b|\blessons?\b/i,
	// Coding Instructions sets: "a set for the web and api repositories",
	// "add the ios repository to the mobile set".
	/\b(?:instruction|rules?|skills?)\s+sets?\b|\bsets?\b[^.?!]{0,40}\b(?:repos?|repositor(?:y|ies))\b|\b(?:repos?|repositor(?:y|ies))\b[^.?!]{0,40}\bset\b/i,
	/\b(?:feature|task|subtask)\s+(?:history|versions?|decisions?)\b/i,
	/\b(?:which|what|list|show|open|archive|rename|update)\b[^.?!]{0,30}\bprojects\b|\b(?:create|start|set up)\b[^.?!]{0,30}\b(?:new )?project\b/i,
	/\b(?:organi[sz]ations?|who am i|which account|my (?:role|identity|account))\b/i,
];

export function needsFabricPortalTools(
	message: string,
	recentUserMessage?: string,
): boolean {
	return [message, recentUserMessage].some(
		(text) =>
			typeof text === "string" &&
			PORTAL_REQUEST_PATTERNS.some((pattern) => pattern.test(text)),
	);
}
