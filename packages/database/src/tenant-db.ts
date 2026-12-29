/**
 * Tenant-Isolated Database Client
 *
 * This module provides a Prisma client extension with two layers of isolation:
 * 1. Tenant filters on supported model operations (application-level)
 * 2. Transaction-local tenant variables for PostgreSQL RLS policies
 *
 * When tenant context is present, a batch $transaction places the set_config
 * statement and the extension's un-awaited query on the same connection.
 * PostgreSQL resets these is_local=true settings at transaction end, allowing
 * pooled connections to be reused without retaining this transaction's context.
 * Queries without tenant context retain the base client's RLS behavior.
 * The client extension rejects public $transaction calls; for transactional
 * work use withRLSContext(db, tx => …) and issue every query through its tx.
 *
 * Usage:
 *   import { getTenantDb } from './tenant-db';
 *
 *   // In a request handler with tenant context already set:
 *   const tenantDb = getTenantDb();
 *   const configs = await tenantDb.mCPConfig.findMany(); // Automatically filtered!
 */

import { db } from "../prisma/client";
import type { Prisma, PrismaClient } from "../prisma/generated/client";
import { getTenantContext, hasTenantContext } from "./tenant-context";

// ============================================================================
// Configuration
// ============================================================================

/**
 * Tables that require strict tenant isolation (both userId and organizationId optional).
 * These tables can belong to either a user OR an organization, never both.
 * Records have EITHER userId OR organizationId set, not both.
 */
const STRICT_ISOLATION_TABLES = new Set([
	"Purchase", // Purchases belong to either user OR org, not both
	"AiCreditAccount", // Credit usage belongs to either user OR org, not both
	"AuthoritySession", // Runtime authority sessions belong to either user OR org
	"CodeSymbol", // Code symbols belong to either user OR org, not both
]);

/**
 * Tables with per-user-within-org pattern.
 * Records can have:
 * 1. userId only (personal context)
 * 2. userId + organizationId (per-user config within org context)
 *
 * In org context: filter by userId AND organizationId
 * In personal context: filter by userId AND organizationId IS NULL
 *
 * These are tables where each user has their own installation/config,
 * even within an organization (e.g., MCP servers require user-specific
 * credentials; AI chats are per-user conversations even in org context).
 */
const PER_USER_ORG_TABLES = new Set([
	"MCPServer", // Each user installs servers with their own credentials
	"MCPConfig", // Each org member has their own MCP credentials
	"McpDurableToolCall", // One member's idempotency receipts within an organization
	"OpenAPIService", // Each user has their own OpenAPI service installations
	"OpenAPIServiceConfig", // Each org member has their own service configs
	"AiChat", // Per-user conversations, even within an org
	"AiChatMcpConfig", // Per-chat MCP tool selection belongs to the chat's owner
	"ChatDocument", // Uploaded to a per-user AiChat — inherits per-user scope
	"DocumentChunk", // Extracted chunks of a ChatDocument — same
	"BrowserTask", // A user's browser-automation jobs
	"AgentConversation", // A user's conversation with an agent
	"ConversationTurn", // One Advisor chat turn of a user's conversation
	"AdvisorToolResult", // Owner snapshot within a conversation
	"ConversationTurnEvent", // Replay output belongs to the same member and turn
	"EpisodicMemory", // A user's Advisor conversation summaries
	"OrchestratorMemoryPreferences", // Includes the user's learned patterns
	"ConversationTurnAttempt", // One model request a user's chat turn reserved
	"ChatMediaObject", // A user's chat image or audio ownership record
	"DocumentEval", // An eval run initiated by a specific user
	"AgentWorkspaceFile", // A user's virtual workspace artifacts
	"ProjectUserPreference", // Per-user-per-project settings
	"CliConnectionPromptDismissal", // One person's dismissal of the CLI connection prompt
	"ChatGptPlanOrgUse", // One person's choice to use their ChatGPT plan in an org
	"TimeQueryDefinition", // Typed shared reads use the project-aware query helper.
	"TimeQueryFavorite",
	"TimeTrackingPreference", // One person's timer widget and reminder choices in an org
]);

/**
 * Per-user-within-org tables whose owner can open a row to the organization.
 * A read also matches the organization's rows with the column at the value; a
 * write stays with the owner. `apply-rls-direct.ts` registers the same rule as
 * `per_user_within_org_shared_read`.
 */
const ORG_SHARED_READ_TABLES: Record<
	string,
	{ column: string; value: string }
> = {
	AgentConversation: { column: "visibility", value: "ORGANIZATION" },
};

/**
 * Tables with scope-based access (SYSTEM/USER/ORGANIZATION or ORG).
 * SYSTEM scope items are always visible.
 */
const SCOPE_BASED_TABLES = new Set([
	"RegisteredAgent",
	"Prompt",
	"ReportTemplate",
	"DynamicAgentConfig", // User-created agents with SYSTEM/USER/ORGANIZATION scope
]);

/**
 * Mapping for tables that use non-standard scope enum values.
 * Default is "ORGANIZATION", but Prompt uses "ORG".
 */
const SCOPE_ORG_VALUE: Record<string, string> = {
	Prompt: "ORG", // PromptScope enum uses 'ORG' not 'ORGANIZATION'
};

/**
 * Tables where userId is required and organizationId is optional.
 * In org context, filter by organizationId (sees all users' data within org).
 * In personal context, filter by userId AND organizationId IS NULL.
 *
 * Note: AiUsageLog is here because records can have BOTH userId (who made request)
 * AND organizationId (which org it belongs to). Org admins need to see all usage.
 */
