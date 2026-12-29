/**
 * Export all activities
 * Activities must be exported from a single file for the worker
 */

// Original agent execution activities (registry-based)
// biome-ignore assist/source/organizeImports: Activity exports are intentionally grouped by domain.
export * from "./agent-execution";
// Durable AG-UI agent runs (CopilotKit document, feature and topic assistants)
export { runAgUiAgentActivity } from "./ag-ui-agent-run";
// Shared agent execution core module (reusable by deployment-execution, template-instance, etc.)
// Keep the shared executeAgentTurn helper out of worker registration.
export {
	loadMcpToolsForAgent,
	previewAgentTurn,
	buildAgentExecutionContext,
	buildSystemPrompt,
	buildUserInputContext,
	executeSavedAgentModelStep,
	executeSavedAgentToolStep,
	extractBuiltInToolNames,
	extractMcpConfigIds,
	buildKnowledgeContextPrompt,
	fetchKnowledgeSources,
	type PreviewAgentTurnInput,
	type PreviewAgentTurnResult,
	type ConnectionMappings,
	type InstanceConfig,
	type TemplateConfig,
} from "./agent-execution-core";
export type * from "./agent-execution-core/types";
// Agent health monitor activities (scheduled health checks for registered agents)
export {
	type AgentHealthCheckTarget,
	type CheckAgentHealthInput,
	type CheckAgentHealthOutput,
	checkAgentHealth,
	type GetAgentsNeedingHealthCheckInput,
	getAgentsNeedingHealthCheckActivity,
	type MarkStaleAgentsInput,
	type MarkStaleAgentsOutput,
	markStaleAgents,
} from "./agent-health-monitor";
// Agent loader activities
export {
	getAgentRoutingContext,
	loadAvailableAgents,
	updateAgentHealth,
} from "./agent-loader-activities";
// Agent Memory activities (COALA-inspired memory system)
export {
	type AgentMemoryToolResult,
	type ApplyMemoryEditInput,
	applyMemoryEditActivity,
	getAgentMemoryTools,
	type InitializeAgentMemoryInput,
	initializeAgentMemoryActivity,
	type LoadAgentMemoryInput,
	type LoadAgentMemoryOutput,
	loadAgentMemoryActivity,
	memoryListTool,
	memoryReadTool,
	memorySearchTool,
	memoryWriteTool,
	type ProposeMemoryUpdateInput,
	proposeMemoryUpdateActivity,
} from "./agent-memory";
// Agent supervisor activities (durable agent deployment)
export {
	type CancelPendingExecutionInput,
	type CheckDeploymentHealthInput,
	cancelPendingExecution,
	checkDeploymentHealth,
	type DeploymentConfig,
	type GetDeploymentConfigInput,
	getDeploymentConfig,
	type HealthCheckResult,
	type SaveDeploymentStateInput,
	type SelectTaskQueueInput,
	type StartAgentExecutionInput,
	saveDeploymentState,
	selectTaskQueue,
	startAgentExecution,
	type TaskQueueResult,
	type UpdateDeploymentHealthInput,
	type UpdateDeploymentStatusInput,
	updateDeploymentHealth,
	updateDeploymentStatus,
} from "./agent-supervisor";
// Agentic loop activities (advanced patterns: context pruning, sub-agent delegation)
export {
	type ConversationContext,
	createRunAgentTool,
	getAvailableAgents,
	getContextTokenCount,
	type Message,
	needsPruning,
	type PruneContextInput,
	type PruneContextOutput,
	pruneConversationContext,
	type RunAgentInput,
	type RunAgentMode,
	type RunAgentOutput,
	runAgent,
	searchDataSources,
} from "./agentic-loop";
export * from "./approval-activities";
// Atlas activities (Atlas tab — analysis graph build + AI describe)
export {
	type AtlasStructureResult,
	atlasDeriveBusinessActivity,
	atlasDescribeModulesActivity,
	atlasFinalizeActivity,
	atlasMarkStatusActivity,
	atlasRunStructureActivity,
} from "./atlas";
// Attachment final-orphan reconciliation sweep activity (daily schedule)
export { sweepAttachmentFinalOrphansActivity } from "./attachment-final-orphan-sweep";
// Attachment retention-purge activity (daily schedule).
export { purgeExpiredAttachmentsActivity } from "./attachment-retention-purge";
export { purgeExpiredRunEvidenceActivity } from "./qa-evidence-retention";
// Attachment temp-orphan sweep activity (daily schedule, always registered)
export { sweepAttachmentTempOrphansActivity } from "./attachment-temp-orphan-sweep";
// Audit log retention activities (opt-in, gated by FABRIC_AUDIT_LOG_RETENTION_ENABLED)
export { purgeExpiredAuditRowsActivity } from "./audit-log-retention";
export {
	failStaleBackgroundJobsActivity,
	purgeExpiredBackgroundJobsActivity,
} from "./background-job-retention";
// ChatGPT plan source-row sweep activity (daily schedule, Fizzy #3038)
export { sweepChatGptPlanSourceRowsActivity } from "./chatgpt-plan-source-sweep";
// Audit log sealing activities (opt-in, gated by FABRIC_AUDIT_LOG_SEALING_ENABLED)
export { sealAuditLogActivity } from "./audit-log-seal";
// Audit log export activities (opt-in, gated by FABRIC_AUDIT_LOG_EXPORT_ENABLED)
export { exportAuditLogActivity } from "./audit-log-export";
// Authority session cleanup activities
export { expireAuthoritySessionsActivity } from "./authority-cleanup";
// MCP OAuth-state / client-session cleanup activity (hourly schedule)
export {
	cleanupExpiredMcpOAuthStatesActivity,
	type McpOAuthStateCleanupResult,
} from "./mcp-oauth-state-cleanup";
export * from "./automation-template";
// Backlog apply watchdog activities (every-5-min cron — recovers proposals stuck mid-apply)
export * from "./backlog-apply-watchdog-activities";
export * from "./document-generation-watchdog-activities";
// Stuck PM-sync watchdog activities (every-5-min schedule — retries or gives up
// on PM-sync rows left PENDING). Named exports only: the module's constants
// must not become schedulable activities.
export {
	findStuckPmSyncRowsActivity,
	giveUpStuckPmSyncActivity,
	probeStuckPmSyncActivity,
	retryStuckPmSyncActivity,
	type StuckPmSyncRow,
} from "./pm-sync-stuck-watchdog-activities";
// Backlog-context activities are exported through withOrganizationLogContext:
// each run is wrapped in its input's organization log context so every log
// line it emits carries Properties["organizationId"] for tenant-scoped
// queries (security review of Fizzy #1234 — telemetry enrichment).
import {
	analyzeContextAndPropose as analyzeContextAndProposeImpl,
	applyBacklogChanges as applyBacklogChangesImpl,
	runBacklogDecisionPrecheckActivity as runBacklogDecisionPrecheckActivityImpl,
} from "./backlog-context/analyze-context";
import { autoAnalyzeMeetingTranscriptActivity as autoAnalyzeMeetingTranscriptActivityImpl } from "./backlog-context/auto-analyze-meeting-transcript";
import { draftProposalBodyActivity as draftProposalBodyActivityImpl } from "./backlog-context/draft-proposal-body";
import { investigateBacklogProposalActivity as investigateBacklogProposalActivityImpl } from "./backlog-context/investigate-proposal";
import { preInvestigateStoryActivity as preInvestigateStoryActivityImpl } from "./backlog-context/pre-investigate-story";
import {
	fetchDecisionsForBacklog as fetchDecisionsForBacklogImpl,
	fetchMeetingTranscript as fetchMeetingTranscriptImpl,
	fetchNotionPageContent as fetchNotionPageContentImpl,
	fetchSecurityFindingsForBacklog as fetchSecurityFindingsForBacklogImpl,
	fetchSlackMessagesForBacklog as fetchSlackMessagesForBacklogImpl,
	fetchTeamsMessagesForBacklog as fetchTeamsMessagesForBacklogImpl,
	listCalendarMeetings as listCalendarMeetingsImpl,
	retrieveProjectRagContext as retrieveProjectRagContextImpl,
} from "./backlog-context/fetch-context";
import { fetchApplicationLogsForBacklog as fetchApplicationLogsForBacklogImpl } from "./backlog-context/fetch-application-logs";
import { withOrganizationLogContext } from "./backlog-context/organization-context";

