/**
 * Export all workflows
 * Workflows must be exported from a single file for the worker
 */

export * from "../types";
// Durable AG-UI agent run (CopilotKit document, feature and topic assistants)
export { agUiAgentRunWorkflow } from "./ag-ui-agent-run";
// Agent Health Monitor workflow (scheduled health checks for registered agents)
export {
	type AgentHealthMonitorWorkflowInput,
	type AgentHealthMonitorWorkflowOutput,
	agentHealthMonitorWorkflow,
} from "./agent-health-monitor";
// Agent Supervisor workflow (durable agent deployment management)
export {
	agentSupervisorWorkflow,
	canAcceptExecutionQuery as supervisorCanAcceptExecutionQuery,
	cancelExecutionSignal as supervisorCancelExecutionSignal,
	currentExecutionsQuery as supervisorCurrentExecutionsQuery,
	type DeploymentConfig,
	type ExecutionRequest,
	executeSignal as supervisorExecuteSignal,
	executionCompletedSignal as supervisorExecutionCompletedSignal,
	healthQuery as supervisorHealthQuery,
	metricsQuery as supervisorMetricsQuery,
	pauseSignal as supervisorPauseSignal,
	pendingExecutionsQuery as supervisorPendingExecutionsQuery,
	resumeSignal as supervisorResumeSignal,
	type SupervisorWorkflowInput,
	statusQuery as supervisorStatusQuery,
	terminateSignal as supervisorTerminateSignal,
} from "./agent-supervisor";
// Attachment final-orphan reconciliation sweep workflow (scheduled daily)
export { reconcileAiGatewayCostWorkflow } from "./ai-cost-reconciliation";
export * from "./approval-workflow";
// Atlas workflow (Atlas tab — analysis graph)
export {
	type AtlasWorkflowOutput,
	atlasWorkflow,
} from "./atlas";
export { attachmentFinalOrphanSweepWorkflow } from "./attachment-final-orphan-sweep";
// Attachment retention-purge workflow (scheduled daily).
export { attachmentRetentionPurgeWorkflow } from "./attachment-retention-purge";
// Attachment temp-orphan sweep workflow (scheduled daily, always registered)
export { attachmentTempOrphanSweepWorkflow } from "./attachment-temp-orphan-sweep";
// Audit log export workflow (opt-in, scheduled every 15 min when
// FABRIC_AUDIT_LOG_EXPORT_ENABLED=true)
export { auditLogExportWorkflow } from "./audit-log-export";
// Audit log retention workflow (opt-in, scheduled every 24h when
// FABRIC_AUDIT_LOG_RETENTION_ENABLED=true)
export { auditLogRetentionWorkflow } from "./audit-log-retention";
// Audit log sealing workflow (opt-in, scheduled hourly when
// FABRIC_AUDIT_LOG_SEALING_ENABLED=true)
export { auditLogSealWorkflow } from "./audit-log-seal";
// Authority session cleanup workflow
export { authorityCleanupWorkflow } from "./authority-cleanup";
// Auto-Analyze Meeting Transcript workflow (fire-and-forget — analyzes a
// freshly-synced monitored meeting transcript and creates a proposal)
export {
	type AutoAnalyzeMeetingTranscriptWorkflowInput,
	type AutoAnalyzeMeetingTranscriptWorkflowOutput,
	autoAnalyzeMeetingTranscriptWorkflow,
} from "./auto-analyze-meeting-transcript";
export { backgroundJobRetentionWorkflow } from "./background-job-retention";
export { backgroundJobWatchdogWorkflow } from "./background-job-watchdog";
// Backlog Apply Changes workflow (contextual backlog updater)
export {
	applyProgressQuery,
	type BacklogApplyChangesInput,
	type BacklogApplyChangesOutput,
	type BacklogApplyProgress,
	backlogApplyChangesWorkflow,
	cancelApplySignal,
} from "./backlog-apply-changes-workflow";
// Backlog Apply Watchdog workflow (every-5-min cron — recovers proposals stuck mid-apply)
export {
	type BacklogApplyWatchdogInput,
	type BacklogApplyWatchdogOutput,
	backlogApplyWatchdogWorkflow,
} from "./backlog-apply-watchdog";
// Backlog Context Analysis workflow (contextual backlog updater)
export {
	type AnalysisStatus,
	analysisProgressQuery,
	analysisResultQuery,
	type BacklogContextAnalysisInput,
	type BacklogContextAnalysisOutput,
	type BacklogContextAnalysisProgress,
	backlogContextAnalysisWorkflow,
	cancelAnalysisSignal,
} from "./backlog-context-analysis-workflow";
export * from "./batch-document-generation";
export * from "./browser-automation";
export * from "./browser-rag-ingestion";
// Newsletter — one release-notes screenshot a reviewer asked for (export queue)
export { captureNewsletterScreenshotWorkflow } from "./capture-newsletter-screenshot";
export * from "./chat-message";
export * from "./chat-title-generation";
// ChatGPT plan source-row sweep workflow (scheduled daily, Fizzy #3038)
export { chatGptPlanSourceSweepWorkflow } from "./chatgpt-plan-source-sweep";
// Code-Based Project Setup workflow (orchestrator → docs from GitHub)
export {
	type CodeBasedProjectSetupInput,
	type CodeBasedProjectSetupOutput,
	codeBasedProjectSetupWorkflow,
} from "./code-based-project-setup";
// Coding Instructions automatic sync poll (spec §6.1). Named, like the sync.
export { codeIndexRefreshPollWorkflow } from "./code-index-refresh-poll";
// Code Indexing workflow (Phase 2: AST-aware code indexing)
export {
	type CodeIndexingWorkflowInput,
	type CodeIndexingWorkflowOutput,
	codeIndexingWorkflow,
} from "./code-indexing";
// Coding Run workflow (background agent execution)
export {
	type CodingRunWorkflowInput,
	type CodingRunWorkflowOutput,
	cancelCodingRunSignal,
	codingRunStatusQuery,
	codingRunWorkflow,
	type ProviderCompletePayload,
	providerCompleteSignal,
} from "./coding-run-workflow";
// Connector Sync workflow (external data sources)
export {
	type ConnectorSyncConfig,
	type ConnectorSyncInput,
	type ConnectorSyncOutput,
	type ConnectorSyncProgress,
	type ConnectorSyncState,
	cancelSignal as connectorSyncCancelSignal,
	connectorScheduledSyncWorkflow,
	connectorSyncWorkflow,
	progressQuery as connectorSyncProgressQuery,
	type SyncCursor,
	type SyncPhase,
	type SyncStats,
	statusQuery as connectorSyncStatusQuery,
} from "./connector-sync";
// Context Deletion workflow (durable deletion for Notion pages, uploads, etc.)
export {
	type ContextDeletionWorkflowInput,
	type ContextDeletionWorkflowOutput,
	contextDeletionWorkflow,
} from "./context-deletion";
// Context Embedding workflow (durable embedding for Notion pages, uploads, etc.)
export {
	type ContextEmbeddingWorkflowInput,
	type ContextEmbeddingWorkflowOutput,
	contextEmbeddingWorkflow,
} from "./context-embedding";
// Context Summarization scan workflow (daily auto-trigger sweep)
export { contextSummarizationScanWorkflow } from "./context-summarization-scan-workflow";
// Context Summarization workflow (compressed project-history digest)
export {
	type ContextSummarizationInput,
	type ContextSummarizationOutput,
	contextSummarizationWorkflow,
} from "./context-summarization-workflow";
// Conversation-bundle embedding recovery (cron — finishes captured channel
// bundles whose embed failed or crashed, Fizzy #2228)
export {
	type ConversationBundleEmbeddingSweepInput,
	type ConversationBundleEmbeddingSweepOutput,
	conversationBundleEmbeddingSweepWorkflow,
} from "./conversation-bundle-embedding-sweep";
export { conversationRetentionWorkflow } from "./conversation-retention";
// Daily Brief workflow (cross-tool project digest)
export {
	briefProgressQuery,
	cancelBriefSignal,
	type DailyBriefPhase,
	type DailyBriefProgress,
	type GenerateDailyBriefInput,
	type GenerateDailyBriefOutput,
	generateDailyBriefWorkflow,
} from "./daily-brief-generation-workflow";
// Deep Researcher workflow (parallel sub-agent research coordination)
export {
	cancelSignal as deepResearcherCancelSignal,
	type DeepResearcherInput,
	type DeepResearcherOutput,
	type DeepResearcherPhase,
	type DeepResearcherProgress,
	type DeepResearcherState,
	deepResearcherWorkflow,
	progressQuery as deepResearcherProgressQuery,
	type ResearchComplexity,
	type SubAgentResult,
	type SubTask,
	statusQuery as deepResearcherStatusQuery,
	subAgentResultsQuery as deepResearcherSubAgentResultsQuery,
} from "./deep-researcher";
// Delivery Track Classification workflow (inverted-loop Slice 2)
export {
	type ClassificationStatus,
	classificationProgressQuery,
	type DeliveryTrackClassificationInput,
	type DeliveryTrackClassificationOutput,
	type DeliveryTrackClassificationProgress,
	deliveryTrackClassificationWorkflow,
} from "./delivery-track-classification-workflow";
// Deployment Execution workflow (child workflow for agent invocation)
export {
	cancelExecutionSignal as deploymentCancelExecutionSignal,
	type DeploymentExecutionInput,
	type DeploymentExecutionOutput,
	deploymentExecutionWorkflow,
	type ExecutionProgress,
	nativeDeploymentExecutionWorkflow,
	progressQuery as deploymentProgressQuery,
} from "./deployment-execution";
// Automatic duplicate detection (fire-and-forget background scan of new stories)
export {
	type DetectDuplicatesWorkflowInput,
	type DetectDuplicatesWorkflowOutput,
	detectDuplicatesWorkflow,
} from "./detect-duplicates";
// Re-export direct-chat with explicit names for queries
export {
	directChatProgressQuery,
	directChatStatusQuery,
	directChatWorkflow,
} from "./direct-chat";
// Direct Chat Post-Operation child workflow (fires Step 6
// as a fire-and-forget child via ABANDON parent-close policy so user-facing
// completion latency is decoupled from chat-thread persistence latency).
export {
	type DirectChatPostOperationInput,
	directChatPostOperationWorkflow,
} from "./direct-chat-post-operation";
// Discovery Run workflow (inverted-loop Slice 4)
export {
	cancelDiscoverySignal,
	type DiscoveryRunProgress,
	type DiscoveryRunStatusValue,
	type DiscoveryRunWorkflowInput,
	type DiscoveryRunWorkflowOutput,
	discoveryProgressQuery,
	discoveryRunWorkflow,
} from "./discovery-run-workflow";
// Document Embedding workflow (durable embedding for PRD/Proposal)
export {
	type DocumentEmbeddingWorkflowInput,
	type DocumentEmbeddingWorkflowOutput,
	documentEmbeddingWorkflow,
} from "./document-embedding";
// Document Embedding zombie-sweep workflow (scheduled cleanup of stale chunks)
export {
	type DocumentEmbeddingSweepWorkflowInput,
	type DocumentEmbeddingSweepWorkflowOutput,
	projectDocumentEmbeddingSweepWorkflow,
} from "./document-embedding-sweep";
export * from "./document-eval";
export {
	type DocumentFolderSyncWorkflowInput,
	documentFolderSyncWorkflow,
	syncDocumentFoldersNowSignal,
} from "./document-folder-sync";
export * from "./document-generation-child";
// Document Generation Watchdog workflow (cron — fails documents left GENERATING
// by a dispatch whose workflow never started)
export {
	type DocumentGenerationWatchdogInput,
	type DocumentGenerationWatchdogOutput,
	documentGenerationWatchdogWorkflow,
} from "./document-generation-watchdog";
export * from "./document-processing";
// Living Documents auto-refresh — hourly sweep + per-document refresh
export { documentRefreshWorkflow } from "./document-refresh";
export { documentRefreshDispatcherWorkflow } from "./document-refresh-dispatcher";
// Draft Project Cleanup workflow (daily cron sweeping abandoned wizard DRAFTs)
export {
	type DraftProjectCleanupWorkflowInput,
	type DraftProjectCleanupWorkflowOutput,
	draftProjectCleanupWorkflow,
} from "./draft-project-cleanup";
// Persisted in-review proposal draft (one per proposal+kind, team-shared)
export { draftProposalBodyWorkflow } from "./draft-proposal-body-workflow";
// Dynamic Agent workflow (Visual Builder execution)
export {
	cancelSignal as dynamicAgentCancelSignal,
	type DynamicAgentConfig,
	type DynamicAgentInput,
	type DynamicAgentOutput,
	type DynamicAgentProgress,
	type DynamicAgentWorkflowConfig,
	type DynamicAgentWorkflowState,
	dynamicAgentWorkflow,
	progressQuery as dynamicAgentProgressQuery,
	statusQuery as dynamicAgentStatusQuery,
} from "./dynamic-agent";
// Existing Project Setup workflow (multi-repo + sequential doc gen)
export {
	type ExistingProjectSetupInput,
	type ExistingProjectSetupOutput,
	existingProjectSetupWorkflow,
} from "./existing-project-setup";
// Meeting insights on demand (fire-and-forget — fills one digest meeting's
// summary/decisions/actions/questions cache when a user opens it)
export {
	type ExtractMeetingInsightsOnDemandWorkflowInput,
	type ExtractMeetingInsightsOnDemandWorkflowOutput,
	extractMeetingInsightsOnDemandWorkflow,
} from "./extract-meeting-insights-on-demand";
export { fabricKnowledgeRefreshWorkflow } from "./fabric-knowledge-refresh";
export {
	type FabricMentionReplyWorkflowInput,
	type FabricMentionReplyWorkflowOutput,
	fabricMentionReplyWorkflow,
} from "./fabric-mention-reply";
export { featureFlagRetentionWorkflow } from "./feature-flag-retention";
// Frame Export workflow (PDF generation)
export {
	type ExportFramePDFArgs,
	type ExportFramePDFResult,
	exportFrameToPDF,
} from "./frame-export";
// Newsletter — generate + send one external release-notes newsletter
export {
	type GenerateAndSendNewsletterInput,
	type GenerateAndSendNewsletterOutput,
	generateAndSendNewsletterWorkflow,
} from "./generate-and-send-newsletter";
// Pre-meeting agenda generation (fire-and-forget — drafts an agenda for one
// upcoming occurrence from prior digests, open action items, open decisions,
// and blocked work). #1901
export {
	type GenerateMeetingAgendaWorkflowInput,
	type GenerateMeetingAgendaWorkflowOutput,
	generateMeetingAgendaWorkflow,
} from "./generate-meeting-agenda";
// Publishing Suite Blog Post (fire-and-forget — one editable long-form draft
// for one topic, from its planning analysis and its own provenance). #1853
export {
	type GeneratePublishingBlogPostWorkflowInput,
	type GeneratePublishingBlogPostWorkflowOutput,
	generatePublishingBlogPostWorkflow,
} from "./generate-publishing-blog-post";
// Publishing Suite Case Study (fire-and-forget — one editable evidence-aware
// case study for one topic, from its planning analysis and its own
// provenance). #1854
export {
	type GeneratePublishingCaseStudyWorkflowInput,
	type GeneratePublishingCaseStudyWorkflowOutput,
	generatePublishingCaseStudyWorkflow,
} from "./generate-publishing-case-study";
// Publishing Suite LinkedIn Post (fire-and-forget — three labeled options for
// one topic, written so the opening line survives the feed's "see more" fold).
// #1851
export {
	type GeneratePublishingLinkedInPostWorkflowInput,
	type GeneratePublishingLinkedInPostWorkflowOutput,
	generatePublishingLinkedInPostWorkflow,
} from "./generate-publishing-linkedin-post";
// Publishing Suite Newsletter Blurb (fire-and-forget — one short, editable
// newsletter item for one topic, from its planning analysis and its own
// provenance). #1988
export {
	type GeneratePublishingNewsletterBlurbWorkflowInput,
	type GeneratePublishingNewsletterBlurbWorkflowOutput,
	generatePublishingNewsletterBlurbWorkflow,
} from "./generate-publishing-newsletter-blurb";
// Publishing Suite Planning & Analysis (fire-and-forget — one topic's planning
// worksheet, from its own provenance). #1851
export {
	type GeneratePublishingPlanningAnalysisWorkflowInput,
	type GeneratePublishingPlanningAnalysisWorkflowOutput,
	generatePublishingPlanningAnalysisWorkflow,
} from "./generate-publishing-planning-analysis";
// Publishing Suite Short Post / Tweet (fire-and-forget — three labeled options
// for one topic, from its planning analysis and its own provenance). #1853
export {
	type GeneratePublishingShortPostWorkflowInput,
	type GeneratePublishingShortPostWorkflowOutput,
	generatePublishingShortPostWorkflow,
} from "./generate-publishing-short-post";
// Publishing Suite Stakeholder Email (fire-and-forget — one editable stakeholder
// update for one topic, from its planning analysis and its own provenance).
// #1854
export {
	type GeneratePublishingStakeholderEmailWorkflowInput,
	type GeneratePublishingStakeholderEmailWorkflowOutput,
	generatePublishingStakeholderEmailWorkflow,
} from "./generate-publishing-stakeholder-email";
export { generatePublishingWalkthroughScriptWorkflow } from "./generate-publishing-walkthrough-script";
// Publishing Suite Webinar / Demo Script (fire-and-forget — one editable
// webinar/demo script for one topic, from its planning analysis and its own
// provenance). #1988
export {
	type GeneratePublishingWebinarScriptWorkflowInput,
	type GeneratePublishingWebinarScriptWorkflowOutput,
	generatePublishingWebinarScriptWorkflow,
} from "./generate-publishing-webinar-script";
// Time suggestions (fire-and-forget: one member's suggested time entries over
// a range of work dates, from their own activity).
export {
	type GenerateTimeSuggestionsWorkflowInput,
	type GenerateTimeSuggestionsWorkflowOutput,
	generateTimeSuggestionsWorkflow,
} from "./generate-time-suggestions";
// Glossy edition build (Fizzy #2589) — one claimed attempt per workflow
export { glossyEditionBuildWorkflow } from "./glossy-edition-build";
// Goal-Oriented Agent workflow (iterative goal achievement)
export {
	cancelSignal as goalOrientedCancelSignal,
	type ExecutedStep,
	type GoalOrientedAgentInput,
	type GoalOrientedAgentOutput,
	type GoalOrientedProgressUpdate,
	type GoalOrientedWorkflowState,
	type GoalVerificationResult,
	goalOrientedAgentWorkflow,
	nativeGoalOrientedAgentWorkflow,
	progressQuery as goalOrientedProgressQuery,
	type SuccessCriteria,
	statusQuery as goalOrientedStatusQuery,
} from "./goal-oriented-agent";
export * from "./hybrid-execution";
export { implementationCandidateScanWorkflow } from "./implementation-candidates";
// Knowledge hub: debounced topic summary (specs/2026-10-21-ai-artifacts-hub)
export { instructionConsolidationWorkflow } from "./instruction-consolidation";
export { instructionConsolidationSyncWorkflow } from "./instruction-consolidation-sync";
// Coding Instructions direct commit (Fizzy #2878 §10): one workflow per
// snapshot, waiting for its validation and then pushing one commit. Named,
// like the sync: only the workflow function belongs in the bundle's registry.
export { projectInstructionDirectCommitWorkflow } from "./instruction-direct-commit";
// Member proposal branches (Fizzy #2738 spec §6): one workflow per branch,
// signal-started by `wake`, owning every git write on that branch.
export {
	type ProposalBranchWorkflowInput,
	projectInstructionProposalBranchWorkflow,
	wakeSignal as proposalBranchWakeSignal,
} from "./instruction-proposal-branch";
export {
	type ProposalBranchRefreshWorkflowInput,
	projectInstructionProposalBranchRefreshWorkflow,
} from "./instruction-proposal-branch-refresh";
// Coding Instructions proposal pull requests (Fizzy #2563 spec §9): the
// five-minute sweeper. Named, like the sync.
export { instructionProposalPullRequestSweepWorkflow } from "./instruction-proposal-pull-request-sweep";
export { projectInstructionRevertCommitWorkflow } from "./instruction-revert-commit";
export { investigateProposalWorkflow } from "./investigate-proposal-workflow";
export { knowledgeTopicSummaryWorkflow } from "./knowledge-topic-summary";
// Meeting action item linking (fire-and-forget — matches one meeting's action
// items to the project's work items once its insights are ready). #1902
export {
	type LinkMeetingActionItemsWorkflowInput,
	type LinkMeetingActionItemsWorkflowOutput,
	linkMeetingActionItemsWorkflow,
} from "./link-meeting-action-items";
// Living Memory decision extraction (started after a synced file's embedding
// confirms a content version; one run per version)
export {
	livingMemoryDecisionExtractionWorkflow,
	livingMemoryDecisionFirstSyncScanWorkflow,
} from "./living-memory-decisions";
// Consolidated To Do list — assignment matcher (fire-and-forget: creates and
// updates one meeting's to-do rows once its insights are ready). #2340
export {
	type MatchMeetingActionItemOwnersWorkflowInput,
	type MatchMeetingActionItemOwnersWorkflowOutput,
	matchMeetingActionItemOwnersWorkflow,
} from "./match-meeting-action-item-owners";
export * from "./mcp-health-check";
// MCP OAuth-state / client-session cleanup workflow (hourly schedule)
export {
	type McpOAuthStateCleanupOutput,
	mcpOAuthStateCleanupWorkflow,
} from "./mcp-oauth-state-cleanup";
// MCP Server Ingestion workflow (Phase 1: Semantic Server Selection)
export {
	type McpServerIngestionInput,
	type McpServerIngestionOutput,
	mcpServerIngestionWorkflow,
	onMcpServerChangedWorkflow,
} from "./mcp-server-ingestion";
// MCP Tool Ingestion workflow
export {
	type McpToolIngestionInput,
	type McpToolIngestionOutput,
	mcpToolIngestionWorkflow,
	onMcpConfigChangedWorkflow,
	onMcpConfigDeletedWorkflow,
} from "./mcp-tool-ingestion";
export { meetingArchiveRetentionWorkflow } from "./meeting-archive-retention";
// Meeting Transcript Auto-Sync workflow (scheduled Teams transcript resync)
export {
	cancelMeetingTranscriptSyncSignal,
	type MeetingTranscriptSyncInput,
	type MeetingTranscriptSyncProgress,
	meetingTranscriptSyncProgressQuery,
	meetingTranscriptSyncWorkflow,
} from "./meeting-transcript-sync";
// Member Cascade Delete workflow (cleanup when user removed from org)
export {
	type MemberCascadeDeleteWorkflowInput,
	type MemberCascadeDeleteWorkflowOutput,
	memberCascadeDeleteWorkflow,
} from "./member-cascade-delete";
// Living Memory write (ADR-022): one workflow per receipt, doing the git write
// and recording how it ended. Named, like the sync: only the workflow function
// belongs in the bundle's registry.
export { memoryWriteWorkflow } from "./memory-write";
// Monitoring workflows
export {
	acknowledgedSignal as monitoringAcknowledgedSignal,
	type ErrorRateWeeklyDigestInput,
	errorRateWeeklyDigestWorkflow,
	type IncidentLifecycleInput,
	incidentLifecycleWorkflow,
	type ProjectServiceAlertDigestInput,
	type PruneOldIncidentsInput,
	projectServiceAlertDigestWorkflow,
	pruneOldIncidentsWorkflow,
	resolvedSignal as monitoringResolvedSignal,
	type StatusAnnouncementNotificationInput,
	type StatusPagePollerInput,
	type SyntheticProbeWorkflowInput,
	statusAnnouncementNotificationWorkflow,
	statusPagePollerWorkflow,
	syntheticProbeWorkflow,
} from "./monitoring";
// Newsletter — hourly dispatcher sweep
export { newsletterDispatcherWorkflow } from "./newsletter-dispatcher";
// Notification external delivery (per-recipient email + webhook fan-out)
export {
	type NotificationDeliveryWorkflowInput,
	type NotificationDeliveryWorkflowOutput,
	notificationDeliveryWorkflow,
} from "./notification-delivery";
// OAuth Tool and Server Ingestion workflows
export {
	oauthServerIngestionWorkflow,
	oauthToolIngestionWorkflow,
} from "./oauth-tool-ingestion-workflow";
// Re-export orchestrator with explicit names to avoid conflicts with approval-workflow
export {
	approvalSignal as orchestratorApprovalSignal,
	autoApproveAllSignal as orchestratorAutoApproveAllSignal,
	cancelSignal as orchestratorCancelSignal,
	followUpSignal,
	journeyStateQuery,
	orchestratorExecutionWorkflow,
	pendingApprovalQuery as orchestratorPendingApprovalQuery,
	pendingModificationQuery,
	planQuery as orchestratorPlanQuery,
	progressQuery as orchestratorProgressQuery,
	retryFromStepSignal as orchestratorRetryFromStepSignal,
	revokeAutoApproveSignal as orchestratorRevokeAutoApproveSignal,
	statusQuery as orchestratorStatusQuery,
	updateVariableSignal,
	variablesQuery as orchestratorVariablesQuery,
} from "./orchestrator";
// Export context manager utilities for external use
export {
	buildContextualDelegationMessage,
	buildStepContext,
	formatContextForPrompt,
	getContextSummary,
	mergeStepVariables,
	updateVariablesFromStep,
} from "./orchestrator/context-manager";
export type { CompletionWorkflowInput } from "./orchestrator/phases/completion";
// Orchestrator completion child workflow (fire-and-forget)
export { orchestratorCompletionWorkflow } from "./orchestrator/phases/completion";
export type { StepExecutionContext } from "./orchestrator/types";
// Orchestrator (modular multi-agent orchestration with full context propagation)
export * from "./orchestrator/types";
// Organization purge — the daily sweep that warns deactivated organizations and
// then destroys the ones whose 7-day window has closed (Fizzy #2462).
export {
	type OrganizationDeleteCleanupWorkflowInput,
	type OrganizationDeleteCleanupWorkflowOutput,
	organizationDeleteCleanupWorkflow,
} from "./organization-deletion";
// Project Overview refresh workflow (Fizzy #2188)
export {
	type OverviewRefreshWorkflowOutput,
	overviewRefreshWorkflow,
} from "./overview-refresh-workflow";
export {
	parlumeAutoJoinOccurrenceWorkflow,
	parlumeAutoJoinPlannerWorkflow,
} from "./parlume-auto-join";
export { parlumeChannelChatWorkflow } from "./parlume-channel-chat";
export {
	parlumeChannelNotificationIngressWorkflow,
	parlumeChannelNotificationWorkflow,
} from "./parlume-channel-notification";
export { parlumeConfirmedActionWorkflow } from "./parlume-confirmed-action";
export { parlumeMeetingTurnWorkflow } from "./parlume-meeting-turn";
export { parlumeNotesWorkflow } from "./parlume-notes";
export { parlumeRecapWorkflow } from "./parlume-recap";
export { parlumeTranscriptRetentionWorkflow } from "./parlume-retention";
export { parlumeSessionSweepWorkflow } from "./parlume-sweep";
export { parlumeWarmupWorkflow } from "./parlume-warmup";
// QA pipeline-results sync (cards 1834/1688) — live pull of CI Test Runs into the
// ingestion engine + RCA→BUG.
export {
	type SyncAllPipelineResultsResult,
	type SyncPipelineResultsWorkflowInput,
	syncAllPipelineResultsWorkflow,
	syncPipelineResultsWorkflow,
} from "./pipeline-results-sync";
// PM State Poll workflows (hourly PM tool state polling)
export {
	type AdoStatePollProjectInput,
	type AdoStatePollProjectOutput,
	adoStatePollProjectWorkflow,
} from "./pm-state-poll-project-workflow";
export {
	type AdoStatePollWorkflowOutput,
	adoStatePollWorkflow,
} from "./pm-state-poll-workflow";
// PM Sync Log retention workflow (opt-in, scheduled daily when
// FABRIC_PM_SYNC_LOG_RETENTION_ENABLED=true)
export { pmSyncLogRetentionWorkflow } from "./pm-sync-log-retention";
// PM Sync — preview conflicts fan-out workflow (AI Update proposal render)
export {
	type PmSyncPreviewConflictsItem,
	type PmSyncPreviewConflictsWorkflowInput,
	type PmSyncPreviewConflictsWorkflowOutput,
	pmSyncPreviewConflictsWorkflow,
} from "./pm-sync-preview-conflicts-workflow";
// PM Sync — single-story fire-and-forget workflow (manual edits, retries)
export {
	type PmSyncSingleStoryWorkflowInput,
	type PmSyncSingleStoryWorkflowOutput,
	pmSyncSingleStoryWorkflow,
} from "./pm-sync-single-story-workflow";
// Stuck PM-sync watchdog workflow (every-5-min schedule — retries or gives up
// on PM-sync rows left PENDING by a workflow that never ran)
export {
	type PmSyncStuckWatchdogInput,
	type PmSyncStuckWatchdogOutput,
	pmSyncStuckWatchdogWorkflow,
} from "./pm-sync-stuck-watchdog";
export { preInvestigateStoryWorkflow } from "./pre-investigate-story-workflow";
export * from "./project-chunking-analysis";
export * from "./project-context-embedding";
// Project context processing workflow (post-creation uploads: extract + embed)
export {
	type ProjectContextProcessingInput,
	type ProjectContextProcessingOutput,
	projectContextProcessingWorkflow,
} from "./project-context-processing";
// Living Memory repository sync (design 2026-09-23 §5.2, Fizzy #2657),
// started by the API on "project-documents". Named, not `export *`: only
// the workflow function belongs in the bundle's registry.
export { projectContextRepositorySyncWorkflow } from "./project-context-repository-sync";
export * from "./project-contexts-reprocess";
// Project deletion workflows (soft delete cleanup and permanent delete)
export {
	type ProjectDeleteCleanupWorkflowInput,
	type ProjectDeleteCleanupWorkflowOutput,
	type ProjectPermanentDeleteWorkflowInput,
	type ProjectPermanentDeleteWorkflowOutput,
	projectDeleteCleanupWorkflow,
	projectPermanentDeleteWorkflow,
} from "./project-deletion";
export * from "./project-document-generation";
export { projectImportWorkflow } from "./project-import";
export { projectInstructionReaperWorkflow } from "./project-instruction-reaper";
export { projectInstructionRepositoryPollWorkflow } from "./project-instruction-repository-poll";
// Coding Instructions repository sync (design 2026-09-23 §5.2). Named, not
// `export *`: only the workflow function belongs in the bundle's registry.
export { projectInstructionRepositorySyncWorkflow } from "./project-instruction-repository-sync";
export * from "./project-instruction-snapshot";
// Weave: Loom/Tapestry workflows removed — weave agents are now orchestrated
// by Fabric Loom via A2A agent delegation.
export * from "./project-rechunk";
export { projectRepositorySyncFollowUpWorkflow } from "./project-repository-sync-follow-up";
// Internal Analysis of a coordinated Proposal (Fizzy #2801), started by the
// document generation child workflow. Named: only the workflow function
// belongs in the bundle's registry.
export {
	type ProposalAnalysisWorkflowResult,
	proposalAnalysisWorkflow,
} from "./proposal-analysis";
// Proposal export to PDF and Word, and its daily cleanup (Fizzy #2946)
export { proposalExportWorkflow } from "./proposal-export";
export { proposalExportCleanupWorkflow } from "./proposal-export-cleanup";
// Feature prototype generation (Fizzy #2611)
export {
	type PrototypeRunOutcome,
	type PrototypeRunWorkflowInput,
	prototypeRunWorkflow,
} from "./prototype-run-workflow";
// Publishing Suite 1C-2d-2a — hourly reconciliation sweep (the cycle-level
// PENDING -> ABANDONED write and the enrolment pass that feeds it).
export {
	type PublishingNotificationReconcileOutput,
	publishingNotificationReconcileWorkflow,
} from "./publishing-notification-reconcile";
// Publishing Suggestion — daily dispatcher sweep (Publishing Suite 1A, Task 10)
export { publishingSuggestionDispatcherWorkflow } from "./publishing-suggestion-dispatcher";
// Publishing Suggestion workflow (Publishing Suite 1A — assert → collect →
// summarize → CAS persist)
export {
	type PublishingSuggestionStatus,
	type PublishingSuggestionWorkflowInput,
	publishingSuggestionWorkflow,
} from "./publishing-suggestion-generation-workflow";
// Fabric-orchestrated test runs.
export {
	cancelAgenticRunSignal,
	type QaAgenticRunWorkflowInput,
	qaAgenticRunWorkflow,
} from "./qa-agentic-run";
export { qaEvidenceRetentionWorkflow } from "./qa-evidence-retention";
export * from "./rag-context-retrieval";
// URL Source Schedules reconciliation workflow
export {
	type ReconcileUrlSourceSchedulesWorkflowInput,
	type ReconcileUrlSourceSchedulesWorkflowOutput,
	reconcileUrlSourceSchedulesWorkflow,
} from "./reconcile-url-source-schedules";
// Weekly sweep for orphaned workflow-builder schedules
export {
	type ReconcileWorkflowSchedulesWorkflowInput,
	type ReconcileWorkflowSchedulesWorkflowOutput,
	reconcileWorkflowBuilderSchedulesWorkflow,
} from "./reconcile-workflow-builder-schedules";
// Recurring-error detection — scheduled sweep + per-project scan.
export {
	type RecurringErrorSweepResult,
	recurringErrorScanProjectWorkflow,
	recurringErrorSweepWorkflow,
} from "./recurring-error-scan";
export { refillStoryCategoriesWorkflow } from "./refill-story-categories-workflow";
// Publishing Suite working-draft refinement (fire-and-forget — ONE revised
// document for one saved draft, for every content type). It writes a proposal on
// the working draft rather than a candidate, so a refinement consumes no version
// number and never appears in the candidates grid. Fizzy #1851 follow-up.
export {
	type RefinePublishingDraftWorkflowInput,
	type RefinePublishingDraftWorkflowOutput,
	refinePublishingDraftWorkflow,
} from "./refine-publishing-draft";
// Work-item body regeneration after a BUG <-> FEATURE conversion (Fizzy #2048)
export { regenerateBodyForKindWorkflow } from "./regenerate-body-for-kind-workflow";
// Repository Integration Health Check workflow (scheduled token validation)
export {
	type RepoHealthCheckInput,
	type RepoHealthCheckOutput,
	repoIntegrationHealthCheckWorkflow,
} from "./repo-integration-health-check";
export { requestSpanRetentionWorkflow } from "./request-span-retention";
// Roadmap recommendation workflow (project context → ROADMAP_RECOMMENDATION batch)
export {
	type RoadmapRecommendationInput,
	type RoadmapRecommendationOutcome,
	type RoadmapRecommendationOutput,
	type RoadmapRecommendationPhase,
	type RoadmapRecommendationProgress,
	roadmapRecommendationProgressQuery,
	roadmapRecommendationWorkflow,
} from "./roadmap-recommendation-workflow";
// Security finding AI false-positive review workflow (G7 — on-demand adversarial judge)
export {
	type ScanFindingReviewInput,
	type ScanFindingReviewOutput,
	scanFindingReviewWorkflow,
} from "./scan-finding-review";
// Schedule Trigger workflow (lightweight workflow for scheduled executions)
export {
	managedAgentRunScheduleWorkflow,
	type ScheduleTriggerInput,
	type ScheduleTriggerOutput,
	scheduleTriggerWorkflow,
} from "./schedule-trigger";
// Scheduled reports — 15-min dispatcher sweep
export { scheduledReportDispatcherWorkflow } from "./scheduled-report-dispatcher";
// Scheduled kickoff for workflow-builder schedules
export {
	type ScheduledWorkflowKickoffInput,
	type ScheduledWorkflowKickoffOutput,
	scheduledWorkflowKickoff,
} from "./scheduled-workflow-kickoff";
// Scope intake workflow (customer scope document → SCOPE_DOCUMENT proposal)
export {
	cancelIntakeSignal,
	intakeProgressQuery,
	type ScopeIntakeInput,
	type ScopeIntakeOutput,
	type ScopeIntakeProgress,
	type ScopeIntakeStatus,
	scopeIntakeWorkflow,
} from "./scope-intake-workflow";
// Security & Accessibility scan workflow
export {
	type SecurityAccessibilityScanInput,
	type SecurityAccessibilityScanOutput,
	securityAccessibilityScanWorkflow,
} from "./security-accessibility-scan";
// Security finding-grouping workflow ("Group into tickets" — clusters open
// Security/Accessibility findings into thematic backlog tickets)
export {
	type SecurityFindingGroupingInput,
	type SecurityFindingGroupingOutput,
	securityFindingGroupingWorkflow,
} from "./security-finding-grouping";
// Newsletter — send phase for a reviewer-approved draft (Fizzy 1869)
export {
	type SendApprovedNewsletterInput,
	type SendApprovedNewsletterOutput,
	sendApprovedNewsletterWorkflow,
} from "./send-approved-newsletter";
// Slack Channel Backfill workflow (per-channel one-shot wrapper over backfillSlackChannelActivity)
export {
	type SlackChannelBackfillInput,
	type SlackChannelBackfillOutput,
	slackChannelBackfillWorkflow,
} from "./slack-channel-backfill";
// Slack Channel Monitor workflow (event-driven ingestion from linked Slack channels)
export {
	cancelSlackChannelMonitorSignal,
	type SlackChannelMonitorInput,
	type SlackChannelMonitorProgress,
	type SlackMessageReceivedPayload,
	slackChannelMonitorProgressQuery,
	slackChannelMonitorWorkflow,
	slackMessageReceivedSignal,
} from "./slack-channel-monitor";
// Slack Huddle Notes Ingestion workflow (poll-based, passive AI-Updates context)
export {
	cancelSlackHuddleIngestSignal,
	type SlackHuddleIngestInput,
	type SlackHuddleIngestProgress,
	slackHuddleIngestProgressQuery,
	slackHuddleIngestWorkflow,
} from "./slack-huddle-ingest";
// Story sync workflow (PM tool integration)
export {
	cancelSyncSignal,
	progressQuery as storySyncProgressQuery,
	type StorySyncProgress,
	type StorySyncWorkflowInput,
	type StorySyncWorkflowOutput,
	storySyncWorkflow,
} from "./story-sync-workflow";
// Synced context deletion workflow (compare-and-set delete behind
// `fabric context push --prune`, Fizzy #2636)
export { syncedContextDeletionWorkflow } from "./synced-context-deletion";
// Teams Channel Monitor workflow (scheduled polling of linked Teams channels for backlog proposals)
export {
	cancelTeamsChannelMonitorSignal,
	type TeamsChannelMonitorInput,
	type TeamsChannelMonitorProgress,
	teamsChannelMonitorProgressQuery,
	teamsChannelMonitorWorkflow,
} from "./teams-channel-monitor";
// Teams Chat Monitor workflow (scheduled polling of linked Teams group chats for backlog proposals)
export {
	cancelTeamsChatMonitorSignal,
	type TeamsChatMonitorInput,
	type TeamsChatMonitorProgress,
	teamsChatMonitorProgressQuery,
	teamsChatMonitorWorkflow,
} from "./teams-chat-monitor";
// Teams Mention Handler workflow
export {
	teamsMentionHandlerWorkflow,
	teamsMentionSignal,
} from "./teams-mention-handler";
export * from "./template-execution";
// Template instance execution (replaces legacy reportGenerationWorkflow)
export {
	type TemplateInstanceExecutionInput,
	type TemplateInstanceExecutionOutput,
	templateInstanceExecutionWorkflow,
} from "./template-instance-execution";
// Durable AI test-case drafting (one run over one or more features)
export {
	type TestCaseDraftWorkflowInput,
	testCaseDraftWorkflow,
} from "./test-case-draft-workflow";
// Test case sync workflow (PM tool integration — QA feature)
export {
	cancelTestCaseSyncSignal,
	type TestCaseSyncProgress,
	type TestCaseSyncWorkflowInput,
	type TestCaseSyncWorkflowOutput,
	testCaseSyncProgressQuery,
	testCaseSyncWorkflow,
} from "./test-case-sync-workflow";
export {
	syncTranscriptFoldersNowSignal,
	type TranscriptFolderSyncWorkflowInput,
	transcriptFolderSyncWorkflow,
} from "./transcript-folder-sync";
export {
	type TranscriptRecordingsWorkflowInput,
	transcribeRecordingsNowSignal,
	transcriptRecordingsWorkflow,
} from "./transcript-recordings";
// Trigger System workflows (webhooks, schedules, mentions)
export {
	type ChannelMessageEvent,
	cancelSignal as triggerCancelSignal,
	channelMessageHandlerWorkflow,
	channelMessageSignal,
	executionCountQuery as triggerExecutionCountQuery,
	nextExecutionQuery as triggerNextExecutionQuery,
	type ParsedSchedule,
	pauseSignal as triggerPauseSignal,
	resumeSignal as triggerResumeSignal,
	type ScheduledTriggerInput,
	type ScheduleTriggerConfig,
	scheduledTriggerWorkflow,
	slackMentionHandlerWorkflow,
	slackMentionSignal,
	statusQuery as triggerStatusQuery,
	type TriggerConfig,
	type TriggerContext,
	type TriggerEvent,
	type TriggerOutputConfig,
	type TriggerType,
	type TriggerTypeConfig,
	type TriggerWorkflowInput,
	type TriggerWorkflowOutput,
	triggerEventWorkflow,
	updateScheduleSignal,
} from "./trigger-system";
export {
	type UploadedTranscriptIngestWorkflowInput,
	uploadedTranscriptIngestWorkflow,
} from "./uploaded-transcript-ingest";
// URL Context Sources crawl workflow (Firecrawl scrape/crawl orchestration)
export {
	computeNextRefreshAt,
	deriveIncludePaths,
	type UrlCrawlMode,
	type UrlRefreshMode,
	type UrlSourceCrawlWorkflowInput,
	type UrlSourceCrawlWorkflowOutput,
	type UrlSourceScope,
	urlSourceCrawlWorkflow,
} from "./url-source-crawl";
// Proposal Inbox duplicate verifier (fire-and-forget, one run per project)
export { verifyInboxDuplicatesWorkflow } from "./verify-inbox-duplicates";
// Weave Execution Watchdog workflow (every-5-min cron — kills stale rows)
export {
	type WeaveExecutionWatchdogInput,
	type WeaveExecutionWatchdogOutput,
	weaveExecutionWatchdogWorkflow,
} from "./weave-execution-watchdog";
// Wizard cleanup workflow (scheduled hourly)
export {
	type WizardCleanupWorkflowInput,
	type WizardCleanupWorkflowOutput,
	wizardCleanupWorkflow,
} from "./wizard-cleanup";
// Wizard context embedding workflow (RAG for project wizard)
export {
	type WizardContextEmbeddingInput,
	type WizardContextEmbeddingOutput,
	wizardContextEmbeddingWorkflow,
} from "./wizard-context-embedding";
// Wizard context processing workflow (unified: extract + embed)
export {
	type WizardContextProcessingInput,
	type WizardContextProcessingOutput,
	wizardContextProcessingWorkflow,
} from "./wizard-context-processing";
// Wizard to project binding workflow (bind embeddings when project is created)
export {
	type WizardToProjectBindingInput,
	type WizardToProjectBindingOutput,
	wizardToProjectBindingWorkflow,
} from "./wizard-to-project-binding";
export * from "./workflow-builder-execution";
// Workspace document processing
export {
	type WorkspaceDocumentProcessingInput,
	type WorkspaceDocumentProcessingOutput,
	workspaceDocumentDeletionWorkflow,
	workspaceDocumentProcessingWorkflow,
} from "./workspace-document-processing";

// Weave: Loom/Tapestry workflows removed — weave agents are now orchestrated
// by Fabric Loom via A2A agent delegation.

export { agentExecutionReceiptRecoveryWorkflow } from "./agent-execution-receipt-recovery";
export { codingRunFollowUpWorkflow } from "./coding-run-follow-up";
export { remoteCodingRunWorkflow } from "./coding-run-workflow";
export {
	type ContextQualityEvaluationWorkflowInput,
	type ContextQualityEvaluationWorkflowOutput,
	contextQualityEvaluationWorkflow,
} from "./context-quality-evaluation";
export { contextQualityRecoveryWorkflow } from "./context-quality-recovery";
export {
	type LoopCodingRunWorkflowInput,
	type LoopCodingRunWorkflowOutput,
	loopCancelSignal,
	loopCodingRunWorkflow,
	loopDecisionSignal,
	loopNudgeSignal,
} from "./loop-coding-run-workflow";