const USER_OWNED_TABLES = new Set([
	"TodoItem", // #2340 consolidated To Do list
	// Logged time. Organization-wide here so reports can read every member's
	// rows; the time-tracking queries narrow to the author by userId.
	"TimeEntry",
	// Time suggestions, their evidence and their generation runs: personal to
	// their owner, who the time-tracking queries narrow every read to.
	"TimeSuggestion",
	"TimeSuggestionEvidence",
	"TimeSuggestionRun",
	// A member's running timer, its segments and the outcome of a stopped
	// one: personal, narrowed to the owner by userId in the queries.
	"TimeTimer",
	"TimeTimerSegment",
	"TimeTimerStop",
	"Agent",
	"AgentTask",
	"RegisteredAgentSuggestion", // Agent curation suggestions for USER/ORG agents
	"Workflow",
	"WorkflowExecution",
	"WorkflowIntegration",
	"WorkflowVersion", // Workflow version history
	"WorkflowApiKey", // API keys for workflows
	"WorkflowExecutionLog", // Execution logs for workflow nodes
	// Maturation question assignment (#1751). Registered even though the parent
	// DecisionLogEntry is not: the parent is grandfathered into TENANT_DB_BASELINE in
	// rls-coverage.test.ts, which is a frozen backlog rather than an approved pattern —
	// nothing new may join it.
	"DecisionLogEntryAssignee",
	"Project",
	"Diagram", // Excalidraw diagrams - per-user within org, optionally scoped to project
	"ProjectInstructionSnapshot", // Coding Instructions snapshots
	"ProjectInstructionFile", // Coding Instructions files
	"ProjectInstructionGitIntentEntry", // Native Coding Instructions changes
	"ProjectInstructionRepositorySync", // Coding Instructions repository sync configuration
	"ProjectInstructionRepositorySyncRun", // Coding Instructions repository sync runs
	"ProjectInstructionProposalBranch", // Member proposal branches (Fizzy #2738)
	"ProjectInstructionsAccessGrant", // Members' read access to the instructions repository
	"ProjectInstructionProposalApproval", // Per-reviewer approvals of upload-mode proposals
	"ProjectInstructionSet", // Named Coding Instructions sets (spec 2026-11-11)
	"ProjectInstructionSetRepository", // Code repositories assigned to a set
	"ProjectDocument", // Project documents
	"ProjectContext", // Project context files / RAG contexts
	"DeletedMeetingArchive", // 7-day recovery window for unlinked meetings (#2355)
	"ProjectContextUrlPage", // Per-page child rows for URL context sources (PATH_PREFIX scope)
	"ProjectContextConversationBundle", // Captured Teams/Slack channel bundles under a monitored channel context
	// The per-message claim companion. Registered in its own right, not left to
	// inherit through its parent: it gates whether a message can EVER be
	// captured, so an unfiltered write here could suppress another tenant's
	// capture through a uniqueness conflict without touching any content.
	"ProjectContextConversationClaim",
	// The stranded-vector cleanup queue an unlink writes in the same
	// transaction as its row delete. It holds no content, but it names context
	// and bundle ids belonging to one tenant, and the drain reads the
	// collection to aim at off the record — so it gets the same floor as the
	// tables it cleans up after.
	"ProjectContextPendingVectorCleanup",
	"ProjectContextDecisionExtraction", // Decisions extracted from synced Living Memory files
	"ProjectContextRepositorySync", // Living Memory repository sync configuration
	"ProjectContextRepositorySyncRun", // Living Memory repository sync run receipts
	"ProjectChunkingRun", // Content-type chunking runs (re-chunk, measure, tune)
	"ProjectContextWriteTarget", // Living Memory write folders (ADR-022)
	"ProjectMemoryWrite", // Living Memory write receipts (ADR-022)
	// Project knowledge hub (specs/2026-10-21-ai-artifacts-hub)
	"KnowledgeArtifactType",
	"KnowledgeTopic",
	"KnowledgeEntry",
	"KnowledgeTopicSummary",
	"InstructionConsolidation",
	"ProjectImportRun",
	"ProjectReadinessItemState", // Manual readiness item states — snooze / not applicable / help requested
	"ProjectReadinessVerdict", // Last computed readiness verdict per item, for "recently completed"
	"BackgroundJob", // Job Hub — background job progress rows (tenant XOR + projectId)
	"TestCase", // Test cases (authored) - tenant XOR + projectId, mirrors ProjectContext
	"TestPlan", // Test plans (Fabric-local) - tenant XOR + projectId
	"TestCaseDraftJob", // AI test-case drafting runs - tenant XOR + projectId
	"PrototypeRun", // Generate-prototype runs (Fizzy #2611) - org + projectId
	"TestPipelineRun", // Ingested CI/pipeline runs - tenant XOR + projectId
	"TestFinding", // Distinct CI failures tracked across runs - tenant XOR + projectId
	"TestAgenticRun", // Fabric-orchestrated browser test runs - tenant XOR + projectId
	"TestRunConfiguration", // Saved run configs - tenant XOR + projectId
	"TestAgenticCaseResult", // Per-batch staging for a Fabric run - tenant XOR + projectId
	"DecisionType", // Per-project decision-type taxonomy - tenant XOR + projectId
	"TestRunEvidence", // Ledger of stored run screenshots - tenant XOR + projectId (no FKs by design)
	"TestPipelineSyncState", // Per-source pipeline-fetch cursor - tenant XOR + projectId
	"ProjectQaSettings", // Per-project QA policy (Settings > Testing) - tenant XOR + projectId
	"ProjectEnvironment", // Deployment targets for QA runs - tenant XOR + projectId
	"ProjectQaWebhook", // Inbound QA webhook secret and delivery telemetry
	"QaOpenQuestion", // QA open-questions log - tenant XOR + projectId
	"QaSignOff", // QA feature sign-offs - tenant XOR + projectId
	"PullRequestReview", // AI PR review reads - tenant XOR + projectId
	"PullRequestReviewFinding", // AI PR review findings - tenant XOR + projectId
	// The review-accuracy ledger. Carries its own tenant columns precisely so a
	// verdict outlives the finding row a lens re-run deletes, which means it needs
	// registering here in its own right rather than inheriting by relation.
	"PrReviewJudgement",
	"ProjectPrReviewWebhookDelivery", // Pull-request webhook delivery log - tenant XOR + projectId
	"PublishingSuggestionCycle", // Publishing Suite run ledger - tenant XOR + projectId
	"PublishingTopic", // Publishing Suite topics - tenant XOR + projectId
	"PublishingSuiteSettings", // Publishing Suite per-project config - tenant XOR + projectId
	"PublishingNotificationDelivery", // Publishing Suite delivery ledger - tenant XOR + projectId
	"PublishingChatDelivery", // Publishing Suite chat broadcast ledger - tenant XOR + projectId
	"PublishingTopicPlanningAnalysis", // Publishing Suite planning worksheet - tenant XOR + projectId
	"PublishingTopicDecisionEntry", // Publishing Suite topic decision threads - tenant XOR
	"PublishingTopicQuestionAssignee", // Publishing Suite per-question assignment - tenant XOR
	"PublishingTopicDraft", // Publishing Suite generated drafts - tenant XOR + projectId
	"PublishingListPreference", // One reader's Inbox sort/layout - tenant XOR + projectId
	"PublishingTopicDraftRead", // Per-content-type read markers - tenant XOR + projectId
	"PublishingTopicWorkingDraft", // Publishing Suite user-owned working drafts - tenant XOR + projectId
	"PublishingTopicAnalysisRevision", // Publishing Suite user-owned analysis prose - tenant XOR + projectId
	"PublishingTopicDraftRevision", // Publishing Suite user-owned draft prose history - tenant XOR + projectId
	"NewsletterSendImage", // Review images of a held release-notes send - tenant XOR + projectId
	// Note: TestResultEvent (run-result history) is a columnless child of TestCase and
	// is intentionally NOT registered in any category here — injecting an
	// organizationId/userId filter would make Prisma throw "Unknown argument". Tenant
	// isolation flows through TestCase→project (procedure-layer parent access checks)
	// plus a parent-scoped RLS policy (see apply-rls-direct.ts "test_result_event"),
	// exactly as DocumentEvalMetric / AiUsageLimitCounter are handled.
	"ProjectRagSettings", // RAG settings per project
	"ProjectLinkedMeeting", // Linked meetings for transcript sync
	"ProjectMeetingTranscript", // Synced meeting transcript tracking
	"ProjectMeetingAgenda", // Pre-meeting agendas (#1901); RLS-registered user_owned like its siblings
	"ProjectTranscriptFolder", // OneDrive transcript folders (#3507); user_owned like linked meetings
	"ProjectTranscriptFolderFile", // Files seen in those folders (#3507)
	"ProjectDocumentFolder", // OneDrive and SharePoint document folders (#2808); user_owned like transcript folders
	"ProjectDocumentFolderFile", // Files seen in those folders (#2808)
	"ParlumeMeetingSession", // Project-scoped Teams bot lifecycle
	"ParlumeChannelPost",
	"ParlumeWebhookReceipt", // Attendee deliveries a session handled, until its webhook token is revoked
	"ParlumeSuggestion", // Unprompted suggestions and recaps, listed on the Parlume page
	"ParlumeMeetingSegment", // Final live transcript segment for a project bot
	"ParlumeMeetingTurn", // Project-scoped spoken agent response
	"ParlumeAction",
	"MeetingActionItemLink", // Action item -> work item links (#1902); tenant XOR copied from the parent transcript
	"ProjectPresence", // Real-time presence tracking
	"ProjectActivity", // Activity feed
	"DailyBriefReleaseNoteExclusion", // Per-project release-notes exclusions for the Daily Brief
	"AuditLog", // Comprehensive audit log; userId + optional organizationId
	"DocumentVersion", // Document version history
	"DocumentAutoRefreshSettings", // Per-document auto-refresh enrollment; tenant XOR copied from the parent document
	"FeatureVersion", // Feature (user story) version history
	"StageTransitionRequest", // Governed drafting-stage transition requests
	"DiscoveryRun", // Discovery runs (integration contracts) per feature
	"ProjectSuccessMetric", // Customer success metrics per project
	"DocumentLock", // Document locks for collaboration
	"AutomationTemplate",
	"TemplateInstance",
	"TemplateInstanceArtifact",
	"TemplateInstanceArtifactChunk", // Artifact chunks for RAG
	"TemplateInstanceExecution",
	"ReportExecution",
	"ReportArtifact",
	"ReportArtifactChunk", // Report artifact chunks for RAG
	"SDLCPipeline",
	"Workspace",
	"WizardTempContext", // Temporary file storage during project wizard
	"AiUsageLog", // Can have both userId and orgId - org admins see all org usage
	"AiOutputProvenance",
	"AiOutcomeEvent", // Human verdicts on AI output; same shape as AiUsageLog
	"AgentExecutionStep", // Agent deployment execution steps
	"AgentDeploymentTrigger", // Agent deployment triggers
	"AgentDeploymentMetrics", // Agent deployment metrics
	// Prompt-related tables (with scope for filtering)
	"PromptVersion", // Prompt version history
	"PromptComment", // Prompt comments
	"PromptCommentVote", // Comment votes
	"PromptChangeRequest", // Change requests
	"PromptConnection", // Prompt connections/chains
	// Dynamic agents
	"OffloadedToolOutput", // Large tool outputs offloaded to reduce context
	"DynamicAgentExecution", // Execution history for dynamic agents
	// Data connections - External data sync
	"DataConnection", // External service connections for data sync
	"ExternalApiUsageLog", // API key usage logs per agent instance
	"CodingRun", // Background agent coding execution sessions
	// Weave (multi-agent orchestration)
	"WeavePlan", // Weave execution plans
	"WeaveExecution", // Weave plan execution records
	"ProjectWeaveConfig", // Per-project weave configuration
	// Slack conversational threads
	"SlackThreadMapping", // Slack thread to Fabric conversation mapping
	"SlackEventReceipt", // Slack event idempotency tracking
	"TeamsEventReceipt", // Teams event idempotency and rate-limit tracking
]);