export {
	type AnalyzeContextInput,
	type ApplyBacklogChangesInput,
	type ApplyBacklogChangesResult,
	CHANGE_SOURCE_CONTEXTS,
	type ChangeProposal,
	ChangeProposalSchema,
	isUniqueViolation,
	mapPriority,
	mapSize,
	type RunBacklogDecisionPrecheckInput,
} from "./backlog-context/analyze-context";
export const analyzeContextAndPropose = withOrganizationLogContext(
	analyzeContextAndProposeImpl,
);
export const applyBacklogChanges = withOrganizationLogContext(
	applyBacklogChangesImpl,
);
export const runBacklogDecisionPrecheckActivity = withOrganizationLogContext(
	runBacklogDecisionPrecheckActivityImpl,
);
// Auto-analyze monitored meeting transcript activity (capture-as-is → proposal)
export {
	type AutoAnalyzeMeetingTranscriptInput,
	type AutoAnalyzeMeetingTranscriptOutput,
	type MarkMeetingTranscriptAnalysisFailedInput,
	MEETING_CAPTURE_USER_PROMPT,
	markMeetingTranscriptAnalysisFailedActivity,
} from "./backlog-context/auto-analyze-meeting-transcript";
export const autoAnalyzeMeetingTranscriptActivity = withOrganizationLogContext(
	autoAnalyzeMeetingTranscriptActivityImpl,
);
// Investigation of a saved proposal before review (sourceMetadata.investigation)
export type {
	InvestigateBacklogProposalInput,
	InvestigateBacklogProposalOutput,
} from "./backlog-context/investigate-proposal";
export const investigateBacklogProposalActivity = withOrganizationLogContext(
	investigateBacklogProposalActivityImpl,
);
// Pre-investigation of one work item (UserStory.preInvestigation)
export type {
	PreInvestigateStoryInput,
	PreInvestigateStoryOutput,
} from "./backlog-context/pre-investigate-story";
export const preInvestigateStoryActivity = withOrganizationLogContext(
	preInvestigateStoryActivityImpl,
);
// Persisted in-review proposal draft (one per proposal+kind, team-shared)
export type { DraftProposalBodyInput } from "./backlog-context/draft-proposal-body";
export const draftProposalBodyActivity = withOrganizationLogContext(
	draftProposalBodyActivityImpl,
);
export {
	type BacklogSnapshot,
	fetchBacklogSnapshot,
} from "./backlog-context/fetch-backlog-snapshot";
// Backlog Context activities (contextual backlog updater)
export type {
	CalendarMeeting,
	FetchMeetingTranscriptInput,
	FetchMeetingTranscriptOutput,
	FetchNotionPageContentInput,
	FetchNotionPageContentOutput,
	FetchSlackMessagesForBacklogInput,
	FetchSlackMessagesForBacklogOutput,
	FetchTeamsMessagesForBacklogInput,
	FetchTeamsMessagesForBacklogOutput,
	ListCalendarMeetingsInput,
	ListCalendarMeetingsOutput,
	RetrieveProjectRagContextInput,
	RetrieveProjectRagContextOutput,
} from "./backlog-context/fetch-context";
export const fetchDecisionsForBacklog = withOrganizationLogContext(
	fetchDecisionsForBacklogImpl,
);
export const fetchMeetingTranscript = withOrganizationLogContext(
	fetchMeetingTranscriptImpl,
);
export const fetchNotionPageContent = withOrganizationLogContext(
	fetchNotionPageContentImpl,
);
export const fetchSecurityFindingsForBacklog = withOrganizationLogContext(
	fetchSecurityFindingsForBacklogImpl,
);
export const fetchSlackMessagesForBacklog = withOrganizationLogContext(
	fetchSlackMessagesForBacklogImpl,
);
export const fetchTeamsMessagesForBacklog = withOrganizationLogContext(
	fetchTeamsMessagesForBacklogImpl,
);
export const listCalendarMeetings = withOrganizationLogContext(
	listCalendarMeetingsImpl,
);
export const retrieveProjectRagContext = withOrganizationLogContext(
	retrieveProjectRagContextImpl,
);
export type {
	FetchApplicationLogsInput,
	FetchApplicationLogsOutput,
} from "./backlog-context/fetch-application-logs";
export const fetchApplicationLogsForBacklog = withOrganizationLogContext(
	fetchApplicationLogsForBacklogImpl,
);
export * from "./browser-automation";
// Bulk runs pause for a ChatGPT plan reset and resume later (Fizzy #2770)
export {
	claimBulkRunResumeActivity,
	pauseBulkRunActivity,
} from "./bulk-run-pause";
export * from "./chat-activities";
// How long background work waits for a ChatGPT plan window to reset (Fizzy #2770)
export {
	assertSharedPlansNotSpentActivity,
	estimatePlanPoolResetActivity,
	notifyPlanWaitWorkStoppedActivity,
} from "./chatgpt-plan-wait";
// Code-Based Project Setup activities (GitHub MCP + orchestrator → docs)
export * from "./bitbucket-setup-overview";
export * from "./code-based-setup";
// Code Indexing activities (Phase 2: AST-aware code indexing)
export {
	type ChunkAndEmbedBatchOutput,
	type CleanupCloneDirInput,
	type CloneRepositoryInput,
	type CloneRepositoryOutput,
	type CodeIndexBatchInput,
	checkCodeIndexingEnabledActivity,
	checkCodeIndexRepositoryCredentialActivity,
	chunkAndEmbedBatchActivity,
	chunkAndEmbedMaterializedBatchActivity,
	cleanupCloneDirActivity,
	cloneRepositoryActivity,
	deleteChangedCodeVectorsActivity,
	deleteProjectCodeSymbolsActivity,
	type ExtractAndPersistSymbolsInput,
	type ExtractSymbolsActivityInput,
	type ExtractSymbolsActivityOutput,
	extractAndPersistSymbolsActivity,
	extractAndPersistMaterializedSymbolsActivity,
	extractSymbolsActivity,
	type FileManifestEntry,
	failCodeIndexActivity,
	type GenerateFileSummariesOutput,
	generateFileSummariesActivity,
	generateMaterializedFileSummariesActivity,
	getCodeEmbeddingModelActivity,
	initCodeIndexActivity,
	type PersistCodeSymbolsInput,
	type PersistCodeSymbolsOutput,
	type PrepareRepositoryInput,
	type PrepareRepositoryOutput,
	persistCodeSymbolsActivity,
	prepareRepositoryActivity,
	prepareRepositoryMetadataActivity,
	type ReadFileManifestSliceInput,
	type ResolveRepoTokenInput,
	type ResolveRepoTokenOutput,
	readFileManifestSliceActivity,
	resolveRepoTokenActivity,
	type ScanForSecretsInput,
	type ScanForSecretsOutput,
	type SelectChangedFilesFromManifestInput,
	type SelectChangedFilesFromManifestOutput,
	scanForSecretsActivity,
	selectChangedFilesFromManifestActivity,
	type UpdateCodeIndexInput,
	updateCodeIndexActivity,
	updateMaterializedCodeIndexActivity,
	type WalkFileTreeInput,
	type WalkFileTreeOutput,
	walkFileTreeActivity,
} from "./code-indexing";
// Coding Run activities (implementation session execution)
export {
	type AddCodingRunEventInput,
	addCodingRunEventActivity,
	type BuildImplementationPromptInput,
	buildImplementationPrompt,
	type CancelExecutionSessionInput,
	type CreateCodingRunRecordInput,
	type CreateExecutionSessionInput,
	cancelExecutionSession,
	createCodingRunRecord,
	createExecutionSession,
	type PollBackgroundAgentStatusOutput,
	type PollExecutionStatusInput,
	pollExecutionStatus,
	type SendExecutionPromptInput,
	type SyncCodingRunArtifactsInput,
	sendExecutionPrompt,
	syncCodingRunArtifacts,
	type UpdateCodingRunStatusInput,
	updateCodingRunStatusActivity,
} from "./coding-run";
// Spike run activities (plan Slice 3)
export {
	type ApplySpikeFindingsInput,
	applySpikeFindings,
	type BuildSpikePromptInput,
	buildSpikePrompt,
	type SyncSpikeArtifactsInput,
	type SyncSpikeArtifactsOutput,
	spikeBranchName,
	syncSpikeArtifacts,
} from "./coding-run/spike";
// Connector sync activities (data connections)
export {
	type ConnectorConfig,
	createSyncJobActivity,
	type Document as ConnectorDocument,
	discoverResources,
	fetchResourceDocuments,
	garbageCollect,
	generateEmbeddings,
	loadConnectorConfig,
	loadSyncCursor,
	type Resource as ConnectorResource,
	saveSyncCursor,
	scheduleNextSync,
	storeDocuments,
	testConnection,
	updateConnectorStatus,
	updateSyncJobActivity,
	validateConnectorWorkspaceTargets,
} from "./connector-sync";
// Context deletion activities (single context deletion for Notion pages, uploads, etc.)
export {
	type DeleteSingleContextInput,
	type DeleteSingleContextOutput,
	deleteSingleContextActivity,
} from "./context-deletion";
// Context embedding activities (single context embedding for Notion pages, uploads, etc.)
export {
	type EmbedSingleContextInput,
	type EmbedSingleContextOutput,
	embedSingleContextActivity,
} from "./context-embedding";
// Living Memory decision extraction (decisions in a synced file's confirmed
// version, offered as review candidates in the Decisions tab)
export { extractLivingMemoryDecisionsActivity } from "./living-memory-decisions/extract-decisions";
export { scanLivingMemoryFirstSyncFilesActivity } from "./living-memory-decisions/scan-first-sync-files";
// Knowledge hub: topic summaries (specs/2026-10-21-ai-artifacts-hub)
export * from "./instruction-consolidation";
export * from "./project-import";
export * from "./knowledge-topic-summary";
// Context Summarization activities (compressed project-history digests)
export * from "./context-summarization";
// Re-embeds project contexts stored without their contextual enrichment while
// the ChatGPT plan was spent (Fizzy #2770); runs in the bundle sweep's schedule
export {
	type ReenrichDeferredContextsResult,
	reenrichDeferredContextsActivity,
} from "./context-reenrichment-sweep";
// Conversation-bundle embedding recovery (scheduled sweep over captured channel
// bundles whose embed failed or crashed — Fizzy #2228)
export {
	type SweepConversationBundleEmbeddingsInput,
	type SweepConversationBundleEmbeddingsOutput,
	sweepConversationBundleEmbeddingsActivity,
} from "./conversation-bundle-embedding-sweep";
// Daily Brief activities (cross-tool project digest)
export {
	AHEAD_LOOKAHEAD_HOURS,
	type CollectAheadInput,
	type CollectDocumentChangesInput,
	type CollectDocumentChangesOutput,
	type CollectGitHubPullRequestsActivityInput,
	type CollectGitHubPullRequestsActivityOutput,
	type CollectGitHubReleasesActivityInput,
	type CollectGitHubReleasesActivityOutput,
	type CollectMeetingTranscriptsInput,
	type CollectMeetingTranscriptsOutput,
	type CollectMetricDriftInput,
	type CollectMetricDriftOutput,
	type CollectStoryActivityInput,
	type CollectStoryActivityOutput,
	type CollectTeamsProposalsInput,
	type CollectTeamsProposalsOutput,
	collectAhead,
	collectDocumentChanges,
	collectGitHubPullRequestsActivity,
	collectGitHubReleasesActivity,
	collectMeetingTranscripts,
	collectMetricDrift,
	collectStoryActivity,
	collectTeamsProposals,
	type DetectPriorityActionsInput,
	type DetectPriorityActionsOutput,
	detectPriorityActionsActivity,
	type ExtractedInsights,
	type ExtractMeetingInsightsInput,
	type ExtractMeetingInsightsOutput,
	extractMeetingInsightsActivity,
	type GitHubRepoFailure,
	MEETING_INSIGHTS_VERSION,
	loadReleaseNoteExclusionsActivity,
	type PersistDailyBriefInput,
	persistDailyBriefActivity,
	type StampMergedCodingRunsInput,
	type StampMergedCodingRunsOutput,
	type SummarizeDailyBriefInput,
	type SummarizeDailyBriefOutput,
	type SummarizeReleaseNotesInput,
	type SummarizeReleaseNotesOutput,
	shouldIncludeMeeting,
	stampMergedCodingRuns,
	summarizeDailyBriefActivity,
	summarizeReleaseNotesActivity,
} from "./daily-brief";
// Publishing Suggestion activities (Publishing Suite 1A — collectors, tenant
// assertion, summarizer, and the Task 9 persistence boundary).
export * from "./publishing-suggestion";
// Planning & Analysis activities (Publishing Suite 2A-2 — the topic worksheet's
// generator and its failure marker).
export * from "./publishing-blog-post";
export * from "./publishing-case-study";
export * from "./publishing-linkedin-post";
export * from "./publishing-newsletter-blurb";
export * from "./publishing-walkthrough-script/generate-walkthrough-script";
export * from "./publishing-planning";
export * from "./publishing-refine";
// Time suggestions a member generates for their own timesheet: collect and
// group their evidence, describe each block, store, and the failure marker.
export * from "./time-suggestions";
export * from "./parlume";
export * from "./code-index-refresh";
export * from "./parlume-auto-join";
export * from "./parlume-notes";
export * from "./parlume-notes-ready";
export * from "./parlume-recap";
export * from "./parlume-retention";
export * from "./feature-flag-retention";
export * from "./fabric-knowledge-refresh";
export { fileFeatureFlagCleanupProposals } from "./feature-flag-cleanup-proposals";
export * from "./parlume-sweep";
export * from "./implementation-candidates";
export * from "./parlume-channel-chat";
export * from "./parlume-confirmed-action";
export * from "./parlume-warmup";
export * from "./publishing-short-post";
export * from "./publishing-stakeholder-email";
export * from "./publishing-webinar-script";
// Deep Researcher activities (parallel sub-agent research workflow)
export * from "./deep-researcher";
// Deep Researcher activities (parallel sub-agent research coordination)
export {
	type AggregateResultsInput,
	type AggregateResultsOutput,
	type AnalyzeComplexityInput,
	type AnalyzeComplexityOutput,
	aggregateResults,
	analyzeComplexity,
	type CheckClarificationInput,
	type CheckClarificationOutput,
	checkClarificationNeeded,
	type DecomposeTaskInput,
	type DecomposeTaskOutput,
	decomposeTask,
	type EvaluateSuccessInput,
	type EvaluateSuccessOutput,
	type ExecuteDirectResearchInput,
	type ExecuteDirectResearchOutput,
	type ExecuteSubAgentInput,
	type ExecuteSubAgentOutput,
	evaluateSuccess,
	executeDirectResearch,
	executeSubAgent,
	type RefineSubTasksInput,
	type RefineSubTasksOutput,
	refineSubTasks,
} from "./deep-researcher";
// Delivery track classification (Slice 2 of the inverted-loop plan)
export {
	applyDeterministicTrackRules,
	buildClassificationPrompt,
	type ClassifyDeliveryTracksInput,
	type ClassifyDeliveryTracksOutput,
	classifyDeliveryTracks,
	type TrackClassificationResult,
} from "./delivery-track/classify";
// Deployment execution activities (Temporal-native agent execution)
export {
	buildExecutionContext,
	completeExecution,
	completeDurableDeploymentProjection,
	type DeploymentConfig as DeploymentExecutionConfig,
	type ExecutionContext,
	fetchKnowledge,
	type InvokeAgentResult,
	invokeDeploymentAgent,
	prepareDeploymentAgentTurn,
	finishDeploymentAgentTurn,
	loadConversationHistory,
	loadDeploymentConfiguration,
	saveConversationMessages,
	signalSupervisorCompletion,
} from "./deployment-execution";
export * from "./direct-chat";
// Discovery run activities (Slice 4 of the inverted-loop plan)
export {
	buildIntegrationContractPrompt,
	DISCOVERY_UNTRUSTED_END,
	DISCOVERY_UNTRUSTED_START,
	type DiscoveryEvidence,
	type DiscoverySources,
	type DraftIntegrationContractInput,
	type DraftIntegrationContractOutput,
	draftIntegrationContract,
	type GatherDiscoveryEvidenceInput,
	gatherDiscoveryEvidence,
	type IntegrationContract,
	IntegrationContractSchema,
	type PersistIntegrationContractInput,
	type PersistIntegrationContractOutput,
	type PostDiscoveryQuestionsInput,
	type PostDiscoveryQuestionsOutput,
	persistIntegrationContract,
	postDiscoveryQuestions,
	renderIntegrationContractMarkdown,
	type SetDiscoveryRunStatusInput,
	setDiscoveryRunStatus,
	summarizeOpenApi,
} from "./discovery";
export * from "./document-eval";
export * from "./document-processing";
// Living Documents auto-refresh activities (hourly sweep + per-document refresh)
export {
	dispatchDocumentRefreshActivity,
	findDueDocumentsActivity,
	runDocumentRefreshActivity,
} from "./document-refresh";
// Draft project cleanup activities (daily cron sweeping abandoned wizard DRAFTs)
export {
	type CleanupAbandonedDraftsInput,
	type CleanupAbandonedDraftsOutput,
	cleanupAbandonedDraftsActivity,
	type DraftProjectCandidate,
	findAbandonedDrafts,
	type InFlightLinkRow,
} from "./draft-project-cleanup";
// Automatic semantic duplicate detection (run by the detectDuplicates workflow)
export {
	type DetectDuplicateStoriesParams,
	type DetectDuplicateStoriesResult,
	detectDuplicateStoriesActivity,
} from "./duplicate-detection";
// Evidence report generation activities
export {
	type GenerateEvidenceReportInput,
	type GenerateEvidenceReportOutput,
	generateEvidenceReport,
} from "./evidence";
// Existing Project Setup activities (multi-repo + backlog ingest + sequential doc gen)
export {
	type AppendAnalysisContentChunkInput,
	appendAnalysisContentChunk,
	type CreateAnalysisContextRecordInput,
	type CreateAnalysisContextRecordOutput,
	type CreateExistingProjectDocumentRecordsInput,
	type CreateExistingProjectDocumentRecordsOutput,
	createAnalysisContextRecord,
	createExistingProjectDocumentRecords,
	type EmbedCodeAnalysisContextInput,
	embedCodeAnalysisContext,
	type IngestBacklogForRAGInput,
	type IngestBacklogForRAGOutput,
	ingestBacklogForRAG,
	type UpdateProjectRagSettingsInput,
	updateProjectRagSettings,
} from "./existing-project-setup";
// Fabric AI activities (https://github.com/Fabric-Pro/fabric-ai)
export {
	type AnalyzeYouTubeVideoInput,
	type AnalyzeYouTubeVideoOutput,
	analyzeYouTubeVideo,
	checkFabricHealth,
	type ExecuteFabricPatternInput,
	type ExecuteFabricPatternOutput,
	type ExtractYouTubeTranscriptInput,
	type ExtractYouTubeTranscriptOutput,
	executeFabricPattern,
	extractYouTubeTranscript,
	fabricAiActivities,
	type ListContextsOutput,
	// Strategy and context types
	type ListStrategiesOutput,
	listContextsActivity,
	listFabricPatternsActivity,
	// Strategies and contexts
	listStrategiesActivity,
	type ScrapeAndAnalyzeInput,
	type ScrapeAndAnalyzeOutput,
	// Web scraping and search types
	type ScrapeUrlInput,
	type ScrapeUrlOutput,
	type SearchAndAnalyzeInput,
	type SearchAndAnalyzeOutput,
	type SearchWebInput,
	type SearchWebOutput,
	scrapeAndAnalyzeActivity,
	// Web scraping and search
	scrapeUrlActivity,
	searchAndAnalyzeActivity,
	searchWebActivity,
	type TranscribeAndAnalyzeInput,
	type TranscribeAndAnalyzeOutput,
	type TranscribeAudioInput,
	type TranscribeAudioOutput,
	transcribeAndAnalyzeActivity,
	transcribeAudioActivity,
} from "./fabric-ai";
export * from "./fabric-mention-comments";
// Frame Export activities (PDF generation).
//
// The unsuffixed aliases are the activity type names `exportFrameToPDF` has
// scheduled since it shipped — see the comment on `FrameExportProxies` in
// `workflows/frame-export.ts`. Without them the worker registers nothing that
// workflow asks for and every frame export fails; with them the historical
// names resolve, so no scheduled command has to change. Do not remove them
// while histories that recorded those names can still be replayed.
export {
	generatePDFActivity,
	generatePDFActivity as generatePDF,
	getFrameContentActivity,
	getFrameContentActivity as getFrameContent,
	uploadToS3Activity,
	uploadToS3Activity as uploadToS3,
} from "./frame-export";
// Glossy edition build activities (Fizzy #2589)
export {
	detectGlossyOpportunitiesActivity,
	extractGlossyVisualActivity,
	failGlossyBuildActivity,
	finalizeGlossyBuildActivity,
	prepareGlossyBuildActivity,
	rewriteGlossySectionActivity,
} from "./glossy-edition";
// Goal-oriented agent activities (iterative goal achievement)
export {
	attemptStepRecovery,
	type CompleteGoalInput,
	type CreateGoalOrientedPlanInput,
	type CreateGoalOrientedPlanOutput,
	completeGoalExecution,
	completeDurableGoalProjection,
	createGoalOrientedPlan,
	type ExecuteGoalStepInput,
	type ExecuteGoalStepOutput,
	executeGoalStep,
	prepareGoalStep,
	finishGoalStep,
	type RecoveryInput,
	type RecoveryOutput,
	type VerifyGoalInput,
	verifyGoalAchievement,
} from "./goal-oriented-agent";
// Proposal Inbox duplicate verifier (run by verifyInboxDuplicatesWorkflow)
export {
	type VerifyInboxDuplicatesParams,
	type VerifyInboxDuplicatesResult,
	verifyInboxDuplicatesActivity,
} from "./inbox-duplicate-verification";
// Letta memory activities
export {
	cacheToolResult,
	getCachedToolResult,
	getCachedToolsSummary,
	getRoutingSuggestions,
	getRoutingSuggestions as getLettaRoutingSuggestions,
	initializeLettaMemory,
	recordExecution,
	recordExecution as recordLettaExecution,
} from "./letta-memory-activities";
// Letta security utilities
export {
	checkLettaRateLimit,
	LETTA_RATE_LIMITS,
	type LettaSecurityContext,
	LettaSecurityError,
	type LettaSecurityErrorCode,
	logSecurityEvent,
	MAX_CACHE_ENTRIES,
	MAX_CACHE_ENTRY_SIZE,
	MAX_MEMORY_BLOCK_SIZE,
	type SecurityValidationResult,
	sanitizeToolResult,
	validateLettaOperation,
	validateMemoryBlockContent,
	verifyLettaAgentOwnership,
} from "./letta-security";
export * from "./mcp-activities";
// MCP Tool Ingestion activities
export {
	type DeleteMcpToolsInput,
	type DeleteMcpToolsOutput,
	deleteMcpToolsActivity,
	type IngestAllMcpServersInput,
	type IngestAllMcpServersOutput,
	type IngestAllMcpToolsInput,
	type IngestAllMcpToolsOutput,
	// MCP Server Ingestion activities (Phase 1: semantic routing)
	type IngestMcpServerInput,
	type IngestMcpServerOutput,
	type IngestMcpToolsInput,
	type IngestMcpToolsOutput,
	ingestAllMcpServersActivity,
	ingestAllMcpToolsActivity,
	ingestMcpServerActivity,
	ingestMcpToolsActivity,
} from "./mcp-tool-ingestion";
// Meeting Transcript sync activities (auto-sync Teams meeting transcripts as project context)
export {
	type CheckTranscriptAlreadySyncedInput,
	checkTranscriptAlreadySynced,
	type FetchAndStoreMeetingTranscriptInput,
	type FetchAndStoreMeetingTranscriptOutput,
	fetchAndStoreMeetingTranscript,
	type GetLinkedMeetingJoinUrlsInput,
	getLinkedMeetingJoinUrlsActivity,
	type LinkedMeetingJoinUrl,
	type ListRecentMeetingInstancesInput,
	listRecentMeetingInstancesForLinkedUrls,
	type MeetingInstance,
	type UpdateMeetingTranscriptSyncLastRunInput,
	updateMeetingTranscriptSyncLastRunActivity,
} from "./meeting-transcript-sync";
// Uploaded transcript files (#1877)
export {
	type IngestUploadedTranscriptInput,
	type IngestUploadedTranscriptOutput,
	ingestUploadedTranscript,
	markUploadedTranscriptFailed,
	startUploadedTranscriptPipelines,
} from "./meeting-transcript-upload";
// OneDrive and SharePoint document folders (#2808)
export {
	type ConfirmDocumentFolderCandidatesOutput,
	confirmDocumentFolderCandidates,
	type DocumentFolderDeletion,
	type DocumentFolderSyncState,
	finishDocumentFolderContextDeletion,
	type ImportDocumentFolderFileOutput,
	importDocumentFolderFile,
	listDocumentFolderDeletions,
	listDocumentFolderImports,
	listDocumentFoldersToSync,
	markDocumentFolderFileDownloadFailed,
	type ReadDocumentFolderOutput,
	readDocumentFolder,
	recordDocumentFolderFileProcessing,
} from "./document-folder-sync";
// OneDrive transcript folders (#3507)
export {
	type ImportTranscriptFolderFileOutput,
	importTranscriptFolderFile,
	listTranscriptFoldersToSync,
	markTranscriptFolderFileFailed,
	readTranscriptFolder,
	recordTranscriptFolderFileOutcome,
} from "./transcript-folder-sync";
// MP4 meeting recordings in transcript folders (#3634)
export {
	listTranscriptRecordingsToTranscribe,
	markTranscriptRecordingFailed,
	transcribeTranscriptRecording,
} from "./transcript-recordings";
// Meeting Agenda activities (#1901 — pre-meeting agenda generation)
export * from "./meeting-agenda";
// Meeting Digest activities (#1902 — action item to work item linking)
export * from "./meeting-digest";
// Member cascade delete activities (cleanup when user removed from org)
export {
	clearUserOrgSessionsActivity,
	deleteUserAgentTemplateInstancesInOrgActivity,
	deleteUserChatsInOrgActivity,
	deleteUserMcpConfigsInOrgActivity,
	deleteUserProjectsInOrgActivity,
	deleteUserWorkflowsInOrgActivity,
	deleteUserWorkspacesInOrgActivity,
	type MemberCascadeDeleteInput,
	type MemberCascadeDeleteOutput,
	removeUserProjectMembershipsInOrgActivity,
	removeUserWorkspaceMembershipsInOrgActivity,
} from "./member-cascade-delete";
// Monitoring activities
export {
	type CloseIntegrationIncidentInput,
	type CloseIntegrationIncidentOutput,
	closeIntegrationIncident,
	type DispatchProjectServiceAlertDigestInput,
	type DispatchProjectServiceAlertDigestOutput,
	type DispatchWeeklyDigestInput,
	type DispatchWeeklyDigestOutput,
	dispatchProjectServiceAlertDigestActivity,
	dispatchWeeklyDigestActivity,
	type GetProviderRegistrationInput,
	getProviderRegistration,
	type IncidentDetectionMethod,
	type IncidentEventType,
	type IncidentKind,
	type IncidentSeverity,
	type IncidentStatus,
	type ListProviderRegistryInput,
	listProviderRegistry,
	type MarkProviderNotConfiguredInput,
	type MarkProviderNotConfiguredOutput,
	markProviderNotConfigured,
	type NotifyIncidentInput,
	type NotifyIncidentOutput,
	notifyIncident,
	type PollStatusPageInput,
	type PollStatusPageOpenIncident,
	type PollStatusPageOutput,
	type ProviderHealthStatus,
	type ProviderRegistrySerializable,
	type PruneIncidentsInput,
	type PruneIncidentsOutput,
	pollStatusPage,
	pruneIncidents,
	runSyntheticProbe,
	type DispatchStatusAnnouncementNotificationsActivityOutput,
	type DispatchStatusAnnouncementNotificationsInput,
	dispatchStatusAnnouncementNotificationsActivity,
	type SyntheticProbeOutput,
	type SyntheticProbeProviderKey,
	type UpsertIntegrationIncidentInput,
	type UpsertIntegrationIncidentOutput,
	upsertIntegrationIncident,
} from "./monitoring";
// Newsletter activities (external release-notes newsletter)
export {
	captureNewsletterScreenshotActivity,
	collectNewsletterTargetingActivity,
	createNewsletterCaptureRowsActivity,
	curateNewsletterFromReleasesActivity,
	curateStakeholderReleaseNotesActivity,
	dispatchNewsletterSendActivity,
	failNewsletterScreenshotCaptureActivity,
	finalizeNewsletterSendActivity,
	findDueNewsletterProjectsActivity,
	holdNewsletterForApprovalActivity,
	loadActiveSubscribersActivity,
	loadApprovedNewsletterSendActivity,
	publishNewsletterScreenshotsActivity,
	sendNewsletterApprovalChatMessagesActivity,
	sendNewsletterApprovalEmailsActivity,
	sendNewsletterChatMessagesActivity,
	sendNewsletterEmailsActivity,
} from "./newsletter";
// Notification external-delivery activities (email + webhook fan-out)
export {
	buildWebhookPayload,
	type DeliveryOutcome,
	type NotificationDeliveryActivityInput,
	sendNotificationEmailActivity,
	sendNotificationWebhookActivity,
} from "./notifications";
// Notion PRD sync activities (sync Notion page as PRD source)
// OAuth Tool Ingestion activities
export {
	// OAuth Server Ingestion activities (Phase 1: semantic routing)
	type IngestOAuthServerInput,
	type IngestOAuthServerOutput,
	type IngestOAuthToolsInput,
	type IngestOAuthToolsOutput,
	ingestOAuthIntegrationToolsActivity,
	ingestOAuthServerActivity,
} from "./oauth-tool-ingestion";
// Orchestrator activities - explicitly re-export to avoid conflicts
// Now using modular structure from ./orchestrator instead of monolithic orchestrator-activities.ts
export {
	// Iterative Agent Execution
	type AgentIterationResult,
	type AgentToolCall,
	// Intent-clarity (HITL clarifying question before planning)
	type AnalyzeIntentClarityInput,
	type AnalyzeIntentClarityResult,
	analyzeAndRoute,
	analyzeIntentClarityActivity,
	// Trust-based approval activities (Phase 3)
	analyzePlanApprovalActivity,
	// Plan Adaptation
	analyzePlanModificationActivity,
	// Fabric AI Pattern Enrichment (Strategy → Context → Pattern)
	applyFabricPatternEnrichment,
	applyPolicyEnrichment,
	// Tool Call Risk Assessment
	assessToolCallRisk,
	autoWireStepsActivity,
	type CheckStepAuthorityInput,
	type CheckStepAuthorityOutput,
	// Conversation Compaction (mid-execution history summarization)
	type CompactConversationInput,
	type CompactConversationResult,
	checkContextBudgetActivity,
	// Runtime authority check (Pipes-style authorization)
	approveAuthoritySessionActivity,
	checkStepAuthorityActivity,
	denyAuthoritySessionActivity,
	checkStepAutoApprovalActivity,
	// Recovery Management (Phase 2.3)
	classifyFailureActivity,
	checkCompletionClaimActivity,
	judgeDelegationRiskActivity,
	compactConversationHistoryActivity,
	createOrchestratorApprovalRequest,
	createTaskPlan,
	// Default-MCP routing — registry list activity (drives keyword scan)
	type DefaultEnabledMcpServerEntry,
	type DelegateToAgentInput,
	type DelegateToAgentOutput,
	delegateToAgent,
	detectOperationType,
	detectUserIntent,
	estimateStepTokensActivity,
	executeAgentAsTool,
	executeDatabricksKnowledgeSearchActivity,
	executeMcpTool,
	executeStep,
	type FabricPatternEnrichmentInput,
	type FabricPatternEnrichmentOutput,
	// Default-MCP routing — config lookup activity. The `findExcalidraw…`
	// alias is preserved for replay-compat against pre-rename histories.
	type FindDefaultMcpConfigArgs,
	type FindDefaultMcpConfigResult,
	fetchToolsFromServerIds,
	// Advisor chat turn terminal-state write (runs from the workflow's finally)
	finalizeConversationTurnActivity,
	findDefaultMcpConfigActivity,
	findExcalidrawConfigActivity,
	findSimilarTrajectory,
	type GenericVerificationInput,
	type GenericVerificationResult,
	getApprovalStatus as getOrchestratorApprovalStatus,
	getRetryDelayActivity,
	getTrustConfigActivity,
	// Step I/O Contracts (Phase 4.2)
	inferAndValidateContractsActivity,
	listDefaultEnabledMcpServersActivity,
	listFabricComponents,
	// Resource Preloading (Performance Optimization)
	loadInstanceMemoryActivity,
	preloadMcpToolsForConfigsActivity,
	preloadResourcesActivity,
	readAdvisorStoredResult,
	searchFabricContextActivity,
	// Publishes MCP default-tool analytics signals to the SSE pipeline
	// via Redis pub/sub.
	publishMcpDefaultToolSignalActivity,
	type ResolvedAgent,
	type RunAgentIterationInput,
	recordApprovalOutcomeActivity,
	reflectOnOutput,
	// Agent delegation activities (A2A protocol)
	resolveAgentEndpoint,
	// Workspace document retrieval
	retrieveWorkspaceDocumentsActivity,
	runAgentIteration,
	snapshotAdvisorAnswerActivity,
	saveTrajectory,
	// Tool, Agent & Integration Discovery (semantic search)
	searchAvailableAgents,
	searchAvailableIntegrations,
	searchAvailableTools,
	shouldRetryActivity,
	shouldSearchIntegrations,
	// Context Summarization (Phase 4.3)
	summarizeContextActivity,
	// Large Tool Result Summarization
	summarizeLargeToolResult,
	// Context Synthesis
	synthesizeContext,
	type ToolCallRiskAssessment,
	triggerWorkflow,
	updateApprovalTaskStatus,
	updateExecutionProgress,
	// Plan validation (Phase 2)
	validatePlan,
	validateWithALTK,
	// Operation verification (generic)
	verifyOperation,
} from "./orchestrator";
export * from "./orchestrator-memory";
// Orchestrator memory activities (Qdrant-based semantic memory)
export {
	embedAndStoreTrajectory,
	getHybridRoutingSuggestions,
	searchSemanticMemory,
} from "./orchestrator-memory-activities";
// PM Integration - Bulk-sync conflict guard (detect via preview, then stamp CONFLICT)
export { detectAndStampPmPushConflict } from "./pm-integration/detect-pm-push-conflict";
// PM Integration - Custom field read-mapping enumeration + preview
export {
	type EnumeratePmFieldsInput,
	type EnumeratePmFieldsResult,
	enumeratePmFields,
} from "./pm-integration/enumerate-pm-fields";
// PM Integration - Fetch PM hierarchy (epics, features, stories from PM tool)
export {
	detectAdoWorkItemTypes,
	type FetchPMHierarchyInput,
	fetchPMWorkItemsByType,
	type PMHierarchyResult,
} from "./pm-integration/fetch-pm-hierarchy";
// PM Integration - Hierarchy sync (epic, feature, story sync to PM tool)
export {
	type SyncWorkItemInput,
	type SyncWorkItemResult,
	syncWorkItemToPM,
	type WorkItemType,
} from "./pm-integration/hierarchy-sync";
// PM Integration - ADO State Polling activities
export {
	type FetchAdoWorkItemStatesInput,
	fetchAdoWorkItemStates,
	getAdoActiveProjects,
	type PmActiveProject,
	type PmWorkItemState,
	type ReconcileAdoStatesInput,
	type ReconcileAdoStatesResult,
	reconcileAdoStates,
	reconcileMissingTickets,
	reportPmScanJobClosed,
	reportPmScanJobOpened,
	updateProjectPollTimestamp,
} from "./pm-integration/pm-state-poll";
// PM Integration - ADO State Poll Activation
export { activateAdoStatePoll } from "./pm-integration/pm-state-poll-activation";
export {
	type PreviewPmFieldValue,
	type PreviewPmFieldValuesInput,
	type PreviewPmFieldValuesResult,
	previewPmFieldValues,
} from "./pm-integration/preview-pm-field-values";
// PM Integration - Conflict preview (read-only sibling of syncWorkItemToPM)
export {
	type PreviewPmSyncConflictInput,
	type PreviewPmSyncConflictResult,
	previewPmSyncConflict,
} from "./pm-integration/preview-pm-sync-conflict";
// PM Integration - Sync audit-log write helper (one row per sync outcome)
export {
	type RecordPmSyncLogInput,
	recordPmSyncLog,
} from "./pm-integration/record-pm-sync-log";
// PM Integration - Sync state recording activities (used by workflow catch path)
export {
	clearPmSyncPendingIfLeaked,
	type RecordPmSyncFailureInput,
	recordPmSyncFailure,
} from "./pm-integration/record-pm-sync-state";
// PM Integration - Server-side apply/proposal PM-config resolution (per-user + REST fallback)
export {
	type ResolveApplyPmConfigInput,
	type ResolveApplyPmConfigResult,
	resolveApplyPmConfig,
} from "./pm-integration/resolve-apply-pm-config";
// PM Integration activities (dynamic PM tool sync)
export {
	createOrUpdateStoryFromPMItem,
	deleteStoriesNotInPMList,
	discoverPMToolCapabilities,
	discoverPMToolCapabilitiesResult,
	fetchPMItemsByIds,
	getPMToolCapabilities,
	getStoriesToSync,
	listAllFizzyCards,
	listWorkItemsFromPM,
	renderAdoStoryFieldsForPush,
	searchWorkItemsFromPM,
	syncBulkStoriesToPM,
	syncStoryToPM,
	syncTaskToPM,
	updateStoryExternalRefs,
} from "./pm-integration/story-sync";
// Story link validation (`bulk-sync-link-guard-v1`) and push create under
// the PM create claim (`bulk-sync-create-claim-v1`).
export {
	checkStoryPmLink,
	createStoryInPmWithClaim,
} from "./pm-integration/create-story-in-pm-with-claim";
// Closes the PM_STORY_SYNC job row from storySyncWorkflow's `finally`.
export { closeStorySyncJob } from "./pm-integration/story-sync-job";
// Fills auto-fill work item categories after a PM pull.
export { autoFillStoryCategories } from "./story-categories/auto-fill";
export {
	closeStoryCategoryRefillJob,
	listStoriesForCategoryRefill,
	refillStoryCategoriesChunk,
} from "./story-categories/refill";
// PM Integration - Test case sync activities (QA feature)
export {
	createOrUpdateTestCaseFromPMItem,
	getTestCasesToSync,
	updateTestCaseExternalRefs,
} from "./pm-integration/test-case-sync";
// Test-case link validation (`test-case-sync-link-guard-v1`) and push create
// under the PM create claim (`test-case-sync-create-claim-v1`).
export {
	checkTestCasePmLink,
	createTestCaseInPmWithClaim,
} from "./pm-integration/create-test-case-in-pm-with-claim";
// PM Integration - Test case EXECUTION result push (deferred). Proxied by
// `testCaseSyncWorkflow` behind `patched("test-case-execution-sync-v1")`.
export { pushTestCaseExecutionToPM } from "./pm-integration/test-execution-sync";
// QA pipeline-results sync (cards 1834/1688) — the live "pull" from connected CI
// (ADO Test Runs) into the ingestion engine + RCA→BUG. Proxied by
// `syncPipelineResultsWorkflow`.
export { syncPipelineResultsForProject } from "./pipeline-results/sync-pipeline-results";
// Enumeration for the scheduled sweep — who to sync when nobody pressed a button.
export {
	listProjectsDueForPipelineSyncActivity,
	type ProjectDueForPipelineSync,
	reapStaleAgenticRunsActivity,
} from "./pipeline-results/list-projects-due-for-sync";
// Recurring-error detection — the scheduled sweep's enumeration and the
// per-project scan that files BUG proposals in the review inbox.
export { listProjectsDueForRecurringErrorScanActivity } from "./recurring-errors/list-projects";
export {
	type ScanRecurringErrorsInput,
	type ScanRecurringErrorsResult,
	scanRecurringErrorsForProject,
} from "./recurring-errors/scan-project";
// Fabric-orchestrated test runs — the "run" verb. The browser half drives one
// case; the lifecycle half resolves what to run and records the outcome through
// the SAME ingestion helpers CI results use.
export {
	type AgenticStepResult,
	type RunAgenticCaseInput,
	type RunAgenticCaseResult,
	runAgenticCase,
} from "./qa-agentic-run/run-case";
export {
	type RunScriptedCaseInput,
	runScriptedCase,
} from "./qa-agentic-run/run-scripted-case";
export {
	AGENTIC_RUN_BATCH_SIZE,
	loadStagedAgenticBatches,
	stageAgenticBatch,
} from "./qa-agentic-run/run-batching";
export {
	persistAgenticRun,
	prepareAgenticRun,
	recordAgenticCaseProgressActivity,
} from "./qa-agentic-run/run-lifecycle";
// Durable AI test-case drafting — the billable per-feature step, plus the
// ledger bookends its workflow drives.
export {
	type DraftTestCasesForFeatureInput,
	type DraftTestCasesForFeatureResult,
	draftTestCasesForFeature,
} from "./test-cases/draft-test-cases-for-feature";
// Feature prototype generation (Fizzy #2611)
export { assemblePrototypeContext } from "./prototypes/assemble-prototype-context";
export {
	draftPrototypeSpec,
	generatePrototype,
} from "./prototypes/generate-prototype";
export {
	beginPrototypeRun,
	cancelPrototypeRun,
	finalizePrototypeRun,
} from "./prototypes/prototype-run-job";
export { preparePrototypeDesignDocument } from "./prototypes/prototype-design-document";
export { resolvePrototypeStyle } from "./prototypes/resolve-prototype-style";
export { savePrototypeFrame } from "./prototypes/save-prototype-frame";
export {
	beginTestCaseDraftJob,
	finalizeTestCaseDraftJob,
	recordTestCaseDraftOutcome,
} from "./test-cases/test-case-draft-job";
// PM Sync Log retention activity (opt-in, gated by FABRIC_PM_SYNC_LOG_RETENTION_ENABLED)
export { purgeExpiredPmSyncLogRowsActivity } from "./pm-sync-log-retention";
// Operation-result chat message activity (#1412 — wired into completion
// phases by PR2; unused-but-registered in PR1 so the worker bundle is
// ready when the workflow callers ship).
export {
	type PostOperationResultInput,
	type PostOperationResultOutput,
	postOperationResultActivity,
} from "./post-operation-result";
export * from "./preflight-validation";
export * from "./project-context-embedding";
// Project context processing activities (post-creation uploads)
export {
	failContextTargetDocument,
	getProjectContextStatus,
	processProjectContext,
	retryProjectContext,
	updateProjectContextStatus,
} from "./project-context-processing";
// Living Memory repository sync (design 2026-09-23 §5.3, §5.4; Fizzy #2657):
// begin, sync, record. The module exports nothing else, so `export *`
// registers exactly these three. `syncContextTreeFromRepository` is a stub
// that fails every run as STORE_FAILED until PR 1 task T3b.
export * from "./project-context-repository-sync";
export * from "./project-repository-sync-follow-up";
export * from "./project-contexts-reprocess";
// Organization purge activities (reminder, guarded hard delete, and the
// vector / object-storage / billing teardown the cascade cannot reach).
export {
	type CancelOrganizationSubscriptionsInput,
	type CancelOrganizationSubscriptionsOutput,
	cancelOrganizationSubscriptionsActivity,
	type CaptureOrganizationSubscriptionIdsInput,
	type CaptureOrganizationSubscriptionIdsOutput,
	captureOrganizationSubscriptionIdsActivity,
	type DeleteOrganizationObjectsFromStorageInput,
	type DeleteOrganizationObjectsFromStorageOutput,
	deleteOrganizationObjectsFromStorageActivity,
	type DeleteOrganizationVectorsInput,
	type DeleteOrganizationVectorsOutput,
	deleteOrganizationVectorsActivity,
	type ExpiredOrganization,
	type GetExpiredOrganizationsInput,
	getExpiredOrganizationsActivity,
	type GetOrganizationsNeedingPurgeReminderInput,
	getOrganizationsNeedingPurgeReminderActivity,
	type OrganizationNeedingPurgeReminder,
	type PermanentDeleteOrganizationFromDbInput,
	type PermanentDeleteOrganizationFromDbOutput,
	permanentDeleteOrganizationFromDbActivity,
	type SendOrganizationDeletionReminderInput,
	type SendOrganizationDeletionReminderOutput,
	sendOrganizationDeletionReminderActivity,
} from "./organization-deletion";
// Project deletion activities (soft delete, permanent delete, cleanup)
export {
	captureProjectDocumentIdsActivity,
	type DeleteProjectAttachmentsFromStorageInput,
	type DeleteProjectAttachmentsFromStorageOutput,
	type DeleteProjectFromQdrantInput,
	type DeleteProjectFromQdrantOutput,
	deleteProjectAttachmentsFromStorageActivity,
	deleteProjectDocumentBlobsFromStorageActivity,
	deleteProjectFromQdrantActivity,
	type ExpiredProject,
	type GetExpiredProjectsInput,
	getExpiredProjectsActivity,
	getProjectsNeedingReminderActivity,
	type PermanentDeleteProjectFromDbInput,
	type PermanentDeleteProjectFromDbOutput,
	type ProjectNeedingReminder,
	permanentDeleteProjectFromDbActivity,
	type SendProjectDeletionReminderInput,
	type SendProjectDeletionReminderOutput,
	sendProjectDeletionReminderActivity,
} from "./project-deletion";
export { monitoredProjectExistsActivity } from "./monitored-project";
export * from "./project-document-generation";
export * from "./project-instructions";
// Coding Instructions proposal pull requests (Fizzy #2563 spec §6, §9). The
// module exports only activities (its helpers live in ./lib), so `export *`
// registers exactly its readiness, open, recover, close, reconcile,
// merge-sync dispatch, selection, deferral and restart activities.
export * from "./instruction-proposal-pull-requests";
// Member proposal branches (Fizzy #2738 spec §6). The module exports only
// activities (its helpers live in ./lib/instruction-branch-*), so `export *`
// registers exactly its claim, append, recovery, re-observation, create,
// lookup, retry opening, release and revert activities.
export * from "./instruction-proposal-branches";
// Direct commits to a repository-backed project's synced branch (Fizzy #2878
// §10). The module exports only activities (its helpers live in
// ./lib/instruction-direct-commit), so `export *` registers exactly its
// readiness and commit activities.
export * from "./instruction-direct-commit";
// Living Memory writes (ADR-022). The module exports only activities (its
// helpers live in ./lib/memory-write-*), so `export *` registers exactly its
// run, record, report and sync-kick activities.
export * from "./memory-write";
// Automatic repository sync poll (spec §6.1, §8.2). Named, so a future
// export of that module cannot become a schedulable activity by accident.
export {
	checkInstructionSyncRemoteHead,
	claimDueInstructionSyncChecks,
	sweepInstructionSyncTempDirs,
} from "./project-instruction-repository-poll";
// Coding Instructions repository sync: begin, acquire, settle, record. The
// module exports nothing else, so `export *` registers exactly these four.
export * from "./project-instruction-repository-sync";
export { reapInstructionSnapshots } from "./project-instructions-reaper";
export { reapInstructionStorageCleanupReceipts } from "./project-instruction-storage-cleanup-reaper";
export { reapStrandedContextSyncReceipts } from "./project-context-sync-receipt-reaper";
export { reapStrandedInstructionSyncReceipts } from "./project-instruction-sync-receipt-reaper";
// Project metadata activities (orchestrator project context injection)
export {
	getProjectMetadataActivity,
	listMeetingTranscriptsActivity,
	retrieveProjectContextsActivity,
} from "./project-metadata";
export * from "./prompt-activities";
// Coordinated Proposal job (Fizzy #2801): plan, visuals and Internal Analysis.
// Named, not `export *`: the prompt resolver in lib/proposal-artifact is a
// helper, not an activity.
export {
	clearProposalLiveContent,
	createProposalAnalysisRun,
	failProposalAnalysisRun,
	generateProposalVisuals,
	planProposalArtifact,
	runProposalAnalysis,
} from "./proposal-artifact";
// Proposal export to PDF and Word, and its daily cleanup (Fizzy #2946).
export {
	cleanupExpiredProposalExportsActivity,
	exportProposalDocumentActivity,
} from "./proposal-export";
export * from "./rag-activities";
// Repository Integration Health Check activities (token validation, refresh, PAT check)
export {
	type CheckIntegrationHealthInput,
	type CheckIntegrationHealthOutput,
	checkRepoIntegrationHealth,
	type FetchActiveIntegrationsOutput,
	fetchActiveRepoIntegrations,
	type LogRepoContextAccessedInput,
	logRepoContextAccessedActivity,
	type ValidatePatInput,
	type ValidatePatOutput,
	validateAzureDevOpsPat,
} from "./repo-health-check";
export { purgeExpiredConversationsActivity } from "./conversation-retention";
export { purgeExpiredRequestSpansActivity } from "./request-span-retention";
// Sandbox activities (Cloudflare Sandbox for code execution)
export {
	type CommitInput,
	type CreateSandboxSessionInput,
	commitInSandbox,
	createSandboxSession,
	destroySandboxSession,
	type ExecInput,
	execInSandbox,
	executeCodeChangeWorkflow,
	type FileInput,
	finalizeCodeChanges,
	getSandboxDiff,
	type PushInput,
	pushFromSandbox,
	type RunClaudeInput,
	readSandboxFile,
	runClaudeInSandbox,
	type SandboxSessionContext,
	type WriteFileInput,
	writeSandboxFile,
} from "./sandbox";
// Schedule trigger activities (for Temporal scheduled executions)
export {
	signalSupervisorForScheduledExecution,
	dispatchManagedAgentScheduledExecution,
} from "./schedule-trigger";
// Scheduled report activities (fire due report instances on a 15-min Temporal Schedule)
export {
	dispatchScheduledReportActivity,
	findDueReportInstancesActivity,
	reconcileScheduledReportInstancesActivity,
} from "./scheduled-report";
// Project Overview refresh activities (Fizzy #2188)
export {
	type CompleteOverviewRefreshInput,
	type CompleteOverviewRefreshOutput,
	completeOverviewRefresh,
	failOverviewRefresh,
	generateOverviewRefresh,
	type OverviewRefreshWorkflowInput,
} from "./overview-refresh";
// Roadmap recommendation activities (project context → ROADMAP_RECOMMENDATION batch)
export {
	type GatherRoadmapRecommendationContextInput,
	type GatherRoadmapRecommendationContextOutput,
	gatherRoadmapRecommendationContext,
	type PersistRoadmapRecommendationsInput,
	type PersistRoadmapRecommendationsOutput,
	persistRoadmapRecommendations,
	type RoadmapRecommendationEntryPoint,
	type RoadmapRecommendationStats,
} from "./roadmap-recommendation";
// Scope intake activities (customer scope document → SCOPE_DOCUMENT proposal)
export {
	type AwaitContextExtractedInput,
	type AwaitContextExtractedOutput,
	awaitContextExtracted,
	type ExtractScopeItemsInput,
	type ExtractScopeItemsOutput,
	extractScopeItems,
	type PersistScopeProposalInput,
	type PersistScopeProposalOutput,
	persistScopeProposal,
	prePassScopeDocument,
	type ScopePrePass,
	type ScopeRow,
} from "./scope-intake";
// Search Project Slack Messages (Slack parity with Teams)
export {
	checkProjectHasSlackIntegration,
	type FetchRecentSlackMessagesInput,
	type FetchRecentSlackMessagesResult,
	fetchRecentSlackMessages,
	SEARCH_SLACK_MESSAGES_TOOL_DEFINITION,
	type SearchProjectSlackMessagesInput,
	type SearchProjectSlackMessagesResult,
	type SlackSearchMessage,
	searchProjectSlackMessages,
} from "./search-project-slack-messages";
export {
	checkProjectHasTeamsIntegration,
	type FetchRecentTeamsMessagesInput,
	type FetchRecentTeamsMessagesResult,
	fetchRecentTeamsMessages,
	type SearchProjectTeamsMessagesInput,
	type SearchProjectTeamsMessagesResult,
	searchProjectTeamsMessages,
	type TeamsSearchMessage,
} from "./search-project-teams-messages";
export {
	createFirstClassFrame,
	getFirstClassFrame,
	listFirstClassFrames,
	shareFirstClassFrame,
	updateFirstClassFrame,
} from "./shared/frame-service";
// Agent Skills tool dispatch (for list_skills / load_skill / read_skill_file)
export {
	type ExecuteSkillToolInput,
	type ExecuteSkillToolOutput,
	executeSkillToolActivity,
} from "./skill-tool-execution";
// Slack Channel Monitor activities (event-driven ingestion from linked Slack channels)
export {
	type AnalyzeSlackThreadInput,
	type AnalyzeSlackThreadOutput,
	analyzeSlackThreadActivity,
	type BackfillSlackChannelInput,
	type BackfillSlackChannelOutput,
	backfillSlackChannelActivity,
	type FetchSlackThreadContextInput,
	type FetchSlackThreadContextOutput,
	fetchSlackThreadContextActivity,
	formatSlackThreadForBacklog,
	type GetLinkedHuddleChannelsInput,
	getLinkedHuddleChannelsActivity,
	type IngestHuddleNotesForChannelInput,
	type IngestHuddleNotesForChannelOutput,
	ingestHuddleNotesForChannelActivity,
	type LinkedHuddleChannel,
	type RecordSlackChannelFailureForKeyInput,
	type RecordSlackChannelFailureInput,
	recordSlackChannelFailureActivity,
	recordSlackChannelFailureForKeyActivity,
	type SlackThreadMessage,
	type UpdateSlackChannelCursorInput,
	type UpdateSlackChannelMonitorLastRunInput,
	type UpdateSlackHuddleIngestLastRunInput,
	updateSlackChannelCursorActivity,
	updateSlackChannelMonitorLastRunActivity,
	updateSlackHuddleIngestLastRunActivity,
} from "./slack-channel-monitor";
// Work-item body regeneration after a BUG <-> FEATURE conversion (Fizzy #2048)
export {
	type CloseRegenerationJobInput,
	type CloseRegenerationJobStatus,
	closeRegenerationJobActivity,
} from "./stories/close-regeneration-job";
export {
	type RegenerateBodyForKindInput,
	type RegenerateBodyForKindResult,
	type RegenerateBodyForKindStatus,
	regenerateBodyForKindActivity,
} from "./stories/regenerate-body-for-kind";
// Synced context deletion activities (the three steps of
// syncedContextDeletionWorkflow and its realtime publish, Fizzy #2636). Only
// the activities and their types: every value exported here is schedulable
// by any workflow.
export {
	type ClaimSyncedContextForDeletionOutput,
	claimSyncedContextForDeletion,
	type DeleteSyncedContextRowOutput,
	deleteSyncedContextRow,
	deleteSyncedContextVectors,
	type PublishSyncedContextDeletedInput,
	publishSyncedContextDeleted,
} from "./synced-context-deletion";
// Live URL retrieval activities used by project analysis.
export {
	gatherLiveUrlSources,
	formatLiveUrlSourcesForPrompt,
	type GatherLiveUrlSourcesInput,
	type LiveUrlContentMode,
	type LiveUrlContent,
} from "./live-url-sources";
// Teams Channel Monitor activities (scheduled poll of linked Teams channels for backlog proposals)
export {
	type AnalyzeChannelThreadInput,
	type AnalyzeChannelThreadOutput,
	analyzeChannelThreadActivity,
	type ClearTeamsChannelFailureInput,
	clearTeamsChannelFailureActivity,
	type FetchedThread,
	type FetchedThreadReply,
	type FetchNewChannelThreadsInput,
	type FetchNewChannelThreadsOutput,
	type FinalizeClaimedProposalInput,
	type FinalizeClaimedProposalOutput,
	fetchNewChannelThreadsActivity,
	finalizeClaimedProposalActivity,
	finalizePendingProposalActivity,
	formatTeamsThreadForBacklog,
	type GetLinkedChannelsForMonitorInput,
	getLinkedChannelsForMonitorActivity,
	type LinkedChannelForMonitor,
	type RecordTeamsChannelFailureInput,
	recordTeamsChannelFailureActivity,
	setTeamsChannelScanPageTokenActivity,
	type UpdateTeamsChannelMonitorLastRunInput,
	updateTeamsChannelCursorActivity,
	updateTeamsChannelMonitorLastRunActivity,
} from "./teams-channel-monitor";
// Teams Chat Monitor activities (scheduled poll of linked Teams group chats for backlog proposals)
export {
	type AnalyzeChatThreadInput,
	type AnalyzeChatThreadOutput,
	analyzeChatThreadActivity,
	type ClearTeamsChatFailureInput,
	clearTeamsChatFailureActivity,
	type FetchedChatMessage,
	type FetchedChatThread,
	type FetchNewChatThreadsInput,
	type FetchNewChatThreadsOutput,
	fetchNewChatThreadsActivity,
	formatTeamsChatThreadForBacklog,
	type GetLinkedChatsForMonitorInput,
	getLinkedChatsForMonitorActivity,
	type LinkedChatForMonitor,
	type RecordTeamsChatFailureInput,
	recordTeamsChatFailureActivity,
	setTeamsChatScanPageTokenActivity,
	type UpdateTeamsChatMonitorLastRunInput,
	updateTeamsChatCursorActivity,
	updateTeamsChatMonitorLastRunActivity,
} from "./teams-chat-monitor";
// Teams Mention activities
export {
	loadTeamsThreadMapping,
	postToTeams,
	saveTeamsThreadMappingContext,
	upsertTeamsThreadMapping,
} from "./teams-mention";
// Template Instance activities (replaces legacy report-generation)
export {
	emitReportExecutionNotification,
	executeAgentDataGatheringLoop,
	executeInstanceAiAnalysis,
	fetchInstanceDataSources,
	fetchReportTemplateSkills,
	fetchTemplateInstanceWithTemplate,
	indexInstanceArtifactForRag,
	renderInstanceReport,
	resolveReportConnections,
	sendReportExecutionEmail,
	storeInstanceArtifact,
	templateInstanceActivities,
	updateInstanceExecutionStatus,
} from "./template-instance";
// Template Instance data fetching (handler-based with RAG support)
export {
	cleanupRagCollection,
	executeAiAnalysis,
	fetchDataSources,
} from "./template-instance/data-fetching";
export * from "./title-activities";
// Trigger System activities (webhooks, schedules, Slack mentions)
export * from "./trigger-system/index";
// URL Context Sources activities (Firecrawl scrape/crawl + per-page upsert/embed + schedule reconciliation)
export {
	type BulkInitUrlPagesActivityInput,
	type BulkInitUrlPagesActivityOutput,
	bulkInitUrlPagesActivity,
	type CompanyUrlCrawlGateActivityInput,
	type CompanyUrlCrawlGateActivityOutput,
	companyUrlCrawlGateActivity,
	type EmbedUrlPageActivityInput,
	type EmbedUrlPageActivityOutput,
	embedUrlPageActivity,
	type FirecrawlCrawlActivityInput,
	type FirecrawlCrawlActivityOutput,
	type FirecrawlMapActivityInput,
	type FirecrawlMapActivityOutput,
	type FirecrawlScrapeActivityInput,
	type FirecrawlScrapeActivityOutput,
	firecrawlCrawlActivity,
	firecrawlMapActivity,
	firecrawlScrapeActivity,
	type PruneOrphanUrlPagesActivityInput,
	type PruneOrphanUrlPagesActivityOutput,
	pruneOrphanUrlPagesActivity,
	type RecordUrlPageFetchFailureActivityInput,
	type RecordUrlPageFetchFailureActivityOutput,
	type RecordUrlPageRetryFailureActivityInput,
	type RecordUrlPageRetryFailureActivityOutput,
	type ReconcileUrlSourceSchedulesActivityInput,
	type ReconcileUrlSourceSchedulesActivityOutput,
	reconcileUrlSourceSchedulesActivity,
	recordUrlPageFetchFailureActivity,
	recordUrlPageRetryFailureActivity,
	type UpdateParentStatusActivityInput,
	type UpdateParentStatusActivityOutput,
	type UpsertUrlPageActivityInput,
	type UpsertUrlPageActivityOutput,
	updateParentStatusActivity,
	upsertUrlPageActivity,
} from "./url-source";
// Weave activities (database, sandbox, utilities — orchestration handled by Fabric Loom)
export * from "./weave";
// Wizard cleanup activities
export {
	type CleanupWizardTempContextsInput,
	type CleanupWizardTempContextsOutput,
	cleanupWizardTempContextsActivity,
} from "./wizard-cleanup";
// Wizard context embedding activities
export {
	type ChunkedWizardContext,
	chunkWizardContextContent,
	generateWizardContextEmbeddings,
	getWizardTempContextsForEmbedding,
	storeWizardContextsInQdrant,
	updateWizardContextEmbeddingStatus,
	type WizardContextForEmbedding,
} from "./wizard-context-embedding";
// Wizard context processing activities (unified pipeline)
export {
	processWizardTempContext,
	retryWizardTempContext,
	updateWizardContextStatus,
} from "./wizard-context-processing";
// Wizard to project binding activities
export {
	type BindWizardEmbeddingsInput,
	type BindWizardEmbeddingsOutput,
	bindWizardEmbeddingsToProjectActivity,
} from "./wizard-to-project-binding";
export * from "./workflow-builder-execution";
export * from "./workflow-builder-reconcile-schedules";
export * from "./workflow-schedule-kickoff";