/**
 * Tables that are organization-only (no personal equivalent).
 */
const ORG_ONLY_TABLES = new Set([
	"TimeTrackingPeerAccess",
	"ProjectWorkspaceDocumentLink", // References retain source permissions; projectId is independently authorized.
	"NonMemberContact", // #2340 a contact has no owning user
	"CloudProviderConfig",
	// Outbound credentials: owner/sharing narrowing is in queries/credentials.ts.
	"Credential",
	"OrganizationRagProvider",
	"OrganizationSearchProvider",
	"OrganizationParlumeSettings",
	// A one-session meeting allowance has no owning user: the approver is
	// attribution. Its organizationId is NOT NULL.
	"ParlumeAttendeeAllowance",
	"OrganizationApiKey",
	"OrganizationModelPreference",
	"OrganizationEvalBudget",
	// Saved evaluation state is organization-owned; requestedBy/createdBy are
	// attribution, not per-user tenant columns. Only bindings/runs admit guests.
	"ProjectContextQualityBinding",
	"ProjectContextQualityRun",
	"ProjectContextQualityPrincipal",
	// What a published page keeps between visits: every viewer of the page
	// reads and writes its shared records, so the organization is the
	// boundary. The query layer checks access to the page itself first.
	"FramePageRecord",
	"SDLCArtifact",
	// CLI connection nudge (Fizzy #2457). The fact is about the organization,
	// not about the member whose credential happened to reach it, so every
	// member reads the same answer.
	"OrganizationCliReach",
	"OrganizationCliFirstReach",
	// Member proposal branches (Fizzy #2738): the permanent ref reservation
	// and the push journal carry neither userId nor projectId.
	"ProjectInstructionProposalRefReservation",
	"ProjectInstructionProposalBranchOperation",
	// Storage-cleanup receipts intentionally outlive their project and snapshot
	// rows, so organization ownership is their remaining tenant boundary.
	"ProjectInstructionPendingStorageCleanup",
	// Glossy editions (Fizzy #2589). These tables carry organizationId and
	// projectId and NO userId, so they cannot be USER_OWNED_TABLES: that set's
	// personal-context filter names a userId column Prisma would reject. Project
	// guests reach the five project tables through PROJECT_SCOPED_TABLES below;
	// they read the Brand kit only through getBrandKitForProject.
	"GlossyEdition",
	"GlossyBuild",
	"GlossyVisualDecision",
	"GlossySegmentCache",
	"ProjectRecipientBrand",
	"OrganizationBrandKit",
	// Brand sources (Fizzy #2946): written only by automation, never
	// project-scoped, so a project guest never reaches them.
	"OrganizationBrandSiteFetch",
	"ProjectRecipientBrandSuggestion",
	"ProjectDocumentExportBrand",
	// Company context (Fizzy #2719). Organization-owned with no userId, and
	// NOT project-scoped: a project guest never reaches these rows.
	"CompanyContextSource",
	"CompanyContextUrlPage",
	// Proposal artifact (Fizzy #2801): internal analysis runs, their findings
	// and the document style. Organization-owned with no userId, and NOT
	// project-scoped: a project guest never reaches internal review material,
	// even on a project they were invited to. Members' answers to findings
	// (Fizzy #2946) are the same material: `authorId` is attribution, never a
	// tenant column.
	"ProjectDocumentAnalysis",
	"ProjectDocumentFinding",
	"ProjectDocumentFindingResponse",
	"ProjectDocumentStyle",
	// Generated visuals' specs (Fizzy #2946): no userId (`createdById` is
	// attribution), and project-scoped below, because a guest with edit
	// rights generates visuals through Edit with instructions.
	"ProjectDocumentVisualSpec",
	// Overview refresh (Fizzy #2188): organizationId and projectId, no userId
	// (`changedById`, `startedById` and `decidedById` are attribution), and
	// project-scoped below, because an invited guest reads the Overview.
	"ProjectOverviewSettings",
	"ProjectOverviewItem",
	"ProjectOverviewRefreshRun",
	"ProjectOverviewRecommendation",
	// ChatGPT plan pooling (Fizzy #2770): the organization's shared plan
	// accounts and its pooling policy. `connectedByUserId` and
	// `termsAcknowledgedById` are audit fields, not owners.
	"ChatGptPlanOrgAccount",
	"ChatGptPlanOrgPolicy",
	// Report defaults per template for an organization or one of its
	// projects. `updatedById` is attribution, not an owner, and the rows are
	// not project-scoped: a project guest never reaches them.
	"ReportTemplateOverride",
	// Problem Log (Fizzy #2277). Organization-owned with no owning userId, and
	// NOT project-scoped: a project guest never reads the organization's
	// problem log. Readers filter by the caller's project access on top.
	"ProblemLogEntry",
]);

/**
 * Project-scoped tables and the field (relative to the row) that holds the
 * project id. When the current tenant context has a non-empty
 * `allowedProjectIds` list, queries on these tables will OR-in a filter
 * matching that list, so a guest with explicit project access can read rows
 * belonging to the invited project without being a member of its org.
 *
 * The SPECIAL value `__id__` means "the table's own `id` column" (used for
 * the Project table itself).
 *
 * Nested tables that do not store `projectId` directly (e.g. StoryTask,
 * DocumentVersion) are not listed here — they need relation filters and
 * are handled as a follow-up.
 */
// A false entry is registered here but can only be queried via its authorized helpers.
const PROJECT_SCOPED_TABLES: Record<string, string | false> = {
	ProjectBlueprintDecision: "projectId",
	ProjectRemoteAgentServer: "projectId",
	ProjectLoopPairing: "projectId",
	ProjectLoopRelayRequest: "projectId",
	TodoItem: "projectId",
	TimeEntry: "projectId",
	TimeSuggestion: "projectId",
	TimeSuggestionEvidence: "projectId",
	TimeTimer: "projectId",
	TimeQueryDefinition: false,
	TimeTrackingPeerAccess: false,
	Project: "__id__",
	ProjectDocument: "projectId",
	ProjectContext: "projectId",
	ProjectContextUrlPage: "projectId",
	ProjectContextConversationBundle: "projectId",
	ProjectContextConversationClaim: "projectId",
	ProjectContextPendingVectorCleanup: "projectId",
	ProjectContextDecisionExtraction: "projectId",
	ProjectContextRepositorySync: "projectId",
	ProjectContextRepositorySyncRun: "projectId",
	ProjectChunkingRun: "projectId",
	ProjectContextWriteTarget: "projectId",
	ProjectMemoryWrite: "projectId",
	KnowledgeArtifactType: "projectId",
	KnowledgeTopic: "projectId",
	KnowledgeEntry: "projectId",
	KnowledgeTopicSummary: "projectId",
	InstructionConsolidation: "projectId",
	ProjectImportRun: "projectId",
	ProjectReadinessItemState: "projectId",
	ProjectReadinessVerdict: "projectId",
	BackgroundJob: "projectId",
	ProjectRagSettings: "projectId",
	ProjectDatabricksKnowledgeBinding: "projectId",
	// Principal claims intentionally have no project guest carve-out.
	ProjectContextQualityBinding: "projectId",
	ProjectContextQualityRun: "projectId",
	ProjectLinkedMeeting: "projectId",
	DeletedMeetingArchive: "projectId",
	ProjectMeetingTranscript: "projectId",
	ProjectMeetingAgenda: "projectId",
	ProjectTranscriptFolder: "projectId",
	ProjectTranscriptFolderFile: "projectId",
	ProjectDocumentFolder: "projectId",
	ProjectDocumentFolderFile: "projectId",
	ParlumeMeetingSession: "projectId",
	ParlumeChannelPost: "projectId",
	ParlumeWebhookReceipt: "projectId",
	ParlumeSuggestion: "projectId",
	ParlumeMeetingSegment: "projectId",
	ParlumeMeetingTurn: "projectId",
	ParlumeAction: "projectId",
	ParlumeAttendeeAllowance: "projectId",
	DecisionType: "projectId",
	MeetingActionItemLink: "projectId",
	ProjectActivity: "projectId",
	ProjectPresence: "projectId",
	ProjectUserPreference: "projectId",
	ProjectMember: "projectId",
	ProjectInvitation: "projectId",
	ProjectWeaveConfig: "projectId",
	ProjectCodeIndex: "projectId",
	ProjectCodeFile: "projectId",
	ProjectConversation: "projectId",
	ProjectStoryStatus: "projectId",
	Diagram: "projectId",
	ProjectInstructionSnapshot: "projectId",
	ProjectInstructionFile: "projectId",
	ProjectInstructionGitIntentEntry: "projectId",
	ProjectInstructionRepositorySync: "projectId",
	ProjectInstructionRepositorySyncRun: "projectId",
	ProjectInstructionProposalBranch: "projectId",
	ProjectInstructionsAccessGrant: "projectId",
	ProjectInstructionProposalApproval: "projectId",
	ProjectInstructionSet: "projectId",
	ProjectInstructionSetRepository: "projectId",
	UserStory: "projectId",
	TestCase: "projectId",
	TestPlan: "projectId",
	TestCaseDraftJob: "projectId",
	PrototypeRun: "projectId",
	TestPipelineRun: "projectId",
	TestFinding: "projectId",
	TestAgenticRun: "projectId",
	TestRunConfiguration: "projectId",
	TestAgenticCaseResult: "projectId",
	TestRunEvidence: "projectId",
	TestPipelineSyncState: "projectId",
	ProjectQaSettings: "projectId",
	ProjectEnvironment: "projectId",
	ProjectQaWebhook: "projectId",
	QaOpenQuestion: "projectId",
	QaSignOff: "projectId",
	PullRequestReview: "projectId",
	PullRequestReviewFinding: "projectId",
	PrReviewJudgement: "projectId",
	ProjectPrReviewWebhookDelivery: "projectId",
	PublishingSuggestionCycle: "projectId",
	PublishingTopic: "projectId",
	PublishingSuiteSettings: "projectId",
	PublishingNotificationDelivery: "projectId",
	PublishingChatDelivery: "projectId",
	PublishingTopicPlanningAnalysis: "projectId",
	PublishingTopicDecisionEntry: "projectId",
	PublishingTopicQuestionAssignee: "projectId",
	PublishingTopicDraft: "projectId",
	PublishingListPreference: "projectId",
	PublishingTopicDraftRead: "projectId",
	PublishingTopicWorkingDraft: "projectId",
	PublishingTopicAnalysisRevision: "projectId",
	PublishingTopicDraftRevision: "projectId",
	NewsletterSendImage: "projectId",
	Epic: "projectId",
	Feature: "projectId",
	DiscoveryRun: "projectId",
	ProjectSuccessMetric: "projectId",
	TaskWorkflowPlan: "projectId",
	KanbanQueue: "projectId",
	CodingRun: "projectId",
	AiOutcomeEvent: "projectId",
	AiOutputProvenance: "projectId",
	GlossyEdition: "projectId",
	GlossyBuild: "projectId",
	GlossyVisualDecision: "projectId",
	GlossySegmentCache: "projectId",
	ProjectRecipientBrand: "projectId",
	ProjectDocumentVisualSpec: "projectId",
	ProjectOverviewSettings: "projectId",
	ProjectOverviewItem: "projectId",
	ProjectOverviewRefreshRun: "projectId",
	ProjectOverviewRecommendation: "projectId",
	TemplateInstance: "projectId",
};