// Workspace document activities

// Health-probe eligibility (shared between the monitor and the manual health-check procedure)
export { isProbeableAgent } from "../lib/agent-probeable";
// Agent URL resolution utility (shared between orchestrator delegation and health-check procedures)
export { resolveAgentUrl } from "../lib/agent-url-resolver";
// Web search and scraping for the internal web-research endpoint in apps/web
export {
	getWebResearchScraper,
	getWebResearchSearcher,
	type WebResearchProviderUnavailable,
	type WebResearchSearcher,
} from "./lib/web-research-providers";
export type { WebScraper, WebScrapeErrorCode } from "./lib/web-scraper";
// Security & Accessibility scanning activities
export * from "./ai-cost-reconciliation";
export * from "./security-scan";
export {
	deleteWorkspaceDocumentFromQdrant,
	processWorkspaceDocument,
	reprocessWorkspaceDocument,
	updateWorkspaceDocumentStatus,
} from "./workspace-document-activities";
export { purgeExpiredMeetingArchivesActivity } from "./meeting-archive-retention";

export { preloadFrameToolsActivity } from "./orchestrator/tools/preload-frame-tools";

export { deliverCodingRunFollowUp } from "./coding-run/follow-up";

export {
	createRemoteExecutionSession,
	sendRemoteExecutionPrompt,
	pollRemoteExecutionStatus,
	syncRemoteCodingRunArtifacts,
	cancelRemoteExecutionSession,
} from "./coding-run";
export { cleanupWeaveResourcesActivity as cleanupRemoteWeaveResourcesActivity } from "./weave/cleanup-resources";

export {
	updateCodingRunStatusGuardedActivity,
	recordCodingRunRecoveryActivity,
} from "./coding-run";

// Fabric Loop coding runs (loopCodingRunWorkflow).
export {
	answerLoopCheckpoint,
	cancelLoopItem,
	failLoopRun,
	markLoopRunStarting,
	readLoopItem,
	recordLoopCancellationUnknown,
	recordLoopPollError,
	settleLoopDecision,
	submitLoopItem,
} from "./coding-run/loop";

export { findStaleWeaveSessions as findStaleWeaveSessionsWithRuntime } from "./weave/watchdog-activities";
export * from "./project-chunking";
export * from "./chunking-analysis";

export {
	executeSavedContextQualityEvaluation,
	settleCancelledContextQualityEvaluation,
} from "./context-quality-evaluation";

export { recoverContextQualityEvaluations } from "./context-quality-recovery";
export { recoverAgentExecutionReceipts } from "./agent-execution-receipt-recovery";
export {
	registerNativeAgentExecutionReceipt,
	completeNativeAgentExecution,
} from "./agent-execution-native-receipt";