/**
 * Tables with NO tenant columns of their own — they are reachable only
 * through a foreign key to a parent row that carries
 * `userId` / `organizationId`.
 *
 * Defense in depth for these tables comes from three places:
 *  1. Database: the `project_parent` / `proposal_parent` /
 *     `memory_write_parent` RLS policies applied
 *     by `scripts/apply-rls-direct.ts` (SQL built in
 *     `scripts/rls-policy-sql.ts`), which re-use the parent's `user_owned`
 *     predicate through an EXISTS join.
 *  2. Application: the query functions for these models always look the
 *     parent up under the tenant filter before touching the child rows.
 *  3. This extension: the relation filter below, so that list/count/bulk
 *     write operations stay tenant-scoped even if a caller reaches the model
 *     directly and skips the parent lookup.
 *
 * Key = Prisma model name. `relation` = the to-one relation field pointing at
 * the parent. Every parent follows the `user_owned` shape (org context filters
 * by organizationId; personal context filters by userId + organizationId
 * IS NULL), so `getParentScopedFilter` builds that predicate directly rather
 * than recursing through `getTenantFilter`.
 */
const PARENT_SCOPED_TABLES: Record<
	string,
	{
		relation: string;
		projectPath: "projectId" | "proposal.projectId" | "write.projectId";
	}
> = {
	FactoryDelivery: { relation: "story", projectPath: "projectId" },
	ProjectBlueprintDecision: { relation: "project", projectPath: "projectId" },
	ProjectRemoteAgentServer: { relation: "project", projectPath: "projectId" },
	// A Loop pairing: private to its maker within the organization, like the
	// connection it creates (`withVisibility` below).
	ProjectLoopPairing: { relation: "project", projectPath: "projectId" },
	ProjectLoopRelayRequest: { relation: "project", projectPath: "projectId" },
	// project_stage_approver.userId is the *approver*, not a tenant column.
	ProjectStageApprover: { relation: "project", projectPath: "projectId" },
	StoryImplementationCandidate: {
		relation: "project",
		projectPath: "projectId",
	},
	// Work item categories: a project's catalog and its values, with no
	// tenant columns of their own (RLS: project_scoped).
	StoryCategory: { relation: "project", projectPath: "projectId" },
	StoryCategoryValue: { relation: "project", projectPath: "projectId" },
	PendingBacklogProposalDuplicateResolution: {
		relation: "proposal",
		projectPath: "proposal.projectId",
	},
	PendingBacklogProposalApplication: {
		relation: "proposal",
		projectPath: "proposal.projectId",
	},
	PendingBacklogProposalReview: {
		relation: "proposal",
		projectPath: "proposal.projectId",
	},
	PendingBacklogProposalReviewEntry: {
		relation: "proposal",
		projectPath: "proposal.projectId",
	},
	ProposalItemDuplicateVerdict: {
		relation: "proposal",
		projectPath: "proposal.projectId",
	},
	// The paths of a Living Memory write (ADR-022): tenancy is the write's.
	ProjectMemoryWriteEntry: {
		relation: "write",
		projectPath: "write.projectId",
	},
};

/**
 * Operations that accept a relation filter in `where` and therefore can carry
 * the parent-scoped filter. `findUnique*` is deliberately excluded: Prisma
 * only accepts unique-field selectors there, so a relation filter would throw.
 * Those calls remain covered by layers (1) and (2) above.
 */
const PARENT_SCOPED_OPERATIONS = new Set([
	"findMany",
	"findFirst",
	// Throwing twin of findFirst — same where semantics.
	"findFirstOrThrow",
	"count",
	"updateMany",
	"deleteMany",
]);

/**
 * Build the parent-relation filter for a parent-scoped model, or `null` when
 * the model is not parent-scoped / there is no tenant context.
 *
 * Exported for unit testing. Do not call from application code.
 */
export function getParentScopedFilter(
	modelName: string,
): Record<string, any> | null {
	const parent = PARENT_SCOPED_TABLES[modelName];
	if (!parent) {
		return null;
	}

	// No tenant context: contribute no filter here. The `ELSE false` branch of
	// the RLS policy is what denies access in that case.
	if (!hasTenantContext()) {
		return null;
	}

	const ctx = getTenantContext();
	const parentWhere =
		ctx.type === "organization"
			? { organizationId: ctx.organizationId }
			: { userId: ctx.userId, organizationId: null };
	// A delivery has no tenant fields. Its composite key binds the story
	// to the same project, which supplies the organization.
	const tenantFilter = {
		[parent.relation]:
			modelName === "FactoryDelivery"
				? { project: parentWhere }
				: parentWhere,
	};
	// Remote execution credentials are private even within an organization.
	// Keep this boundary when the application role bypasses database RLS.
	const withVisibility = (filter: Record<string, any>) => {
		if (
			modelName !== "ProjectRemoteAgentServer" &&
			modelName !== "ProjectLoopPairing" &&
			modelName !== "ProjectLoopRelayRequest"
		) {
			return filter;
		}
		if (ctx.type !== "organization") {
			return { id: "___BLOCKED___" };
		}
		return {
			AND: [filter, { OR: [{ userId: ctx.userId }, { scope: "TEAM" }] }],
		};
	};

	// Project-scoped guests (an accepted ProjectMember row without org
	// membership) are granted `allowedProjectIds` by the permission
	// middleware. Mirror the carve-out PROJECT_SCOPED_TABLES get: OR-in rows
	// whose parent project is in that list, so a guest approver can see the
	// approver list and application records of the project they were invited
	// to, and nothing else.
	if (ctx.allowedProjectIds && ctx.allowedProjectIds.length > 0) {
		const guestFilter =
			parent.projectPath === "projectId"
				? { projectId: { in: ctx.allowedProjectIds } }
				: {
						[parent.relation]: {
							projectId: { in: ctx.allowedProjectIds },
						},
					};
		return withVisibility({ OR: [tenantFilter, guestFilter] });
	}

	return withVisibility(tenantFilter);
}

/**
 * Fold the parent-relation filter into an existing `where` clause.
 *
 * Exported for unit testing. Do not call from application code.
 */
export function mergeWithParentScopedFilter(
	modelName: string,
	existingWhere: any,
): any {
	const parentFilter = getParentScopedFilter(modelName);
	if (!parentFilter) {
		return existingWhere;
	}
	if (!existingWhere) {
		return parentFilter;
	}
	return { AND: [existingWhere, parentFilter] };
}

/**
 * Tables with special handling (public flag, composite keys, etc.).
 */
/** Tables with special handling — reserved for future use. */
export const SPECIAL_TABLES = new Set([
	"AutomationTemplate", // Has isPublic flag
	"MCPServer", // Has isSystemProvided flag
]);

// ============================================================================
// Tenant Filter Generation
// ============================================================================

type TenantFilter = {
	organizationId?: string | null;
	userId?: string | null;
	scope?: string | { in: string[] };
};

/**
 * Generate tenant filter for a specific model.
 * Returns null if no filtering is needed (e.g., for non-tenant tables).
 */
function getTenantFilter(modelName: string): TenantFilter | null {
	const ctx = getTenantContext();

	// No filtering if no tenant context
	if (!hasTenantContext()) {
		return null;
	}

	const isOrgContext = ctx.type === "organization";

	// Strict isolation tables (both optional)
	if (STRICT_ISOLATION_TABLES.has(modelName)) {
		if (isOrgContext) {
			return { organizationId: ctx.organizationId, userId: null };
		}
		return { userId: ctx.userId, organizationId: null };
	}

	// Per-user-within-org tables (userId + optional organizationId)
	// In org context: user's records within the org
	// In personal context: user's personal records (no org)
	if (PER_USER_ORG_TABLES.has(modelName)) {
		if (isOrgContext) {
			return { userId: ctx.userId, organizationId: ctx.organizationId };
		}
		return { userId: ctx.userId, organizationId: null };
	}

	// Scope-based tables
	if (SCOPE_BASED_TABLES.has(modelName)) {
		if (isOrgContext) {
			// Can see SYSTEM scope + ORGANIZATION scope for this org
			return {
				scope: { in: ["SYSTEM", "ORGANIZATION"] },
				organizationId: ctx.organizationId,
			} as any; // Complex filter handled differently
		}
		// Can see SYSTEM scope + USER scope for this user
		return {
			scope: { in: ["SYSTEM", "USER"] },
			userId: ctx.userId,
		} as any;
	}

	// User-owned tables (userId required, orgId optional)
	if (USER_OWNED_TABLES.has(modelName)) {
		if (isOrgContext) {
			return { organizationId: ctx.organizationId };
		}
		return { userId: ctx.userId, organizationId: null };
	}

	// Org-only tables
	if (ORG_ONLY_TABLES.has(modelName)) {
		if (isOrgContext) {
			return { organizationId: ctx.organizationId };
		}
		// Not accessible in personal context
		return { organizationId: "___BLOCKED___" }; // Will match nothing
	}

	return null;
}

/**
 * Build a project carve-out filter for project-scoped tables. Returns `null`
 * if the current context has no allowed project ids or the table is not
 * project-scoped. Otherwise returns a filter object that matches rows whose
 * project field is in the allowed list.
 *
 * The caller merges this into the final WHERE clause via OR with the normal
 * tenant filter, so guests can read project data in addition to (not instead
 * of) whatever their tenant context normally allows.
 */
function getProjectCarveOut(modelName: string): Record<string, any> | null {
	const ctx = getTenantContext();
	// Project-scoped frames (spike demos, Slice 3): a frame with a projectId is
	// readable by the project's members, not only its creator. In org context
	// that is every org member (the API narrows to project members through
	// hasProjectAccess); guests reach it through allowedProjectIds below.
	if (modelName === "AgentWorkspaceFile") {
		const branches: Record<string, any>[] = [];
		if (ctx.type === "organization" && ctx.organizationId) {
			branches.push({
				projectId: { not: null },
				organizationId: ctx.organizationId,
			});
		}
		if (ctx.allowedProjectIds && ctx.allowedProjectIds.length > 0) {
			branches.push({ projectId: { in: ctx.allowedProjectIds } });
		}
		if (branches.length === 0) {
			return null;
		}
		return branches.length === 1 ? branches[0] : { OR: branches };
	}
	if (!ctx.allowedProjectIds || ctx.allowedProjectIds.length === 0) {
		return null;
	}
	const field = PROJECT_SCOPED_TABLES[modelName];
	if (!field) {
		return null;
	}
	const column = field === "__id__" ? "id" : field;
	return { [column]: { in: ctx.allowedProjectIds } };
}

/**
 * Merge tenant filter with existing where clause.
 */
/**
 * Exported for unit testing. Do not call from application code — this is
 * what the Prisma client extension uses internally to fold tenant filters
 * and project carve-outs into every query's WHERE clause.
 */
export function mergeWithTenantFilter(
	modelName: string,
	existingWhere: any,
	access: "read" | "write" = "write",
	preserveUniqueFields = false,
): any {
	const tenantFilter = getTenantFilter(modelName);
	const projectCarveOut = getProjectCarveOut(modelName);

	if (!tenantFilter && !projectCarveOut) {
		return existingWhere;
	}

	const merge = (filter: any): any => {
		if (!existingWhere) {
			return filter;
		}
		if (preserveUniqueFields) {
			// WhereUniqueInput needs a unique selector outside boolean operators.
			const existingAnd = existingWhere.AND;
			return {
				...existingWhere,
				AND: [
					...(existingAnd === undefined
						? []
						: Array.isArray(existingAnd)
							? existingAnd
							: [existingAnd]),
					filter,
				],
			};
		}
		return { AND: [existingWhere, filter] };
	};

	// Handle scope-based tables specially
	if (SCOPE_BASED_TABLES.has(modelName)) {
		const ctx = getTenantContext();
		const isOrgContext = ctx.type === "organization";
		const orgScopeValue = SCOPE_ORG_VALUE[modelName] || "ORGANIZATION";

		return merge({
			OR: [
				{ scope: "SYSTEM" },
				isOrgContext
					? {
							scope: orgScopeValue,
							organizationId: ctx.organizationId,
						}
					: { scope: "USER", userId: ctx.userId },
			],
		});
	}

	// Project-scoped tables with an active carve-out.
	//
	// Two cases:
	//  (a) The table has a standard tenant filter (e.g. Project,
	//      ProjectDocument — in USER_OWNED_TABLES). Union the standard
	//      filter with the project-id list so a guest sees their own
	//      personal/org rows AND the invited project's rows.
	//  (b) The table has NO standard tenant filter (e.g. UserStory,
	//      ProjectMember, ProjectInvitation — not in any category). The
	//      carve-out is the sole filter. Do NOT union with an empty
	//      object — `OR: [{}, ...]` in Prisma matches every row and would
	//      leak the table to any guest request.
	if (projectCarveOut) {
		if (!tenantFilter) {
			// Case (b)
			return merge(projectCarveOut);
		}
		// Case (a)
		const unionFilter = { OR: [tenantFilter, projectCarveOut] };
		return merge(unionFilter);
	}

	// Standard merge. A read of a table whose owner can share a row also
	// matches the organization's shared rows; a write never does.
	const sharedRead =
		access === "read" ? getOrgSharedReadFilter(modelName) : null;
	const filter = sharedRead
		? { OR: [tenantFilter, sharedRead] }
		: tenantFilter;
	return merge(filter);
}

function getOrgSharedReadFilter(
	modelName: string,
): Record<string, string> | null {
	const shared = ORG_SHARED_READ_TABLES[modelName];
	const ctx = getTenantContext();
	if (!shared || ctx.type !== "organization" || !ctx.organizationId) {
		return null;
	}
	return {
		organizationId: ctx.organizationId,
		[shared.column]: shared.value,
	};
}

// ============================================================================
// Prisma Client Extension
// ============================================================================

// Cache the extended client
let _tenantDbInstance: ReturnType<typeof createTenantDb> | null = null;

/**
 * Create the tenant-isolated Prisma client extension.
 *
 * This extension provides TWO layers of protection:
 * 1. Application-level: Automatically injects tenant filters into WHERE clauses
 * 2. Database-level: Supplies transaction-local variables to RLS policies
 *
 * With tenant context, the set_config statement and query PrismaPromise share
 * a batch $transaction and connection. The query must remain un-awaited until
 * submitted to that batch; an interactive transaction cannot bind query() to tx.
 * PostgreSQL resets the local variables on commit/rollback. Without tenant
 * context, the extension executes the query without adding a transaction.
 * The client component below rejects $transaction, because per-operation
 * batches would commit independently of a transaction started on this client.
 * Tenant operations passed into a base-client transaction still run in their
 * own transaction, and raw SQL on this client gets no tenant context. For
 * transactional work use withRLSContext(db, tx => …) and issue every query
 * through its tx.
 */
function createTenantDb(baseClient: PrismaClient) {
	const extended = baseClient.$extends({
		name: "tenant-isolation",
		client: {
			$transaction(): never {
				throw new Error(
					"Tenant database clients do not support $transaction; use withRLSContext(db, tx => …) with the base database client for transactional work.",
				);
			},
		},

		query: {
			$allModels: {
				async $allOperations({
					model,
					operation,
					args,
					query,
				}: {
					model: string;
					operation: string;
					args: any;
					query: (args: any) => Prisma.PrismaPromise<any>;
				}) {
					if (PROJECT_SCOPED_TABLES[model] === false) {
						throw new Error(
							"Use the authorized time query helper for this model.",
						);
					}
					const ctx = getTenantContext();

					// Execute the query and RLS context statement in one batch.
					const executeWithRLSContext = async (
						queryFn: () => Prisma.PrismaPromise<any>,
					) => {
						if (!hasTenantContext()) {
							return queryFn();
						}

						// Keep the query lazy so Prisma can attach the batch transaction.
						const [, result] = await baseClient.$transaction([
							baseClient.$executeRaw`SELECT
								set_config('app.tenant_type', ${ctx.type}, true),
								set_config('app.tenant_id', ${ctx.tenantId ?? ""}, true),
								set_config('app.user_id', ${ctx.userId ?? ""}, true)`,
							queryFn(),
						]);
						return result;
					};

					// Parent-scoped models have no tenant columns to filter
					// on — scope them through their parent relation instead.
					// Checked before the generic read/write paths because
					// `mergeWithTenantFilter` has nothing to contribute for
					// these models.
					if (model && PARENT_SCOPED_OPERATIONS.has(operation)) {
						const parentScopedWhere = mergeWithParentScopedFilter(
							model,
							args?.where,
						);
						if (parentScopedWhere !== args?.where) {
							const modifiedArgs = { ...args } as any;
							modifiedArgs.where = parentScopedWhere;
							return executeWithRLSContext(() =>
								query(modifiedArgs),
							);
						}
					}

					// Apply tenant filter for read operations
					const readOps = [
						"findUnique",
						"findUniqueOrThrow",
						"findFirst",
						"findFirstOrThrow",
						"findMany",
						"count",
						"aggregate",
						"groupBy",
					];

					if (readOps.includes(operation) && model) {
						const modifiedArgs = { ...args } as any;
						modifiedArgs.where = mergeWithTenantFilter(
							model,
							modifiedArgs.where,
							"read",
							operation === "findUnique" ||
								operation === "findUniqueOrThrow",
						);
						return executeWithRLSContext(() => query(modifiedArgs));
					}

					// Apply tenant filter for update/delete operations
					const writeOps = [
						"update",
						"updateMany",
						"delete",
						"deleteMany",
					];

					if (writeOps.includes(operation) && model) {
						const modifiedArgs = { ...args } as any;
						modifiedArgs.where = mergeWithTenantFilter(
							model,
							modifiedArgs.where,
							"write",
							operation === "update" || operation === "delete",
						);
						return executeWithRLSContext(() => query(modifiedArgs));
					}

					// For create operations, we don't auto-inject tenant filter
					// The caller should explicitly set userId/organizationId
					// But we still set RLS context for database-level enforcement
					return executeWithRLSContext(() => query(args));
				},
			},
		},
	});
	return extended as Omit<typeof extended, "$transaction">;
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Get the tenant-isolated database client.
 * Uses the current tenant context from AsyncLocalStorage.
 *
 * @example
 * // In a request handler (tenant context already set via middleware):
 * const configs = await getTenantDb().mCPConfig.findMany();
 * // Only returns configs for the current tenant!
 */
export function getTenantDb() {
	// Statically imported: the Next.js bundler compiles the client as an async
	// module, and a lazy require() there returns a pending promise, not `db`.
	// The client module is lazy itself, so importing it opens no connection.
	if (!_tenantDbInstance) {
		_tenantDbInstance = createTenantDb(db);
	}

	return _tenantDbInstance;
}

/**
 * Create a new tenant-isolated client instance.
 * Use this if you need a fresh client (e.g., for testing).
 */
export function createTenantDbClient(baseClient: PrismaClient) {
	return createTenantDb(baseClient);
}

/**
 * Execute a callback with RLS context set on the connection.
 * Use this for raw SQL queries that need RLS protection.
 *
 * Connection Pooling Safety:
 * - Wraps the callback in a transaction with transaction-local RLS variables
 * - Variables automatically reset when transaction ends
 * - Safe for use with Neon, PgBouncer, and other connection poolers
 * Pass isolation through options so it is selected before the context statements.
 */
export async function withRLSContext<T>(
	client: PrismaClient,
	callback: (tx: Prisma.TransactionClient) => Promise<T>,
	options?: Parameters<PrismaClient["$transaction"]>[1],
): Promise<T> {
	const ctx = getTenantContext();

	return client.$transaction(async (tx: Prisma.TransactionClient) => {
		// Set transaction-local RLS context
		if (hasTenantContext()) {
			await tx.$executeRawUnsafe(
				"SELECT set_config('app.tenant_type', $1, true)",
				ctx.type,
			);
			await tx.$executeRawUnsafe(
				"SELECT set_config('app.tenant_id', $1, true)",
				ctx.tenantId ?? "",
			);
			await tx.$executeRawUnsafe(
				"SELECT set_config('app.user_id', $1, true)",
				ctx.userId ?? "",
			);
		} else {
			// No tenant context: tenant policies deny access unless the role bypasses them.
			await tx.$executeRawUnsafe(
				"SELECT set_config('app.tenant_type', 'none', true)",
			);
			await tx.$executeRawUnsafe(
				"SELECT set_config('app.tenant_id', '', true)",
			);
			await tx.$executeRawUnsafe(
				"SELECT set_config('app.user_id', '', true)",
			);
		}

		return callback(tx);
	}, options);
}

// ============================================================================
// Type Exports
// ============================================================================

export type TenantDb = ReturnType<typeof createTenantDb>;
