import {
	globalSearchProcedure,
	resolveRecentSearchLocationsProcedure,
} from "./procedures/global-search";
import { searchProjectContentProcedure } from "./procedures/search-content";
import {
	checkSettingsDestinationProcedure,
	listSearchableSettingsProcedure,
	searchSettingsProcedure,
} from "./procedures/search-settings";
import { boardStoriesProcedure } from "./procedures/stories/board-stories";
import { searchDescriptionsProcedure } from "./procedures/stories/search-descriptions";
// Backlog analysis procedures

import { acknowledgeDecisionPrecheckProcedure } from "./procedures/acknowledge-decision-precheck";
import {
	cancelAgenticRunProcedure,
	createRunConfigurationProcedure,
	deleteRunConfigurationProcedure,
	dispatchAgenticRunProcedure,
	getAgenticRunProcedure,
	listAgenticRunsPageProcedure,
	listAgenticRunsProcedure,
	listRunConfigurationsProcedure,
	quoteAgenticRunProcedure,
	updateRunConfigurationProcedure,
} from "./procedures/agentic-runs";
// AI-recommended item lifecycle (Fizzy #2211)
import { listAiRecommendationBatchesProcedure } from "./procedures/ai-recommended/list-batches";
import { previewAiRecommendationBatchProcedure } from "./procedures/ai-recommended/preview-batch";
import { protectAiRecommendedItemProcedure } from "./procedures/ai-recommended/protect";
import { removeAiRecommendationBatchProcedure } from "./procedures/ai-recommended/remove-batch";
import {
	createArchitectureDecisionCommentProcedure,
	listArchitectureDecisionCommentsProcedure,
} from "./procedures/architecture-decisions/comments";
import {
	acknowledgeArchitectureDecisionProcedure,
	createArchitectureDecisionProcedure,
	deleteArchitectureDecisionProcedure,
	getArchitectureDecisionProcedure,
	listArchitectureDecisionsProcedure,
	pinArchitectureDecisionProcedure,
	revertArchitectureDecisionVersionProcedure,
	updateArchitectureDecisionProcedure,
	vouchArchitectureDecisionProcedure,
} from "./procedures/architecture-decisions/crud";
import {
	createDecisionFromLivingMemoryProcedure,
	dismissLivingMemoryDecisionProcedure,
	listLivingMemoryDecisionCandidatesProcedure,
	scanLivingMemoryFirstSyncFilesProcedure,
} from "./procedures/architecture-decisions/living-memory-decisions";
import {
	createDecisionFromMeetingProcedure,
	dismissMeetingDecisionProcedure,
	listMeetingDecisionCandidatesProcedure,
} from "./procedures/architecture-decisions/meeting-decisions";
import { listDecisionOverridesProcedure } from "./procedures/architecture-decisions/overrides";
import { suggestDecisionMetadataProcedure } from "./procedures/architecture-decisions/suggest-metadata";
import {
	archiveDecisionTypeProcedure,
	listDecisionTypesProcedure,
	restoreDecisionTypeProcedure,
} from "./procedures/architecture-decisions/types";
import { listArchitectureDecisionVersionsProcedure } from "./procedures/architecture-decisions/versions";
// Azure DevOps code-repo setup procedures
import {
	listAzureDevOpsReposProcedure,
	startAzureDevOpsCodeSetupProcedure,
} from "./procedures/azure-devops";
import { analysisProgressProcedure } from "./procedures/backlog/analysis-progress";
import { applyChangesProcedure } from "./procedures/backlog/apply-changes";
import { applyProgressProcedure } from "./procedures/backlog/apply-progress";
import { cancelPendingProposalProcedure } from "./procedures/backlog/cancel-pending-proposal";
import { cancelProposalDraftProcedure } from "./procedures/backlog/cancel-proposal-draft";
import { dismissFailedProposalProcedure } from "./procedures/backlog/dismiss-failed-proposal";
import { generateRecommendationsProcedure } from "./procedures/backlog/generate-recommendations";
import { getFailedProposalsCountProcedure } from "./procedures/backlog/get-failed-proposals-count";
import { getProposalDraftsProcedure } from "./procedures/backlog/get-proposal-drafts";
import { listBacklogAuditHistoryProcedure } from "./procedures/backlog/history-audit-list";
import { getBacklogSessionHistoryProcedure } from "./procedures/backlog/history-session-get";
import { listBacklogSessionHistoryProcedure } from "./procedures/backlog/history-sessions-list";
import { intakeProgressProcedure } from "./procedures/backlog/intake-progress";
import { listCalendarMeetingsProcedure } from "./procedures/backlog/list-calendar-meetings";
import { mergeIntoProposalItemProcedure } from "./procedures/backlog/merge-into-proposal-item";
import { proposalDuplicateFlagsProcedure } from "./procedures/backlog/proposal-duplicate-flags";
import {
	getPendingProposalInvestigationProcedure,
	investigatePendingProposalProcedure,
} from "./procedures/backlog/proposal-investigation";
import { recommendationStatusProcedure } from "./procedures/backlog/recommendation-status";
import { rejectProposalItemProcedure } from "./procedures/backlog/reject-proposal-item";
import { retryAllFailedProposalsProcedure } from "./procedures/backlog/retry-all-failed-proposals";
import { retryFailedProposalProcedure } from "./procedures/backlog/retry-failed-proposal";
import { startAnalysisProcedure } from "./procedures/backlog/start-analysis";
import { startProposalDraftProcedure } from "./procedures/backlog/start-proposal-draft";
import { startScopeIntakeProcedure } from "./procedures/backlog/start-scope-intake";
import { listBitbucketReposProcedure } from "./procedures/bitbucket";
import { bulkDeleteProjectsProcedure } from "./procedures/bulk-delete-projects";
import { bulkReviewPendingStateChangesProcedure } from "./procedures/bulk-review-pending-state-changes";
import { githubPushWebhookProcedure } from "./procedures/code-indexing/github-webhook";
import {
	checkProjectConnectionsProcedure,
	listProjectConnectionsProcedure,
	setProjectPmCredentialProcedure,
} from "./procedures/connections";
import { addGoogleDocsContextProcedure } from "./procedures/contexts/add-google-docs-context";
import { assembleContextProcedure } from "./procedures/contexts/assemble-context";
import { cancelDraftCrawlsProcedure } from "./procedures/contexts/cancel-draft-crawls";
import { cancelContextSummaryProcedure } from "./procedures/contexts/cancel-summary";
import { cancelUrlSourceCrawlProcedure } from "./procedures/contexts/cancel-url-source-crawl";
import { createContextProcedure } from "./procedures/contexts/create-context";
import { createContextDownloadUrlProcedure } from "./procedures/contexts/create-context-download-url";
import { createContextUploadUrlProcedure } from "./procedures/contexts/create-context-upload-url";
import { createContextsBatchDownloadUrlProcedure } from "./procedures/contexts/create-contexts-batch-download-url";
import {
	dashboardDraftProcedure,
	dashboardStatusProcedure,
} from "./procedures/contexts/dashboard-pilot";
import { deleteContextProcedure } from "./procedures/contexts/delete-context";
import { deleteSyncedFileProcedure } from "./procedures/contexts/delete-synced-file";
import { embedProjectContextsProcedure } from "./procedures/contexts/embed-contexts";
import { getContextManifestProcedure } from "./procedures/contexts/get-context-manifest";
import { getContextSummaryProcedure } from "./procedures/contexts/get-summary";
import { getContextSummaryVersionProcedure } from "./procedures/contexts/get-summary-version";
import { getUrlPageContentProcedure } from "./procedures/contexts/get-url-page-content";
import { googleDocsPickerSessionProcedure } from "./procedures/contexts/google-docs-picker-session";
import { listAvailableSlackChannelsProcedure } from "./procedures/contexts/list-available-slack-channels";
import { listAvailableTeamsChatsProcedure } from "./procedures/contexts/list-available-teams-chats";
import { listContextsProcedure } from "./procedures/contexts/list-contexts";
import { listContextSummaryHistoryProcedure } from "./procedures/contexts/list-summary-history";
import { listContextSummarySourcesProcedure } from "./procedures/contexts/list-summary-sources";
import { listUrlPagesProcedure } from "./procedures/contexts/list-url-pages";
import { createMemoryWriteUploadUrlsProcedure } from "./procedures/contexts/memory-writes/create-upload-urls";
import { getMemoryWriteProcedure } from "./procedures/contexts/memory-writes/get";
import { submitMemoryWriteProcedure } from "./procedures/contexts/memory-writes/submit";
import { validateMemoryWriteProcedure } from "./procedures/contexts/memory-writes/validate";
import { processContextFileProcedure } from "./procedures/contexts/process-context-file";
import { processContextLinkProcedure } from "./procedures/contexts/process-context-link";
import { configureContextRepositorySyncProcedure } from "./procedures/contexts/repository-sync/configure";
import { disableContextRepositorySyncProcedure } from "./procedures/contexts/repository-sync/disable";
import { getContextRepositorySyncProcedure } from "./procedures/contexts/repository-sync/get";
import { listContextRepositoryTreeProcedure } from "./procedures/contexts/repository-sync/list-tree";
import { readContextRepositoryIgnoreFilesProcedure } from "./procedures/contexts/repository-sync/read-ignore-files";
import { syncContextRepositoryNowProcedure } from "./procedures/contexts/repository-sync/sync-now";
import { createContextWriteTargetProcedure } from "./procedures/contexts/repository-sync/write-targets/create";
import { deleteContextWriteTargetProcedure } from "./procedures/contexts/repository-sync/write-targets/delete";
import { listContextWriteTargetsProcedure } from "./procedures/contexts/repository-sync/write-targets/list";
import { updateContextWriteTargetProcedure } from "./procedures/contexts/repository-sync/write-targets/update";
import { resetLivingMemoryProcedure } from "./procedures/contexts/reset-living-memory";
import { resolveContextSummaryReferenceProcedure } from "./procedures/contexts/resolve-summary-reference";
import { restoreContextSummaryVersionProcedure } from "./procedures/contexts/restore-summary-version";
import { resyncUrlPageProcedure } from "./procedures/contexts/resync-url-page";
import { resyncUrlSourceProcedure } from "./procedures/contexts/resync-url-source";
import { retryStalledContextProcedure } from "./procedures/contexts/retry-stalled-context";
import { summarizeContextProcedure } from "./procedures/contexts/summarize-context";
import { contextSummaryStatusProcedure } from "./procedures/contexts/summary-status";
import { updateContextMetadataProcedure } from "./procedures/contexts/update-context-metadata";
import { updateContextSummaryProcedure } from "./procedures/contexts/update-summary";
import { updateUrlSourceProcedure } from "./procedures/contexts/update-url-source";
import { upsertSyncedFileProcedure } from "./procedures/contexts/upsert-synced-file";
import {
	addWorkspaceDocumentLinkProcedure,
	listWorkspaceDocumentLinksProcedure,
	readWorkspaceDocumentLinkProcedure,
	removeWorkspaceDocumentLinkProcedure,
} from "./procedures/contexts/workspace-document-links";
// Conversation attachment procedures
import {
	attachProjectProcedure,
	detachProjectProcedure,
	getConversationProjectProcedure,
} from "./procedures/conversations";
import { countPendingStateChangesProcedure } from "./procedures/count-pending-state-changes";
import { createDocumentProcedure } from "./procedures/create-document";
import { createProjectProcedure } from "./procedures/create-project";
import { deleteProjectDatabricksKnowledgeProcedure } from "./procedures/databricks-knowledge/delete-databricks-knowledge";
import { getProjectDatabricksKnowledgeProcedure } from "./procedures/databricks-knowledge/get-databricks-knowledge";
import { saveProjectDatabricksKnowledgeProcedure } from "./procedures/databricks-knowledge/save-databricks-knowledge";
import {
	getSummaryProcedure as getDecisionReplaySummaryProcedure,
	getEmbedTokenProcedure,
	getProposalTimelineProcedure,
	listNeedsReviewProcedure,
} from "./procedures/decision-replay";
import {
	getDecisionsViewProcedure,
	updateDecisionsViewProcedure,
} from "./procedures/decisions-view";
import { deleteAllDocumentsProcedure } from "./procedures/delete-all-documents";
import { deleteDocumentProcedure } from "./procedures/delete-document";
import { deleteProjectProcedure } from "./procedures/delete-project";
import { createDiagramProcedure } from "./procedures/diagrams/create-diagram";
import { createFromChatProcedure } from "./procedures/diagrams/create-from-chat";
import { deleteDiagramProcedure } from "./procedures/diagrams/delete-diagram";
import { getDiagramProcedure } from "./procedures/diagrams/get-diagram";
import { listDiagramsProcedure } from "./procedures/diagrams/list-diagrams";
import { updateDiagramProcedure } from "./procedures/diagrams/update-diagram";
// Discovery runs (plan Slice 4)
import {
	cancelDiscoveryProcedure,
	getDiscoveryRunProcedure,
	listDiscoveryRunsProcedure,
	markContractCompleteProcedure,
	startDiscoveryProcedure,
} from "./procedures/discovery";
// OneDrive and SharePoint document folders (Fizzy #2808)
import {
	browseDocumentFoldersProcedure,
	confirmDocumentFolderRemovalsProcedure,
	connectDocumentFoldersProcedure,
	disconnectDocumentFolderProcedure,
	listDocumentFoldersProcedure,
	reconnectDocumentFolderProcedure,
	syncDocumentFoldersNowProcedure,
	updateDocumentFolderDescriptionProcedure,
} from "./procedures/document-folders";
import { applyDocumentAutoRefreshProposalProcedure } from "./procedures/documents/apply-auto-refresh-proposal";
import { batchGenerateDocumentsProcedure } from "./procedures/documents/batch-generate";
import { createMediaUploadUrlProcedure } from "./procedures/documents/create-media-upload-url";
import { deleteMediaProcedure } from "./procedures/documents/delete-media";
import { discardDocumentAutoRefreshProposalProcedure } from "./procedures/documents/discard-auto-refresh-proposal";
import { executeGitHubToolProcedure } from "./procedures/documents/execute-github-tool";
import { executeGitLabToolProcedure } from "./procedures/documents/execute-gitlab-tool";
import { fetchMeetingNotesProcedure } from "./procedures/documents/fetch-meeting-notes";
import { generateDocumentProcedure } from "./procedures/documents/generate-document";
import { getDocumentAutoRefreshProcedure } from "./procedures/documents/get-auto-refresh";
import { listDocumentAssetsProcedure } from "./procedures/documents/list-assets";
import {
	cancelPausedBatchProcedure,
	getPausedBatchProcedure,
	runPausedBatchOnApiProcedure,
} from "./procedures/documents/paused-batch";
import { rejectRegenerationProcedure } from "./procedures/documents/reject-regeneration";
import { resolveMediaUrlsProcedure } from "./procedures/documents/resolve-media-urls";
import { searchMentionablesProcedure } from "./procedures/documents/search-mentionables";
import { setActiveDocumentProcedure } from "./procedures/documents/set-active";
import { setDocumentAutoRefreshProcedure } from "./procedures/documents/set-auto-refresh";
import { updateDocumentWithContextProcedure } from "./procedures/documents/update-with-context";
import { getWebResearchAvailabilityProcedure } from "./procedures/documents/web-research-availability";
// Epic & Feature procedures
import { createEpicProcedure } from "./procedures/epics/create-epic";
import { createFeatureProcedure } from "./procedures/epics/create-feature";
import { deleteEpicProcedure } from "./procedures/epics/delete-epic";
import { deleteFeatureProcedure } from "./procedures/epics/delete-feature";
import { getHierarchyProcedure } from "./procedures/epics/get-hierarchy";
import { listEpicsProcedure } from "./procedures/epics/list-epics";
import { listFeaturesProcedure } from "./procedures/epics/list-features";
import { updateEpicProcedure } from "./procedures/epics/update-epic";
import { updateFeatureProcedure } from "./procedures/epics/update-feature";
import {
	cancelPausedSetupProcedure,
	getPausedSetupProcedure,
	runPausedSetupOnApiProcedure,
} from "./procedures/existing-setup-paused";
import { getDocumentProcedure } from "./procedures/get-document";
import { getDocumentContextProcedure } from "./procedures/get-document-context";
import { getDocumentRecommendationsProcedure } from "./procedures/get-document-recommendations";
import { getProjectProcedure } from "./procedures/get-project";
import { getProjectStatsProcedure } from "./procedures/get-project-stats";
import { getReviewCenterCountProcedure } from "./procedures/get-review-center-count";
import { getReviewCenterItemsProcedure } from "./procedures/get-review-center-items";
// GitHub code-based setup procedures
import {
	codeBasedSetupStatusProcedure,
	getGitHubProjectBoardProcedure,
	listGitHubProjectBoardsProcedure,
	listGitHubReposProcedure,
} from "./procedures/github";
// GitLab procedures
import { listGitLabProjectsProcedure } from "./procedures/gitlab/list-projects";
// Glossy Version Export editions (Fizzy #2589)
import { buildGlossyEditionProcedure } from "./procedures/glossy/build-edition";
import { detectGlossyOpportunitiesProcedure } from "./procedures/glossy/detect-opportunities";
import { getGlossyEditionProcedure } from "./procedures/glossy/get-edition";
import { regenerateGlossyVisualProcedure } from "./procedures/glossy/regenerate-visual";
import { reviewGlossyVisualProcedure } from "./procedures/glossy/review-visual";
// Governance (engagement profile, stage approvers)
import { listStageApproversProcedure } from "./procedures/governance/list-stage-approvers";
import { setStageApproversProcedure } from "./procedures/governance/set-stage-approvers";
// Coding Instructions (project instruction snapshots)
import { applyTemplateProcedure } from "./procedures/instructions/apply-template";
import { beginSnapshotProcedure } from "./procedures/instructions/begin-snapshot";
import { commitChangeProcedure } from "./procedures/instructions/commit-change";
import { compareSnapshotsProcedure } from "./procedures/instructions/compare-snapshots";
import { createDownloadUrlProcedure } from "./procedures/instructions/create-download-url";
import { createUploadUrlsProcedure } from "./procedures/instructions/create-upload-urls";
import { deleteSnapshotProcedure } from "./procedures/instructions/delete-snapshot";
import { deriveSnapshotProcedure } from "./procedures/instructions/derive-snapshot";
import {
	getInstructionsDigestProcedure,
	markInstructionsSeenProcedure,
} from "./procedures/instructions/digest";
import { finalizeSnapshotProcedure } from "./procedures/instructions/finalize-snapshot";
import { getFileProcedure } from "./procedures/instructions/get-file";
import { getGitInstructionOperationProcedure } from "./procedures/instructions/get-git-operation";
import { getPluginReportProcedure } from "./procedures/instructions/get-plugin-report";
import { getPublishedSnapshotProcedure } from "./procedures/instructions/get-published";
import { getSettingsProcedure as getInstructionSettingsProcedure } from "./procedures/instructions/get-settings";
import { getSnapshotProcedure } from "./procedures/instructions/get-snapshot";
import { listFilesProcedure } from "./procedures/instructions/list-files";
import { listSnapshotsProcedure } from "./procedures/instructions/list-snapshots";
import {
	grantInstructionsMemberAccessProcedure,
	listInstructionsMemberAccessProcedure,
	revokeInstructionsMemberAccessProcedure,
} from "./procedures/instructions/member-access/procedures";
import {
	getPluginNameProcedure as getInstructionPluginNameProcedure,
	setPluginNameProcedure as setInstructionPluginNameProcedure,
} from "./procedures/instructions/plugin-name";
import {
	closeProposalBranchProcedure,
	getMyProposalBranchFileProcedure,
	getMyProposalBranchProcedure,
	getProposalBranchesForReviewerProcedure,
	proposeAgainProcedure,
	refreshProposalBranchProcedure,
	restoreMyBranchFileProcedure,
	retryProposalBranchProcedure,
	retryProposalConflictProcedure,
	startOverProposalBranchProcedure,
	stopTrackingProposalBranchProcedure,
} from "./procedures/instructions/proposal-branch-procedures";
import {
	approveInstructionProposalProcedure,
	cancelInstructionProposalProcedure,
	getInstructionProposalFileProcedure,
	getInstructionProposalProcedure,
	getInstructionProposalPullRequestProcedure,
	listInstructionProposalsProcedure,
	refreshInstructionProposalPullRequestProcedure,
	rejectInstructionProposalProcedure,
} from "./procedures/instructions/proposals";
import { publishSnapshotProcedure } from "./procedures/instructions/publish-snapshot";
import { rebaseInstructionProposalProcedure } from "./procedures/instructions/rebase-proposal";
import { removeAllInstructionsProcedure } from "./procedures/instructions/remove-all";
import { removeAllInstructionsPreviewProcedure } from "./procedures/instructions/remove-all-preview";
import {
	previewInstructionFileRestoreProcedure,
	restoreInstructionFileProcedure,
} from "./procedures/instructions/repository/file-history-procedures";
import { getDirectInstructionRepositoryCommitParentProcedure } from "./procedures/instructions/repository/get-commit-parent";
import { getDirectInstructionRepositoryFileProcedure } from "./procedures/instructions/repository/get-file";
import { getDirectInstructionRepositoryStateProcedure } from "./procedures/instructions/repository/get-state";
import { listDirectInstructionRepositoryCommitsProcedure } from "./procedures/instructions/repository/list-commits";
import { listDirectInstructionRepositoryFilesProcedure } from "./procedures/instructions/repository/list-files";
import { listDirectInstructionRepositoryPullRequestsProcedure } from "./procedures/instructions/repository/list-pull-requests";
import { readDirectInstructionRepositoryFilesProcedure } from "./procedures/instructions/repository/read-files";
import { compareInstructionRepositoryCommitsProcedure } from "./procedures/instructions/repository-sync/compare-commits";
import { configureRepositorySyncProcedure } from "./procedures/instructions/repository-sync/configure";
import {
	getConsolidationProcedure,
	previewConsolidationProcedure,
	retryConsolidationProcedure,
	startConsolidationProcedure,
	syncConsolidationProcedure,
} from "./procedures/instructions/repository-sync/consolidate";
import {
	getConsolidationCleanupPullRequestProcedure,
	mergeConsolidationCleanupPullRequestProcedure,
} from "./procedures/instructions/repository-sync/consolidation-cleanup";
import { disableRepositorySyncProcedure } from "./procedures/instructions/repository-sync/disable";
import { getRepositorySyncProcedure } from "./procedures/instructions/repository-sync/get";
import { listInstructionRepositoryCommitsProcedure } from "./procedures/instructions/repository-sync/list-commits";
import { listRepositorySyncRunsProcedure } from "./procedures/instructions/repository-sync/list-runs";
import { listInstructionRepositoryTreeProcedure } from "./procedures/instructions/repository-sync/list-tree";
import { migrateRepositorySyncProcedure } from "./procedures/instructions/repository-sync/migrate";
import {
	cancelRepositoryMigrationProcedure,
	getRepositoryMigrationProcedure,
	retryRepositoryMigrationProcedure,
} from "./procedures/instructions/repository-sync/migration";
import { readInstructionRepositoryCommitFileProcedure } from "./procedures/instructions/repository-sync/read-commit-file";
import { readInstructionRepositoryIgnoreFileProcedure } from "./procedures/instructions/repository-sync/read-ignore-file";
import { syncRepositoryNowProcedure } from "./procedures/instructions/repository-sync/sync-now";
import { updateRepositorySyncProposalSettingsProcedure } from "./procedures/instructions/repository-sync/update-proposal-settings";
import { revertCommitProcedure } from "./procedures/instructions/revert-commit";
import {
	rulesHealthProcedure as instructionRulesHealthProcedure,
	reviewRulesProcedure as reviewInstructionRulesProcedure,
} from "./procedures/instructions/rules-health";
import {
	createInstructionSetProcedure,
	deleteInstructionSetProcedure,
	listInstructionSetsProcedure,
	updateInstructionSetProcedure,
} from "./procedures/instructions/sets";
import { submitGitInstructionChangeProcedure } from "./procedures/instructions/submit-git-change";
import { suggestRuleEditsProcedure as suggestInstructionRuleEditsProcedure } from "./procedures/instructions/suggest-rule-edits";
import { templateStatusProcedure } from "./procedures/instructions/template-status";
import { updateSettingsProcedure as updateInstructionSettingsProcedure } from "./procedures/instructions/update-settings";
import {
	getKanbanUserPreferenceProcedure,
	updateKanbanUserPreferenceProcedure,
} from "./procedures/kanban-user-preference";
import {
	addKnowledgeEntryProcedure,
	archiveKnowledgeTypeProcedure,
	getKnowledgeTopicProcedure,
	listKnowledgeTopicsProcedure,
	listKnowledgeTypesProcedure,
	refreshKnowledgeTopicSummaryProcedure,
	searchKnowledgeProcedure,
	upsertKnowledgeTypeProcedure,
} from "./procedures/knowledge";
import { listDocumentsProcedure } from "./procedures/list-documents";
import { listDraftProjectsProcedure } from "./procedures/list-draft-projects";
import { listGuestProjectsProcedure } from "./procedures/list-guest-projects";
import { listPendingStateChangesProcedure } from "./procedures/list-pending-state-changes";
import { listPmSyncLogProcedure } from "./procedures/list-pm-sync-log";
import { listProjectsProcedure } from "./procedures/list-projects";
// Meeting Digest procedures
import {
	addActionItemLinkProcedure,
	extractInsightsProcedure,
	generateAgendaProcedure,
	generateProposalsProcedure,
	getAgendaProcedure,
	getMeetingProcedure,
	getPersonalInsightsProcedure,
	getPersonalTranscriptProcedure,
	importPersonalMeetingProcedure,
	linkActionItemsProcedure,
	listConfigurableMeetingsProcedure,
	listDigestProcedure,
	listPersonalMeetingsProcedure,
	listUpcomingMeetingsProcedure,
	proposeActionItemProcedure,
	removeActionItemLinkProcedure,
	saveAgendaProcedure,
	setActionItemCompletedProcedure,
	setConfidentialProcedure,
	setIncludedProcedure,
	setParlumeAutoJoinProcedure,
	updateMeetingDetailsProcedure,
} from "./procedures/meeting-digest";
// Meeting transcript sync procedures
import {
	browseTranscriptFoldersProcedure,
	connectTranscriptFoldersProcedure,
	createTranscriptUploadUrlProcedure,
	disableMeetingTranscriptSyncProcedure,
	disconnectTranscriptFolderProcedure,
	enableMeetingTranscriptSyncProcedure,
	getTranscriptContentProcedure,
	getTranscriptContextProcedure,
	linkMeetingProcedure,
	listDeletedMeetingsProcedure,
	listLinkedMeetingsProcedure,
	listSyncedTranscriptsProcedure,
	listTranscriptFoldersProcedure,
	repairSyncProcedure,
	restoreMeetingProcedure,
	setAutoAnalyzeProcedure,
	setMeetingSyncActiveProcedure,
	setTranscriptFolderRecordingsProcedure,
	startTranscriptUploadIngestProcedure,
	syncNowStatusProcedure,
	triggerSyncNowProcedure,
	unlinkMeetingProcedure,
} from "./procedures/meeting-transcript-sync";
import { acceptInvitationProcedure } from "./procedures/members/accept-invitation";
import { declineInvitationProcedure } from "./procedures/members/decline-invitation";
import { dismissWelcomeWidgetProcedure } from "./procedures/members/dismiss-welcome-widget";
import { getEligibleUsersProcedure } from "./procedures/members/get-eligible-users";
import { getWelcomeWidgetProcedure } from "./procedures/members/get-welcome-widget";
import { inviteMemberProcedure } from "./procedures/members/invite-member";
import { listInvitationsProcedure } from "./procedures/members/list-invitations";
import { listMembersProcedure } from "./procedures/members/list-members";
import { listSentInvitationsProcedure } from "./procedures/members/list-sent-invitations";
import { lookupEmailStatusProcedure } from "./procedures/members/lookup-email-status";
import { removeMemberProcedure } from "./procedures/members/remove-member";
import { resendProjectInvitationProcedure } from "./procedures/members/resend-invitation";
import { revokeProjectInvitationProcedure } from "./procedures/members/revoke-invitation";
import { updateMemberRoleProcedure } from "./procedures/members/update-member-role";
import {
	createMetricProcedure,
	deleteMetricProcedure,
	listMetricsProcedure,
	recordMetricObservationProcedure,
	rotateMetricWebhookSecretProcedure,
	updateMetricProcedure,
} from "./procedures/metrics";
// Notion PRD procedures
import {
	bindNotionPageProcedure,
	clearPrdSourceProcedure,
	getPrdSourceContentProcedure,
	getPrdSourceStatusProcedure,
	syncPrdSourceProcedure,
} from "./procedures/notion-prd";
import {
	getOutcomesProcedure,
	publishOutcomesProcedure,
	revokeOutcomesProcedure,
} from "./procedures/outcomes";
import { decideOverviewRecommendationsProcedure } from "./procedures/overview/decide-recommendations";
import { getOverviewProcedure } from "./procedures/overview/get-overview";
import { getOverviewRefreshRunProcedure } from "./procedures/overview/get-refresh-run";
import {
	addOverviewItemProcedure,
	classifyOverviewItemProcedure,
	editOverviewItemTextProcedure,
	removeOverviewItemProcedure,
	setOverviewGoalHorizonProcedure,
} from "./procedures/overview/item-commands";
import { setOverviewRefreshModeProcedure } from "./procedures/overview/set-refresh-mode";
import { startOverviewRefreshProcedure } from "./procedures/overview/start-refresh";
import {
	confirmParlumeActionProcedure,
	dismissParlumeActionProcedure,
	getParlumeActionProcedure,
} from "./procedures/parlume/actions";
import {
	getParlumeAllowanceProcedure,
	grantParlumeAllowanceProcedure,
} from "./procedures/parlume/allowances";
import { askParlumeProcedure } from "./procedures/parlume/ask";
import { assessParlumeAudienceProcedure } from "./procedures/parlume/audience";
import { setParlumeConfidentialProcedure } from "./procedures/parlume/confidential";
import { deleteParlumeSessionProcedure } from "./procedures/parlume/delete-session";
import { listParlumeHistoryProcedure } from "./procedures/parlume/history";
import {
	continueParlumeReadingProcedure,
	pauseParlumeListeningProcedure,
	resumeParlumeListeningProcedure,
	stopParlumeSpeechProcedure,
} from "./procedures/parlume/live-controls";
import { proposeParlumeActionItemProcedure } from "./procedures/parlume/propose-action-item";
import { regenerateParlumeNotesProcedure } from "./procedures/parlume/regenerate-notes";
import {
	listParlumeAgentsProcedure,
	listParlumeSessionsProcedure,
	startParlumeSessionProcedure,
	stopParlumeSessionProcedure,
} from "./procedures/parlume/sessions";
import {
	dismissParlumeSuggestionProcedure,
	listParlumeSuggestionsProcedure,
	sayParlumeSuggestionProcedure,
} from "./procedures/parlume/suggestions";
import { listParlumeLiveTranscriptProcedure } from "./procedures/parlume/transcript";
import { getParlumeUsageProcedure } from "./procedures/parlume/usage";
import { permanentDeleteProjectProcedure } from "./procedures/permanent-delete-project";
import {
	analyseQaFindingProcedure,
	dismissQaFindingProcedure,
	getCiConfigTemplateProcedure,
	getProjectRepositoryPipelineSyncHealthProcedure,
	listPipelineRunsPageProcedure,
	listPipelineRunsProcedure,
	listPipelineSyncStatesProcedure,
	listQaFindingsProcedure,
	listQaPipelineSourcesProcedure,
	listTriggerablePipelinesProcedure,
	listUnmatchedAutomatedTestsProcedure,
	mergeQaFindingsProcedure,
	pipelineRunDetailProcedure,
	promoteQaFindingProcedure,
	setQaPipelineBranchProcedure,
	syncPipelineResultsProcedure,
	syncRunStateProcedure,
	triggerPipelineProcedure,
} from "./procedures/pipeline-results";
import {
	analysePullRequestArchitectureProcedure,
	analysePullRequestQaProcedure,
	getPrReviewLensStatsProcedure,
	getPullRequestReviewProcedure,
	listPullRequestReviewsProcedure,
	postPullRequestReviewCommentProcedure,
	readPullRequestProcedure,
	setPullRequestFindingStatusProcedure,
} from "./procedures/pr-review";
import { previewRepositoryImportProcedure } from "./procedures/preview-repository-import";
import { setProjectFavoriteProcedure } from "./procedures/project-favorite";
import {
	applyProjectImportProcedure,
	getProjectImportProcedure,
	startProjectImportProcedure,
} from "./procedures/project-import";
import { checkProjectNameProcedure } from "./procedures/project-name-availability";
import { listProjectShortcutsProcedure } from "./procedures/project-shortcuts";
import {
	getProjectTabPreferencesProcedure,
	getProjectTabVisibilityProcedure,
	setProjectTabPreferencesProcedure,
	setProjectTabVisibilityProcedure,
} from "./procedures/project-tabs";
// Proposal artifact: Internal Analysis and Style (Fizzy #2801)
import { clearFindingResponseProcedure } from "./procedures/proposal-artifact/clear-finding-response";
import { editProposalVisualProcedure } from "./procedures/proposal-artifact/edit-visual";
import { exportProposalProcedure } from "./procedures/proposal-artifact/export";
import { getProposalExportStatusProcedure } from "./procedures/proposal-artifact/export-status";
import { getProposalAnalysisProcedure } from "./procedures/proposal-artifact/get-analysis";
import { getProposalBrandSourcesProcedure } from "./procedures/proposal-artifact/get-brand-sources";
import { getProposalStyleProcedure } from "./procedures/proposal-artifact/get-style";
import { getProposalThemeFontProcedure } from "./procedures/proposal-artifact/get-theme-font";
import { getProposalThemeTokensProcedure } from "./procedures/proposal-artifact/get-theme-tokens";
import { listProposalVisualSpecsProcedure } from "./procedures/proposal-artifact/list-visual-specs";
import { rerunProposalAnalysisProcedure } from "./procedures/proposal-artifact/rerun-analysis";
import { respondToFindingProcedure } from "./procedures/proposal-artifact/respond-to-finding";
import { reviseProposalSectionProcedure } from "./procedures/proposal-artifact/revise-section";
import { updateProposalStyleProcedure } from "./procedures/proposal-artifact/update-style";
import {
	acceptRefinementProcedure,
	adoptBlogPostDraftProcedure,
	adoptCaseStudyDraftProcedure,
	adoptNewsletterBlurbDraftProcedure,
	adoptStakeholderEmailDraftProcedure,
	adoptWalkthroughScriptDraftProcedure,
	adoptWebinarScriptDraftProcedure,
	amendTopicQuestionProcedure,
	answerTopicQuestionProcedure,
	attachSupportingAssetProcedure,
	captureSupportingStillProcedure,
	claimDraftLockProcedure,
	createPublishingTopicProcedure,
	discoverSupportingAssetsProcedure,
	generateBlogPostProcedure,
	generateCaseStudyProcedure,
	generateLinkedInPostProcedure,
	generateNewsletterBlurbProcedure,
	generatePlanningAnalysisProcedure,
	generatePublishingTopicsNowProcedure,
	generateShortPostProcedure,
	generateStakeholderEmailProcedure,
	generateWalkthroughScriptProcedure,
	generateWebinarScriptProcedure,
	getPlanningAnalysisProcedure,
	getPublishingListPreferenceProcedure,
	getPublishingSuiteSettingsProcedure,
	getPublishingTopicProcedure,
	latestPublishingCycleProcedure,
	listAnalysisRevisionsProcedure,
	listAnalysisTimelineProcedure,
	listCycleChatDeliveriesProcedure,
	listDraftTimelineProcedure,
	listPublishingCyclesProcedure,
	listPublishingTopicsProcedure,
	listSupportingAssetsProcedure,
	listTopicDecisionsProcedure,
	listTopicDraftsProcedure,
	markTopicDraftReadProcedure,
	openSupportingAssetProcedure,
	referenceSupportingAssetProcedure,
	refineDraftProcedure,
	rejectRefinementProcedure,
	releaseDraftLockProcedure,
	restorePublishingQuestionProcedure,
	reviewSupportingAssetProcedure,
	saveAnalysisRevisionProcedure,
	saveBlogPostBodyProcedure,
	saveCaseStudyBodyProcedure,
	saveLinkedinPostBodyProcedure,
	saveNewsletterBlurbBodyProcedure,
	saveStakeholderEmailBodyProcedure,
	saveTweetBodyProcedure,
	saveWalkthroughScriptBodyProcedure,
	saveWebinarScriptBodyProcedure,
	selectLinkedInPostOptionProcedure,
	selectShortPostOptionProcedure,
	setPublishingListPreferenceProcedure,
	setPublishingQuestionAssigneesProcedure,
	setPublishingTopicNotesProcedure,
	setTopicReadStateProcedure,
	setTopicSnoozeProcedure,
	summarizeAnalysisChangesProcedure,
	updatePublishingSuiteSettingsProcedure,
	updatePublishingTopicAssigneesProcedure,
	updatePublishingTopicContributorsProcedure,
	updatePublishingTopicPostTypesProcedure,
	updatePublishingTopicStatusProcedure,
	updatePublishingTopicSummaryProcedure,
} from "./procedures/publishing-suite";
import {
	createQaOpenQuestionProcedure,
	deleteQaOpenQuestionProcedure,
	listQaOpenQuestionsProcedure,
	updateQaOpenQuestionProcedure,
} from "./procedures/qa-open-questions";
import {
	createProjectEnvironmentProcedure,
	createProjectQaWebhookProcedure,
	deleteProjectEnvironmentProcedure,
	getProjectQaSettingsProcedure,
	getProjectQaWebhookProcedure,
	listEnvironmentCredentialsProcedure,
	listProjectEnvironmentsProcedure,
	listPrReviewWebhookDeliveriesProcedure,
	revokeProjectQaWebhookProcedure,
	rotateProjectQaWebhookProcedure,
	setEnvironmentCredentialProcedure,
	updateProjectEnvironmentProcedure,
	updateProjectQaSettingsProcedure,
	updateProjectQaWebhookExpiryProcedure,
} from "./procedures/qa-settings";
import {
	applyChunkingProposalProcedure,
	confirmChunkingAnalysisProcedure,
	getChunkingCheckProcedure,
	getChunkingQualityProcedure,
	getChunkingRunsProcedure,
	getRechunkPreviewProcedure,
	listChunkingSourcesProcedure,
	startChunkingAnalysisProcedure,
} from "./procedures/rag-settings/chunking";
import { getRagSettingsProcedure } from "./procedures/rag-settings/get-rag-settings";
import { reprocessContextsProcedure } from "./procedures/rag-settings/reprocess-contexts";
import { updateRagSettingsProcedure } from "./procedures/rag-settings/update-rag-settings";
// Project readiness checklist (Fizzy #2165)
import {
	dismissCliNudgeProcedure,
	getReadinessProcedure,
	markReadinessSeenProcedure,
	requestCliConnectionProcedure,
	requestReadinessHelpProcedure,
	setReadinessItemNotApplicableProcedure,
	snoozeReadinessItemProcedure,
} from "./procedures/readiness";
// Glossy Version Export recipient brand (Fizzy #2589)
import {
	confirmRecipientSuggestionProcedure,
	createRecipientLogoUploadUrlProcedure,
	fetchRecipientBrandProcedure,
	getRecipientBrandProcedure,
	requestRecipientBrandFetchProcedure,
	updateRecipientBrandProcedure,
} from "./procedures/recipient-brand";
import { recordProjectVisitProcedure } from "./procedures/record-project-visit";
import { attachPatToRepoIntegrationProcedure } from "./procedures/repository-integrations/attach-pat";
import { listRepoIntegrationBranchesProcedure } from "./procedures/repository-integrations/branches";
// Repository Integration procedures
import { cancelReindexRepoIntegrationProcedure } from "./procedures/repository-integrations/cancel-reindex";
import { connectRepoIntegrationProcedure } from "./procedures/repository-integrations/connect";
import { disconnectRepoIntegrationProcedure } from "./procedures/repository-integrations/disconnect";
import { repoIntegrationHealthProcedure } from "./procedures/repository-integrations/health";
import { listRepoIntegrationsProcedure } from "./procedures/repository-integrations/list";
import { reconnectBitbucketProcedure } from "./procedures/repository-integrations/reconnect-bitbucket";
import { reindexRepoIntegrationProcedure } from "./procedures/repository-integrations/reindex";
import { setRepoIntegrationCredentialProcedure } from "./procedures/repository-integrations/set-credential";
import { setRepoIntegrationReviewPostingCredentialProcedure } from "./procedures/repository-integrations/set-review-posting-credential";
import { updateRepoIntegrationBranchProcedure } from "./procedures/repository-integrations/update-branch";
import { updateRepoCodeSearchInclusionProcedure } from "./procedures/repository-integrations/update-code-search-inclusion";
import { updateRepoIntegrationDescriptionProcedure } from "./procedures/repository-integrations/update-description";
import { updateRepoIntegrationTagProcedure } from "./procedures/repository-integrations/update-tag";
import { resolveActiveMentionsProcedure } from "./procedures/resolve-active-mentions";
import { resolveContentDriftProcedure } from "./procedures/resolve-content-drift";
import { restoreProjectProcedure } from "./procedures/restore-project";
import { retrieveSpecContextProcedure } from "./procedures/retrieve-spec-context";
// Existing project setup procedure
import { retryExistingSetupProcedure } from "./procedures/retry-existing-setup";
import { reviewPendingStateChangeProcedure } from "./procedures/review-pending-state-change";
import {
	getRoadmapViewProcedure,
	reorderRoadmapStoryOrderProcedure,
	updateRoadmapViewProcedure,
} from "./procedures/roadmap-view";
import { saveDraftProjectProcedure } from "./procedures/save-draft-project";
import { applyGroupingProcedure } from "./procedures/scan/apply-grouping";
import { applyReviewProcedure } from "./procedures/scan/apply-review";
import { listBranchScanStatusProcedure } from "./procedures/scan/branch-status";
import { bulkUpdateFindingsProcedure } from "./procedures/scan/bulk-update-findings";
import { cancelGroupingProcedure } from "./procedures/scan/cancel-grouping";
import { cancelReviewProcedure } from "./procedures/scan/cancel-review";
import { cancelScanProcedure } from "./procedures/scan/cancel-scan";
import { getGroupingProcedure } from "./procedures/scan/get-grouping";
import { getReviewProcedure } from "./procedures/scan/get-review";
import { getScanConfigProcedure } from "./procedures/scan/get-scan-config";
import { listActivityProcedure } from "./procedures/scan/list-activity";
import { listFindingsProcedure } from "./procedures/scan/list-findings";
import {
	getLatestScanProcedure,
	listScansProcedure,
} from "./procedures/scan/list-scans";
import {
	pausedRunOptionsProcedure,
	runPausedOnApiProcedure,
} from "./procedures/scan/paused-run";
import { readdGroupingThemeProcedure } from "./procedures/scan/readd-grouping-theme";
import { reattachGroupingProcedure } from "./procedures/scan/reattach-grouping";
import { startGroupingProcedure } from "./procedures/scan/start-grouping";
import { startReviewProcedure } from "./procedures/scan/start-review";
import { triggerScanProcedure } from "./procedures/scan/trigger-scan";
import { updateFindingProcedure } from "./procedures/scan/update-finding";
import { updateScanConfigProcedure } from "./procedures/scan/update-scan-config";
import { searchCodeFilesProcedure } from "./procedures/search-code-files";
import { listSearchDestinationsProcedure } from "./procedures/search-destinations";
import { searchStoriesProcedure } from "./procedures/search-stories";
import { setActionItemRoutingProcedure } from "./procedures/set-action-item-routing";
// Slack channel monitor procedures (parallel to Teams channel monitor —
// event-driven instead of polling, but the same pending-proposal pipeline).
import {
	approvePendingProposalProcedure as approveSlackPendingProposalProcedure,
	backlogPendingProposalProcedure as backlogSlackPendingProposalProcedure,
	countPendingProposalsProcedure as countSlackPendingProposalsProcedure,
	disableSlackChannelMonitorProcedure,
	enableSlackChannelMonitorProcedure,
	getPendingProposalProcedure as getSlackPendingProposalProcedure,
	linkChannelProcedure as linkSlackChannelProcedure,
	listLinkedChannelsProcedure as listLinkedSlackChannelsProcedure,
	listPendingProposalsProcedure as listSlackPendingProposalsProcedure,
	reconnectMonitorProcedure as reconnectSlackChannelMonitorProcedure,
	rejectPendingProposalProcedure as rejectSlackPendingProposalProcedure,
	setChannelActiveProcedure as setSlackChannelActiveProcedure,
	triggerMonitorNowProcedure as triggerSlackMonitorNowProcedure,
	unlinkChannelProcedure as unlinkSlackChannelProcedure,
} from "./procedures/slack-channel-monitor";
import {
	disableSlackHuddleIngestProcedure,
	enableSlackHuddleIngestProcedure,
	triggerNowProcedure as triggerSlackHuddleIngestNowProcedure,
} from "./procedures/slack-huddle-ingest";
import { startExistingSetupProcedure } from "./procedures/start-existing-setup";
import { createAttachmentProcedure } from "./procedures/stories/attachments/create-attachment";
import { createAttachmentUploadUrlProcedure } from "./procedures/stories/attachments/create-attachment-upload-url";
import { listAttachmentsProcedure } from "./procedures/stories/attachments/list-attachments";
import { promoteAttachmentProcedure } from "./procedures/stories/attachments/promote-attachment";
import { removeAttachmentProcedure } from "./procedures/stories/attachments/remove-attachment";
import { setAttachmentDesignationProcedure } from "./procedures/stories/attachments/set-attachment-designation";
import {
	addStoryCategoryValueAliasProcedure,
	addStoryCategoryValueProcedure,
	createStoryCategoryProcedure,
	deleteStoryCategoryProcedure,
	deleteStoryCategoryValueProcedure,
	fillStoryCategoriesProcedure,
	listStoryCategoriesProcedure,
	mergeStoryCategoryValuesProcedure,
	renameStoryCategoryProcedure,
	renameStoryCategoryValueProcedure,
	resolveStoryCategoryValueProcedure,
	setStoryCategoryValueDescriptionProcedure,
	setStoryCategoryValuesProcedure,
	suggestStoryCategoryInstructionProcedure,
	updateStoryCategorySettingsProcedure,
} from "./procedures/stories/categories";
import {
	getStoryCategoryRefillProcedure,
	refillStoryCategoriesProcedure,
} from "./procedures/stories/categories-refill";
import { checkDuplicateProcedure } from "./procedures/stories/check-duplicate";
import { classificationProgressProcedure } from "./procedures/stories/classification-progress";
import { classifyTracksProcedure } from "./procedures/stories/classify-tracks";
import {
	createStoryCommentProcedure,
	listStoryCommentsProcedure,
} from "./procedures/stories/comments";
import { convertStoryKindProcedure } from "./procedures/stories/convert-kind";
import { createMediaUploadUrlProcedure as createStoryMediaUploadUrlProcedure } from "./procedures/stories/create-media-upload-url";
import { createStoriesBatchDownloadUrlProcedure } from "./procedures/stories/create-stories-batch-download-url";
import { createStoryProcedure } from "./procedures/stories/create-story";
import { deleteStoryProcedure } from "./procedures/stories/delete-story";
import { dismissDuplicateProcedure } from "./procedures/stories/dismiss-duplicate";
import { dismissPmSyncConflictProcedure } from "./procedures/stories/dismiss-pm-sync-conflict";
import { dismissPmSyncFailureProcedure } from "./procedures/stories/dismiss-pm-sync-failure";
import { dismissPmSyncFailureBatchProcedure } from "./procedures/stories/dismiss-pm-sync-failure-batch";
import { enhanceFeatureProcedure } from "./procedures/stories/enhance-feature";
import { exportScopeEstimateProcedure } from "./procedures/stories/export-scope-estimate";
import { generateTasksProcedure } from "./procedures/stories/generate-tasks";
import { getStoryRegenerationStatusProcedure } from "./procedures/stories/get-regeneration-status";
import { getStoryProcedure } from "./procedures/stories/get-story";
import {
	dismissImplementationCandidateProcedure,
	listImplementationCandidatesProcedure,
} from "./procedures/stories/implementation-candidates";
import { linkStoryPmItemProcedure } from "./procedures/stories/link-pm-item";
import { listDuplicatesProcedure } from "./procedures/stories/list-duplicates";
import { listMeetingReferencesProcedure } from "./procedures/stories/list-meeting-references";
import { listStoriesProcedure } from "./procedures/stories/list-stories";
// Feature Maturation V2 — three-tab editor backend (spec 2026-06-09 §12)
import { amendAnswerProcedure } from "./procedures/stories/maturation/amend-answer";
import { answerQuestionProcedure } from "./procedures/stories/maturation/answer-question";
import { appendDecisionEntryProcedure } from "./procedures/stories/maturation/append-decision-entry";
import { ensureSeededProcedure } from "./procedures/stories/maturation/ensure-seeded";
import { evaluateAiReadinessProcedure } from "./procedures/stories/maturation/evaluate-ai-readiness";
import { generateQaAnalysisProcedure } from "./procedures/stories/maturation/generate-qa-analysis";
import { getEditorStateProcedure } from "./procedures/stories/maturation/get-editor-state";
import { listDecisionLogProcedure } from "./procedures/stories/maturation/list-decision-log";
import { listQaAnalysisVersionsProcedure } from "./procedures/stories/maturation/list-qa-analysis-versions";
import { recordChangeNoteProcedure } from "./procedures/stories/maturation/record-change-note";
import { restoreQuestionProcedure } from "./procedures/stories/maturation/restore-question";
import { searchAssignableMembersProcedure } from "./procedures/stories/maturation/search-assignable-members";
import { setAutoProposeAnswersProcedure } from "./procedures/stories/maturation/set-auto-propose-answers";
import { setQuestionAssigneesProcedure } from "./procedures/stories/maturation/set-question-assignees";
import { setWorkingNotesProcedure } from "./procedures/stories/maturation/set-working-notes";
import { summarizeChangesProcedure } from "./procedures/stories/maturation/summarize-changes";
import { mergeDuplicateProcedure } from "./procedures/stories/merge-duplicate";
import { moveStoryProcedure } from "./procedures/stories/move-story";
import { moveStoryRoadmapProcedure } from "./procedures/stories/move-story-roadmap";
import { openDecisionsProcedure } from "./procedures/stories/open-decisions";
import {
	getStoryPreInvestigationProcedure,
	preInvestigateStoryProcedure,
} from "./procedures/stories/pre-investigation";
// Stories procedures
import { previewEnrichmentProcedure } from "./procedures/stories/preview-enrichment";
import { checkPmSyncConflictsProcedure } from "./procedures/stories/preview-pm-sync-conflicts";
import { priorityHistoryProcedure } from "./procedures/stories/priority-history";
import { proposeDuplicateMergeProcedure } from "./procedures/stories/propose-duplicate-merge";
import { queueForKanbanProcedure } from "./procedures/stories/queue-for-kanban";
import { storyReadinessProcedure } from "./procedures/stories/readiness";
import { reevaluateBugProcedure } from "./procedures/stories/reevaluate-bug";
import { reformatProposalBodyProcedure } from "./procedures/stories/reformat-proposal-body";
import { regenerateStoryTitleProcedure } from "./procedures/stories/regenerate-story-title";
import { reorderStoriesProcedure } from "./procedures/stories/reorder-stories";
import { reorderStoriesPriorityProcedure } from "./procedures/stories/reorder-stories-priority";
import { reorderStoriesRoadmapProcedure } from "./procedures/stories/reorder-stories-roadmap";
import {
	reprioritizeStoriesProcedure,
	reprioritizeStoryProcedure,
} from "./procedures/stories/reprioritize-stories";
import { resetStoriesPriorityOrderProcedure } from "./procedures/stories/reset-stories-priority-order";
import { resolveMediaUrlsProcedure as resolveStoryMediaUrlsProcedure } from "./procedures/stories/resolve-media-urls";
import { resolveStoryAttachmentContextForAgentProcedure } from "./procedures/stories/resolve-story-attachment-context-for-agent";
import { resolveStoryMediaForAgentProcedure } from "./procedures/stories/resolve-story-media-for-agent";
import { resolveStoryPromptProcedure } from "./procedures/stories/resolve-story-prompt";
import { retryPmSyncProcedure } from "./procedures/stories/retry-pm-sync";
import { retryPmSyncBatchProcedure } from "./procedures/stories/retry-pm-sync-batch";
import { scanDuplicatesProcedure } from "./procedures/stories/scan-duplicates";
import { searchChatProcedure } from "./procedures/stories/search-chat";
import { semanticSearchProcedure } from "./procedures/stories/semantic-search";
import { setBlockedProcedure } from "./procedures/stories/set-blocked";
import { setDeliveryTrackProcedure } from "./procedures/stories/set-delivery-track";
import { setEstimateProcedure } from "./procedures/stories/set-estimate";
import { setStoryPriorityProcedure } from "./procedures/stories/set-story-priority";
import { shareStoryProcedure } from "./procedures/stories/share-story";
// Governed stage-transition requests (plan Slice 5)
import { approveStageRequestProcedure } from "./procedures/stories/stage-requests/approve";
import { listStageRequestsProcedure } from "./procedures/stories/stage-requests/list";
import { rejectStageRequestProcedure } from "./procedures/stories/stage-requests/reject";
import { createStoryStatusProcedure } from "./procedures/stories/statuses/create-status";
import { deleteStoryStatusProcedure } from "./procedures/stories/statuses/delete-status";
import { listStoryStatusesProcedure } from "./procedures/stories/statuses/list-statuses";
import { reorderStoryStatusesProcedure } from "./procedures/stories/statuses/reorder-statuses";
import { updateStoryStatusProcedure } from "./procedures/stories/statuses/update-status";
import {
	cancelSyncProcedure,
	composeFieldPreviewProcedure,
	enumerateFieldsProcedure,
	getPMCapabilitiesProcedure,
	getTeamFieldValuesProcedure,
	importFromPMProcedure,
	listPMTicketsProcedure,
	listProjectTeamsProcedure,
	listProjectWorkItemTypesProcedure,
	previewTicketFieldsProcedure,
	proposeAiMergeProcedure,
	resolveConflictProcedure,
	suggestFieldMappingProcedure,
	syncProgressProcedure,
	syncStoriesBulkProcedure,
	syncStoryProcedure,
	testPMSyncProcedure,
} from "./procedures/stories/sync";
import {
	addStoryTagProcedure,
	listStoryTagsProcedure,
	removeStoryTagProcedure,
} from "./procedures/stories/tags";
import {
	createTaskCommentProcedure,
	listTaskCommentsProcedure,
} from "./procedures/stories/tasks/comments";
import { createTaskProcedure } from "./procedures/stories/tasks/create-task";
import { deleteTaskProcedure } from "./procedures/stories/tasks/delete-task";
import { toggleTaskProcedure } from "./procedures/stories/tasks/toggle-task";
import { updateTaskProcedure } from "./procedures/stories/tasks/update-task";
import { updateDraftingStageProcedure } from "./procedures/stories/update-drafting-stage";
import { updateDraftingStageWithVersionProcedure } from "./procedures/stories/update-drafting-stage-with-version";
import { updateStoryProcedure } from "./procedures/stories/update-story";
import { updateWithContextProcedure } from "./procedures/stories/update-with-context";
import { listFeatureVersionsProcedure } from "./procedures/stories/versions/list-feature-versions";
import { restoreFeatureVersionProcedure } from "./procedures/stories/versions/restore-feature-version";
import { suggestTerminalStatusesProcedure } from "./procedures/suggest-terminal-statuses";
// Teams channel monitor procedures
import {
	approvePendingProposalProcedure,
	backlogPendingProposalProcedure,
	countPendingProposalsProcedure,
	disableTeamsChannelMonitorProcedure,
	enableTeamsChannelMonitorProcedure,
	getPendingProposalProcedure,
	linkChannelProcedure,
	listLinkedChannelsProcedure,
	listPendingProposalsProcedure,
	reconnectMonitorProcedure as reconnectTeamsChannelMonitorProcedure,
	rejectPendingProposalProcedure,
	setChannelActiveProcedure as setTeamsChannelActiveProcedure,
	triggerMonitorNowProcedure,
	unlinkChannelProcedure,
} from "./procedures/teams-channel-monitor";
// Teams chat monitor procedures (parallel to channel monitor for group chats)
import {
	// Approve/reject re-exported from teams-channel-monitor (source-agnostic).
	approvePendingProposalProcedure as approveChatPendingProposalProcedure,
	backlogPendingProposalProcedure as backlogChatPendingProposalProcedure,
	countPendingProposalsProcedure as countChatPendingProposalsProcedure,
	disableTeamsChatMonitorProcedure,
	enableTeamsChatMonitorProcedure,
	getPendingProposalProcedure as getChatPendingProposalProcedure,
	linkChatProcedure,
	listPendingProposalsProcedure as listChatPendingProposalsProcedure,
	listLinkedChatsProcedure,
	reconnectMonitorProcedure as reconnectTeamsChatMonitorProcedure,
	rejectPendingProposalProcedure as rejectChatPendingProposalProcedure,
	setChatActiveProcedure,
	triggerMonitorNowProcedure as triggerChatMonitorNowProcedure,
	unlinkChatProcedure,
} from "./procedures/teams-chat-monitor";
import {
	acceptTestCaseStepsProcedure,
	addCaseToPlanProcedure,
	aiDraftTestCasesProcedure,
	bulkDeleteTestCasesProcedure,
	bulkMutateTestCasesProcedure,
	cancelTestCaseDraftJobProcedure,
	cloneTestCaseProcedure,
	coverageForStoryProcedure,
	createTestCaseProcedure,
	createTestPlanProcedure,
	deleteTestCaseProcedure,
	deleteTestPlanProcedure,
	generatePlaywrightScriptProcedure,
	getActivityHistoryProcedure,
	getCoverageIndexProcedure,
	getPlaywrightScriptRevisionProcedure,
	getQaSignOffsProcedure,
	getResultHistoryProcedure,
	getTestCaseDraftJobProcedure,
	getTestCaseProcedure,
	getTestPlanProcedure,
	linkWorkItemProcedure,
	listDriftedTestCasesProcedure,
	listFeatureCoverageProcedure,
	listFeatureDraftRunsProcedure,
	listPlaywrightScriptRevisionsProcedure,
	listPlaywrightScriptSourcesProcedure,
	listTestCaseDraftJobsProcedure,
	listTestCasesProcedure,
	listTestPlansProcedure,
	proposeTestCaseStepsFromImplementationProcedure,
	proposeTestCaseStepsProcedure,
	recordQaSignOffProcedure,
	recordResultProcedure,
	rejectTestCaseStepsProcedure,
	removeCaseFromPlanProcedure,
	reorderPlanCasesProcedure,
	reorderTestCasesProcedure,
	resetResultsProcedure,
	restorePlaywrightScriptRevisionProcedure,
	revokeQaSignOffProcedure,
	setTestCaseCoverageTypeProcedure,
	testingSectionCountsProcedure,
	unlinkWorkItemProcedure,
	updateTestCaseProcedure,
	updateTestPlanProcedure,
} from "./procedures/test-cases";
import {
	dismissTestCasePmSyncFailureBatchProcedure,
	dismissTestCasePmSyncFailureProcedure,
	getTestCasePmCapabilitiesProcedure,
	importTestCaseFromPmProcedure,
	linkTestCasePmItemProcedure,
	listPmTestCasesProcedure,
	retryTestCasePmSyncBatchProcedure,
	retryTestCasePmSyncProcedure,
	syncTestCasesBulkProcedure,
} from "./procedures/test-cases/sync";
import { updateDocumentProcedure } from "./procedures/update-document";
import { updateProjectProcedure } from "./procedures/update-project";
import { getUsageBreakdownProcedure } from "./procedures/usage/get-breakdown";
// AI usage reporting procedures
import { getConfiguredModelsProcedure } from "./procedures/usage/get-configured-models";
import { getUsageSummaryProcedure } from "./procedures/usage/get-summary";
import { getUsageTimeSeriesProcedure } from "./procedures/usage/get-time-series";
import { listRecentUsageProcedure } from "./procedures/usage/list-recent";
import { getVersionProcedure } from "./procedures/versions/get-version";
import { listVersionsProcedure } from "./procedures/versions/list-versions";
import { restoreVersionProcedure } from "./procedures/versions/restore-version";

export const projectsRouter = {
	globalSearch: globalSearchProcedure,
	resolveRecentSearchLocations: resolveRecentSearchLocationsProcedure,
	searchContent: searchProjectContentProcedure,
	listSearchableSettings: listSearchableSettingsProcedure,
	listSearchDestinations: listSearchDestinationsProcedure,
	searchSettings: searchSettingsProcedure,
	checkSettingsDestination: checkSettingsDestinationProcedure,
	// Project operations
	list: listProjectsProcedure,
	get: getProjectProcedure,
	create: createProjectProcedure,
	// "Import project from repository": propose name, brief and stack.
	previewRepositoryImport: previewRepositoryImportProcedure,
	repositoryImport: {
		start: startProjectImportProcedure,
		get: getProjectImportProcedure,
		apply: applyProjectImportProcedure,
	},
	update: updateProjectProcedure,
	delete: deleteProjectProcedure,
	bulkDelete: bulkDeleteProjectsProcedure,
	restore: restoreProjectProcedure,
	permanentDelete: permanentDeleteProjectProcedure,
	stats: getProjectStatsProcedure,
	documentRecommendations: getDocumentRecommendationsProcedure,
	documentContext: getDocumentContextProcedure,
	specContext: retrieveSpecContextProcedure,
	saveDraft: saveDraftProjectProcedure,
	listDrafts: listDraftProjectsProcedure,
	// "Shared with me" — cross-org guest projects for the Personal workspace
	listGuest: listGuestProjectsProcedure,
	// Quick-access shortcuts (#1694). Flat keys — a fourth nesting level makes
	// the oRPC RPC link fall back to dot-separated paths and 404.
	shortcuts: listProjectShortcutsProcedure,
	setFavorite: setProjectFavoriteProcedure,
	recordVisit: recordProjectVisitProcedure,
	checkName: checkProjectNameProcedure,
	// Create-vs-Enrich routing for extracted action items — a project-level
	// opt-in read at ingestion time by all four capture-as-is analyzers.
	setActionItemRouting: setActionItemRoutingProcedure,
	kanbanPreference: {
		get: getKanbanUserPreferenceProcedure,
		update: updateKanbanUserPreferenceProcedure,
	},
	roadmapView: {
		get: getRoadmapViewProcedure,
		update: updateRoadmapViewProcedure,
		reorderStoryOrder: reorderRoadmapStoryOrderProcedure,
	},
	// Project-tab customization (Fizzy #1837): admin-level visibility overrides
	// + per-user personal prefs, both read by the web tab-bar resolver.
	tabVisibility: {
		get: getProjectTabVisibilityProcedure,
		set: setProjectTabVisibilityProcedure,
	},
	tabPreferences: {
		get: getProjectTabPreferencesProcedure,
		set: setProjectTabPreferencesProcedure,
	},

	// Project Overview refresh (Fizzy #2188): the stateful Overview, hand
	// edits of its items, the refresh mode, starting and polling a refresh,
	// and deciding its recommendations. Behind PROJECT_OVERVIEW_REFRESH;
	// mounted flat to respect the oRPC depth <= 3 rule.
	overview: {
		get: getOverviewProcedure,
		addItem: addOverviewItemProcedure,
		editItemText: editOverviewItemTextProcedure,
		classifyItem: classifyOverviewItemProcedure,
		setGoalHorizon: setOverviewGoalHorizonProcedure,
		removeItem: removeOverviewItemProcedure,
		setRefreshMode: setOverviewRefreshModeProcedure,
		startRefresh: startOverviewRefreshProcedure,
		getRefreshRun: getOverviewRefreshRunProcedure,
		decideRecommendations: decideOverviewRecommendationsProcedure,
	},

	// Governance: stage approvers (profile + flags live on projects.update)
	governance: {
		listStageApprovers: listStageApproversProcedure,
		setStageApprovers: setStageApproversProcedure,
	},

	// Discovery runs (DISCOVERY-track features → integration contract)
	discovery: {
		start: startDiscoveryProcedure,
		list: listDiscoveryRunsProcedure,
		get: getDiscoveryRunProcedure,
		cancel: cancelDiscoveryProcedure,
		markContractComplete: markContractCompleteProcedure,
	},

	// Slice 8: customer success metrics and the token-scoped outcomes page
	metrics: {
		list: listMetricsProcedure,
		create: createMetricProcedure,
		update: updateMetricProcedure,
		delete: deleteMetricProcedure,
		recordObservation: recordMetricObservationProcedure,
		rotateWebhookSecret: rotateMetricWebhookSecretProcedure,
	},
	outcomes: {
		get: getOutcomesProcedure,
		publish: publishOutcomesProcedure,
		revoke: revokeOutcomesProcedure,
	},

	// Document operations
	documents: {
		list: listDocumentsProcedure,
		get: getDocumentProcedure,
		create: createDocumentProcedure,
		update: updateDocumentProcedure,
		updateWithContext: updateDocumentWithContextProcedure,
		// Living Documents scheduled auto-refresh enrollment (feature-flagged)
		getAutoRefresh: getDocumentAutoRefreshProcedure,
		setAutoRefresh: setDocumentAutoRefreshProcedure,
		// A refresh PROPOSES by default; these are the human accept/reject half.
		applyAutoRefreshProposal: applyDocumentAutoRefreshProposalProcedure,
		discardAutoRefreshProposal: discardDocumentAutoRefreshProposalProcedure,
		acknowledgeDecisionPrecheck: acknowledgeDecisionPrecheckProcedure,
		delete: deleteDocumentProcedure,
		deleteAll: deleteAllDocumentsProcedure,
		generate: generateDocumentProcedure,
		webResearchAvailability: getWebResearchAvailabilityProcedure,
		rejectRegeneration: rejectRegenerationProcedure,
		batchGenerate: batchGenerateDocumentsProcedure,
		// A batch paused for a ChatGPT plan reset (Fizzy #2770).
		pausedBatch: {
			get: getPausedBatchProcedure,
			cancel: cancelPausedBatchProcedure,
			runOnApi: runPausedBatchOnApiProcedure,
		},
		setActive: setActiveDocumentProcedure,
		fetchMeetingNotes: fetchMeetingNotesProcedure,
		executeGitHubTool: executeGitHubToolProcedure,
		executeGitLabTool: executeGitLabToolProcedure,

		// Version operations
		versions: {
			list: listVersionsProcedure,
			get: getVersionProcedure,
			restore: restoreVersionProcedure,
		},

		// Media operations (images, diagrams) — flattened to avoid 4-level nesting
		// which causes oRPC RPCLink to use dot-separated paths (404)
		createMediaUploadUrl: createMediaUploadUrlProcedure,
		resolveMediaUrls: resolveMediaUrlsProcedure,
		deleteMedia: deleteMediaProcedure,

		// Skill-generated artifacts (architecture diagrams, etc.)
		listAssets: listDocumentAssetsProcedure,

		// Resolve which @mention user IDs are still active project/org members
		resolveActiveMentions: resolveActiveMentionsProcedure,

		// Mention popover candidate search (project owner + accepted ProjectMembers)
		searchMentionables: searchMentionablesProcedure,
	},

	// Context operations
	// Project knowledge hub (specs/2026-10-21-ai-artifacts-hub): append-only
	// entries by topic, an artifact type catalog and per-topic summaries
	knowledge: {
		listTypes: listKnowledgeTypesProcedure,
		upsertType: upsertKnowledgeTypeProcedure,
		archiveType: archiveKnowledgeTypeProcedure,
		listTopics: listKnowledgeTopicsProcedure,
		getTopic: getKnowledgeTopicProcedure,
		addEntry: addKnowledgeEntryProcedure,
		search: searchKnowledgeProcedure,
		refreshSummary: refreshKnowledgeTopicSummaryProcedure,
	},
	contexts: {
		assemble: assembleContextProcedure,
		dashboardStatus: dashboardStatusProcedure,
		dashboardDraft: dashboardDraftProcedure,
		workspaceDocuments: {
			list: listWorkspaceDocumentLinksProcedure,
			add: addWorkspaceDocumentLinkProcedure,
			remove: removeWorkspaceDocumentLinkProcedure,
			read: readWorkspaceDocumentLinkProcedure,
		},
		manifest: getContextManifestProcedure,
		list: listContextsProcedure,
		create: createContextProcedure,
		delete: deleteContextProcedure,
		embed: embedProjectContextsProcedure,
		createUploadUrl: createContextUploadUrlProcedure,
		createDownloadUrl: createContextDownloadUrlProcedure,
		createBatchDownloadUrl: createContextsBatchDownloadUrlProcedure,
		processFile: processContextFileProcedure,
		processLink: processContextLinkProcedure,
		// A source whose processing stopped partway through (Fizzy #2886) —
		// the per-row Retry the Context tab's stall banner points at
		retryStalled: retryStalledContextProcedure,
		// Context Source Type Labeling (Fizzy #1888) — type label + AI
		// instructions on any source, independent of the LINK crawl settings
		updateMetadata: updateContextMetadataProcedure,
		// Synced knowledge files (Fizzy #2616) — a text file pushed by its
		// relative path, idempotent, with an explicit-overwrite hash check
		upsertSyncedFile: upsertSyncedFileProcedure,
		deleteSyncedFile: deleteSyncedFileProcedure,
		// Every synced file of the project deleted at once, the escape hatch
		// for a Living Memory in a bad state
		resetLivingMemory: resetLivingMemoryProcedure,
		// Living Memory repository sync (Fizzy #2657) — selected paths of a
		// connected repository's branch, applied by "Sync now"
		repositorySync: {
			get: getContextRepositorySyncProcedure,
			listTree: listContextRepositoryTreeProcedure,
			// Each ticked folder's .contextignore, for the configure
			// dialog's preview of what the sync skips
			readIgnoreFiles: readContextRepositoryIgnoreFilesProcedure,
			configure: configureContextRepositorySyncProcedure,
			syncNow: syncContextRepositoryNowProcedure,
			disable: disableContextRepositorySyncProcedure,
			// Folders of the sync that agents' files are written into
			// (ADR-022)
			writeTargets: {
				list: listContextWriteTargetsProcedure,
				create: createContextWriteTargetProcedure,
				update: updateContextWriteTargetProcedure,
				delete: deleteContextWriteTargetProcedure,
			},
		},
		// Writes into one of those folders (ADR-022): `validate` checks one and
		// persists nothing; `createUploadUrls` stages its files; `submit` admits
		// it and starts its workflow; `get` reads the receipt
		memoryWrites: {
			validate: validateMemoryWriteProcedure,
			createUploadUrls: createMemoryWriteUploadUrlsProcedure,
			submit: submitMemoryWriteProcedure,
			get: getMemoryWriteProcedure,
		},
		// URL Context Sources (spec 2026-05-13-url-context-sources)
		updateUrlSource: updateUrlSourceProcedure,
		resyncUrlSource: resyncUrlSourceProcedure,
		cancelUrlSourceCrawl: cancelUrlSourceCrawlProcedure,
		// Unified Context Uploader Wizard (spec 2026-05-23) — batch helper
		// for the Discard Draft path; per-row cancel still uses
		// `cancelUrlSourceCrawl` above.
		cancelDraftCrawls: cancelDraftCrawlsProcedure,
		resyncUrlPage: resyncUrlPageProcedure,
		listUrlPages: listUrlPagesProcedure,
		getUrlPageContent: getUrlPageContentProcedure,
		// Integration context helpers
		listAvailableTeamsChats: listAvailableTeamsChatsProcedure,
		listAvailableSlackChannels: listAvailableSlackChannelsProcedure,
		googleDocsPickerSession: googleDocsPickerSessionProcedure,
		addGoogleDocs: addGoogleDocsContextProcedure,
		// Context Summarization — admin-triggered + poll + read
		summarize: summarizeContextProcedure,
		summaryStatus: contextSummaryStatusProcedure,
		getSummary: getContextSummaryProcedure,
		resolveSummaryReference: resolveContextSummaryReferenceProcedure,
		// Context Summary controls — cancel, history, view/restore, manual edit, sources
		cancelSummary: cancelContextSummaryProcedure,
		summaryHistory: listContextSummaryHistoryProcedure,
		getSummaryVersion: getContextSummaryVersionProcedure,
		restoreSummaryVersion: restoreContextSummaryVersionProcedure,
		updateSummary: updateContextSummaryProcedure,
		summarySources: listContextSummarySourcesProcedure,
	},

	// RAG settings operations
	ragSettings: {
		get: getRagSettingsProcedure,
		update: updateRagSettingsProcedure,
		rechunkPreview: getRechunkPreviewProcedure,
		chunkingRuns: getChunkingRunsProcedure,
		chunkingCheck: getChunkingCheckProcedure,
		chunkingQuality: getChunkingQualityProcedure,
		chunkingSources: listChunkingSourcesProcedure,
		startChunkingAnalysis: startChunkingAnalysisProcedure,
		confirmChunkingAnalysis: confirmChunkingAnalysisProcedure,
		applyChunkingProposal: applyChunkingProposalProcedure,
		reprocess: reprocessContextsProcedure,
	},

	// Project-level Databricks Vector Search knowledge binding (read-only)
	// Project Settings → Connections: every external connection in one list.
	connections: {
		list: listProjectConnectionsProcedure,
		check: checkProjectConnectionsProcedure,
		setPmCredential: setProjectPmCredentialProcedure,
	},
	databricksKnowledge: {
		get: getProjectDatabricksKnowledgeProcedure,
		save: saveProjectDatabricksKnowledgeProcedure,
		delete: deleteProjectDatabricksKnowledgeProcedure,
	},

	// Security & accessibility scanning
	scan: {
		config: {
			get: getScanConfigProcedure,
			update: updateScanConfigProcedure,
		},
		trigger: triggerScanProcedure,
		// Best-effort cancel of a running scan — terminates the workflow and
		// flips the row terminal so the UI leaves "Scanning…" immediately.
		cancel: cancelScanProcedure,
		// A scan, review or grouping paused for a ChatGPT plan reset: what it
		// may offer, and "Run now on API billing" (Fizzy #2770).
		pausedRunOptions: pausedRunOptionsProcedure,
		runPausedOnApi: runPausedOnApiProcedure,
		latest: getLatestScanProcedure,
		runs: listScansProcedure,
		activity: listActivityProcedure,
		// Per-branch scan status (Scanned / Stale / Not scanned / Scanning) for
		// the incremental-scan branch panel.
		branches: listBranchScanStatusProcedure,
		findings: {
			list: listFindingsProcedure,
			update: updateFindingProcedure,
			bulkUpdate: bulkUpdateFindingsProcedure,
		},
		review: {
			start: startReviewProcedure,
			latest: getReviewProcedure,
			apply: applyReviewProcedure,
			cancel: cancelReviewProcedure,
		},
		grouping: {
			start: startGroupingProcedure,
			latest: getGroupingProcedure,
			apply: applyGroupingProcedure,
			readd: readdGroupingThemeProcedure,
			cancel: cancelGroupingProcedure,
			reattach: reattachGroupingProcedure,
		},
	},

	// Conversation-project attachments
	conversations: {
		attach: attachProjectProcedure,
		detach: detachProjectProcedure,
		getProject: getConversationProjectProcedure,
	},

	// Project PRD source operations
	prdSource: {
		sync: syncPrdSourceProcedure,
		status: getPrdSourceStatusProcedure,
		content: getPrdSourceContentProcedure,
		clear: clearPrdSourceProcedure,
		bindNotionPage: bindNotionPageProcedure,
	},

	// Meeting transcript sync operations
	meetingTranscriptSync: {
		linkMeeting: linkMeetingProcedure,
		unlinkMeeting: unlinkMeetingProcedure,
		setMeetingSyncActive: setMeetingSyncActiveProcedure,
		restoreMeeting: restoreMeetingProcedure,
		repairSync: repairSyncProcedure,
		listDeletedMeetings: listDeletedMeetingsProcedure,
		listLinkedMeetings: listLinkedMeetingsProcedure,
		enable: enableMeetingTranscriptSyncProcedure,
		disable: disableMeetingTranscriptSyncProcedure,
		listTranscripts: listSyncedTranscriptsProcedure,
		getContext: getTranscriptContextProcedure,
		getContent: getTranscriptContentProcedure,
		triggerSync: triggerSyncNowProcedure,
		syncNowStatus: syncNowStatusProcedure,
		setAutoAnalyze: setAutoAnalyzeProcedure,
		createUploadUrl: createTranscriptUploadUrlProcedure,
		startUploadIngest: startTranscriptUploadIngestProcedure,
		// OneDrive transcript folders (Fizzy #3507)
		browseFolders: browseTranscriptFoldersProcedure,
		connectFolders: connectTranscriptFoldersProcedure,
		listFolders: listTranscriptFoldersProcedure,
		disconnectFolder: disconnectTranscriptFolderProcedure,
		setFolderRecordings: setTranscriptFolderRecordingsProcedure,
	},

	// OneDrive and SharePoint document folders (Fizzy #2808). Gated by
	// CLOUD_DRIVE_FOLDERS for the project's organization; NOT_FOUND when off.
	documentFolders: {
		browse: browseDocumentFoldersProcedure,
		connect: connectDocumentFoldersProcedure,
		reconnect: reconnectDocumentFolderProcedure,
		list: listDocumentFoldersProcedure,
		updateDescription: updateDocumentFolderDescriptionProcedure,
		syncNow: syncDocumentFoldersNowProcedure,
		confirmRemovals: confirmDocumentFolderRemovalsProcedure,
		disconnect: disconnectDocumentFolderProcedure,
	},

	// AI-recommended item lifecycle (Fizzy #2211). Gated by
	// AI_RECOMMENDED_LIFECYCLE for the project's organization; NOT_FOUND when off.
	aiRecommended: {
		protect: protectAiRecommendedItemProcedure,
		listBatches: listAiRecommendationBatchesProcedure,
		previewBatch: previewAiRecommendationBatchProcedure,
		removeBatch: removeAiRecommendationBatchProcedure,
	},

	// Project readiness checklist — computed on read, never stored
	readiness: {
		get: getReadinessProcedure,
		markSeen: markReadinessSeenProcedure,
		snooze: snoozeReadinessItemProcedure,
		setNotApplicable: setReadinessItemNotApplicableProcedure,
		requestHelp: requestReadinessHelpProcedure,
		// The CLI-connection prompt's decline (Fizzy #2457). Organization-wide
		// and permanent, so it lives beside the read whose `cliConnection`
		// block it answers rather than under the API-key namespace.
		dismissCliNudge: dismissCliNudgeProcedure,
		// The prompt's other half (Fizzy #2457): pass the job to the teammates
		// who would do it, by name or by the function tag they hold on this
		// project. Beside the decline for the same reason — both answer the
		// `cliConnection` block the readiness read serves.
		requestCliConnection: requestCliConnectionProcedure,
	},

	// Meeting Digest (read-only aggregation + admin include/exclude)
	meetingDigest: {
		listDigest: listDigestProcedure,
		getMeeting: getMeetingProcedure,
		setIncluded: setIncludedProcedure,
		// #3507: correct a meeting's title or date, chiefly a folder import's.
		updateMeetingDetails: updateMeetingDetailsProcedure,
		// Parlume joins a linked series' occurrences on its own. The same
		// permission as inviting it by hand, since every join is one.
		setParlumeAutoJoin: setParlumeAutoJoinProcedure,
		// Keeps a series' transcripts out of later answers, recaps and agendas.
		setConfidential: setConfidentialProcedure,
		listConfigurable: listConfigurableMeetingsProcedure,
		extractInsights: extractInsightsProcedure,
		setActionItemCompleted: setActionItemCompletedProcedure,
		generateProposals: generateProposalsProcedure,
		proposeActionItem: proposeActionItemProcedure,
		// #1902 — action item to work item links. Matching is fire-and-forget
		// (mirrors extractInsights); add/remove are PROJECT_READ because the
		// card puts link curation in every project member's hands.
		linkActionItems: linkActionItemsProcedure,
		addActionItemLink: addActionItemLinkProcedure,
		removeActionItemLink: removeActionItemLinkProcedure,
		// #1899 — personal calendar meetings. Separate procedures, never a flag
		// on listDigest: FR4 requires personal data to be structurally absent
		// from the team-facing response, not absent because a boolean was right.
		listPersonalMeetings: listPersonalMeetingsProcedure,
		getPersonalTranscript: getPersonalTranscriptProcedure,
		// Ephemeral summary + action items for a personal meeting. Same
		// never-persisted contract as the transcript read it builds on.
		getPersonalInsights: getPersonalInsightsProcedure,
		// #2170 — the ONE personal-lane procedure that persists, and only on an
		// explicit, confirmed user action. Gated by its own
		// MEETING_CONTEXT_IMPORT flag on top of PERSONAL_MEETINGS, requires
		// CONTEXT_CREATE like any other way of adding project context, and is
		// audited asymmetrically: SUCCESS is recorded by the activity middleware
		// (a lean row, no input snapshot) because publishing content into an
		// org-visible project is exactly what an audit trail is for, while
		// FAILURE is suppressed in the error middleware — that one snapshots the
		// input, and a throw means the import did not happen, so the row would
		// leak a still-private meeting's join URL for nothing.
		importPersonalMeeting: importPersonalMeetingProcedure,
		// #1901a — upcoming calendar occurrences. The digest is otherwise
		// backward-only (buildDigestRows maps over synced transcripts), so there
		// was nowhere to hang a pre-meeting affordance.
		listUpcoming: listUpcomingMeetingsProcedure,
		// #1901 — pre-meeting agenda. Reading is PROJECT_READ for every member;
		// generating writes the SHARED row, so it is PROJECT_UPDATE like editing.
		getAgenda: getAgendaProcedure,
		generateAgenda: generateAgendaProcedure,
		saveAgenda: saveAgendaProcedure,
	},

	// Parlume: a default-off, project-scoped Teams invitation control plane.
	// The live media bridge is deliberately outside the request process and
	// will authenticate its session before reading project context.
	parlume: {
		action: getParlumeActionProcedure,
		allowance: getParlumeAllowanceProcedure,
		ask: askParlumeProcedure,
		audience: assessParlumeAudienceProcedure,
		confirmAction: confirmParlumeActionProcedure,
		continueReading: continueParlumeReadingProcedure,
		deleteSession: deleteParlumeSessionProcedure,
		dismissAction: dismissParlumeActionProcedure,
		dismissSuggestion: dismissParlumeSuggestionProcedure,
		grantAllowance: grantParlumeAllowanceProcedure,
		history: listParlumeHistoryProcedure,
		listAgents: listParlumeAgentsProcedure,
		listSessions: listParlumeSessionsProcedure,
		pauseListening: pauseParlumeListeningProcedure,
		proposeActionItem: proposeParlumeActionItemProcedure,
		regenerateNotes: regenerateParlumeNotesProcedure,
		resumeListening: resumeParlumeListeningProcedure,
		saySuggestion: sayParlumeSuggestionProcedure,
		setConfidential: setParlumeConfidentialProcedure,
		start: startParlumeSessionProcedure,
		stop: stopParlumeSessionProcedure,
		stopSpeech: stopParlumeSpeechProcedure,
		suggestions: listParlumeSuggestionsProcedure,
		transcript: listParlumeLiveTranscriptProcedure,
		usage: getParlumeUsageProcedure,
	},

	// Teams channel monitor operations
	teamsChannelMonitor: {
		linkChannel: linkChannelProcedure,
		unlinkChannel: unlinkChannelProcedure,
		listLinkedChannels: listLinkedChannelsProcedure,
		enable: enableTeamsChannelMonitorProcedure,
		disable: disableTeamsChannelMonitorProcedure,
		triggerMonitor: triggerMonitorNowProcedure,
		setChannelActive: setTeamsChannelActiveProcedure,
		reconnect: reconnectTeamsChannelMonitorProcedure,
		pendingProposals: {
			list: listPendingProposalsProcedure,
			get: getPendingProposalProcedure,
			count: countPendingProposalsProcedure,
			approve: approvePendingProposalProcedure,
			reject: rejectPendingProposalProcedure,
			backlog: backlogPendingProposalProcedure,
		},
	},

	// Slack channel monitor operations (event-driven equivalent to the Teams
	// channel monitor — fanout from the Slack webhook keeps it fresh).
	slackChannelMonitor: {
		linkChannel: linkSlackChannelProcedure,
		unlinkChannel: unlinkSlackChannelProcedure,
		listLinkedChannels: listLinkedSlackChannelsProcedure,
		enable: enableSlackChannelMonitorProcedure,
		disable: disableSlackChannelMonitorProcedure,
		triggerMonitor: triggerSlackMonitorNowProcedure,
		setChannelActive: setSlackChannelActiveProcedure,
		reconnect: reconnectSlackChannelMonitorProcedure,
		pendingProposals: {
			list: listSlackPendingProposalsProcedure,
			get: getSlackPendingProposalProcedure,
			count: countSlackPendingProposalsProcedure,
			approve: approveSlackPendingProposalProcedure,
			reject: rejectSlackPendingProposalProcedure,
			backlog: backlogSlackPendingProposalProcedure,
		},
	},

	// Slack huddle notes ingestion (poll-based, passive AI-Updates context —
	// independent of the event-driven slackChannelMonitor above).
	slackHuddleIngest: {
		enable: enableSlackHuddleIngestProcedure,
		disable: disableSlackHuddleIngestProcedure,
		triggerNow: triggerSlackHuddleIngestNowProcedure,
	},

	// Teams chat monitor operations (group chats only — parallel to channel monitor)
	teamsChatMonitor: {
		linkChat: linkChatProcedure,
		unlinkChat: unlinkChatProcedure,
		listLinkedChats: listLinkedChatsProcedure,
		enable: enableTeamsChatMonitorProcedure,
		disable: disableTeamsChatMonitorProcedure,
		triggerMonitor: triggerChatMonitorNowProcedure,
		setChatActive: setChatActiveProcedure,
		reconnect: reconnectTeamsChatMonitorProcedure,
		pendingProposals: {
			list: listChatPendingProposalsProcedure,
			get: getChatPendingProposalProcedure,
			count: countChatPendingProposalsProcedure,
			approve: approveChatPendingProposalProcedure,
			reject: rejectChatPendingProposalProcedure,
			backlog: backlogChatPendingProposalProcedure,
		},
	},

	// Member operations
	members: {
		list: listMembersProcedure,
		invite: inviteMemberProcedure,
		lookupEmail: lookupEmailStatusProcedure,
		remove: removeMemberProcedure,
		updateRole: updateMemberRoleProcedure,
		getEligible: getEligibleUsersProcedure,
		listSentInvitations: listSentInvitationsProcedure,
		resendInvitation: resendProjectInvitationProcedure,
		revokeInvitation: revokeProjectInvitationProcedure,

		// Invitation operations
		invitations: {
			list: listInvitationsProcedure,
			accept: acceptInvitationProcedure,
			decline: declineInvitationProcedure,
			getWelcomeWidget: getWelcomeWidgetProcedure,
			dismissWelcomeWidget: dismissWelcomeWidgetProcedure,
		},
	},

	// Repository Integrations (project-level shared credentials)
	repositoryIntegrations: {
		list: listRepoIntegrationsProcedure,
		connect: connectRepoIntegrationProcedure,
		disconnect: disconnectRepoIntegrationProcedure,
		health: repoIntegrationHealthProcedure,
		updateBranch: updateRepoIntegrationBranchProcedure,
		// The provider's live default branch and the branch names; read
		// only, never rewrites a stored branch.
		branches: listRepoIntegrationBranchesProcedure,
		attachPat: attachPatToRepoIntegrationProcedure,
		setCredential: setRepoIntegrationCredentialProcedure,
		// The credential that only posts automatic pull-request reviews.
		setReviewPostingCredential:
			setRepoIntegrationReviewPostingCredentialProcedure,
		reconnectBitbucket: reconnectBitbucketProcedure,
		updateTag: updateRepoIntegrationTagProcedure,
		updateDescription: updateRepoIntegrationDescriptionProcedure,
		updateCodeSearchInclusion: updateRepoCodeSearchInclusionProcedure,
		reindex: reindexRepoIntegrationProcedure,
		cancelReindex: cancelReindexRepoIntegrationProcedure,
	},

	// Existing project setup (multi-repo + sequential doc gen)
	existingSetup: {
		start: startExistingSetupProcedure,
		// A failed code analysis, run again (Fizzy #3429).
		retry: retryExistingSetupProcedure,
		// Paused for a ChatGPT plan reset (Fizzy #2770).
		pausedRun: {
			get: getPausedSetupProcedure,
			cancel: cancelPausedSetupProcedure,
			runOnApi: runPausedSetupOnApiProcedure,
		},
	},

	// GitHub code-based setup operations.
	// `startCodeSetup` (the lighter single-repo `codeBasedProjectSetupWorkflow`)
	// was retired in favor of the unified `existingSetup.start` post-create path.
	// `setupStatus` is retained — `ProjectDetails` still polls
	// it for code-analysis progress.
	github: {
		listRepos: listGitHubReposProcedure,
		setupStatus: codeBasedSetupStatusProcedure,
		listProjectBoards: listGitHubProjectBoardsProcedure,
		getProjectBoard: getGitHubProjectBoardProcedure,
	},

	// GitLab operations. `startCodeSetup` retired with the GitHub one (O1).
	gitlab: {
		listRepos: listGitLabProjectsProcedure,
	},

	// Azure DevOps operations (PAT-based code-repo discovery + setup)
	azureDevOps: {
		listRepos: listAzureDevOpsReposProcedure,
		startCodeSetup: startAzureDevOpsCodeSetupProcedure,
	},

	// Bitbucket
	bitbucket: {
		listRepos: listBitbucketReposProcedure,
	},

	// Epics & Features (Hierarchy)
	epics: {
		list: listEpicsProcedure,
		create: createEpicProcedure,
		update: updateEpicProcedure,
		delete: deleteEpicProcedure,
	},

	features: {
		list: listFeaturesProcedure,
		create: createFeatureProcedure,
		update: updateFeatureProcedure,
		delete: deleteFeatureProcedure,
	},

	hierarchy: getHierarchyProcedure,

	// Backlog Analysis (Contextual Backlog Updater)
	backlog: {
		listMeetings: listCalendarMeetingsProcedure,
		startAnalysis: startAnalysisProcedure,
		analysisProgress: analysisProgressProcedure,
		applyChanges: applyChangesProcedure,
		applyProgress: applyProgressProcedure,
		// Scope intake (customer document → SCOPE_DOCUMENT proposal)
		startScopeIntake: startScopeIntakeProcedure,
		intakeProgress: intakeProgressProcedure,
		// Roadmap recommendations (project context → ROADMAP_RECOMMENDATION batch)
		generateRecommendations: generateRecommendationsProcedure,
		recommendationStatus: recommendationStatusProcedure,
		// Source-agnostic pending-proposal inbox. Same procedure objects as
		// `teamsChannelMonitor.pendingProposals.*` (kept as an alias for one
		// release); mounted flat to respect the oRPC depth ≤ 3 rule.
		listPendingProposals: listPendingProposalsProcedure,
		getPendingProposal: getPendingProposalProcedure,
		countPendingProposals: countPendingProposalsProcedure,
		approvePendingProposal: approvePendingProposalProcedure,
		rejectPendingProposal: rejectPendingProposalProcedure,
		// Investigation of a pending proposal against the project's code and
		// context, on request; its findings are stored on the proposal.
		investigatePendingProposal: investigatePendingProposalProcedure,
		getPendingProposalInvestigation:
			getPendingProposalInvestigationProcedure,

		// Persisted, team-shared in-review proposal drafts (one per proposal+kind)
		drafts: {
			start: startProposalDraftProcedure,
			list: getProposalDraftsProcedure,
			cancel: cancelProposalDraftProcedure,
		},

		// Failed-proposal recovery (AI Update sidebar + Teams/Slack failures)
		proposals: {
			failedCount: getFailedProposalsCountProcedure,
			retry: retryFailedProposalProcedure,
			retryAllFailed: retryAllFailedProposalsProcedure,
			dismiss: dismissFailedProposalProcedure,
			cancel: cancelPendingProposalProcedure,
			rejectItem: rejectProposalItemProcedure,
			// Duplicate detection against the Proposal Inbox
			duplicateFlags: proposalDuplicateFlagsProcedure,
			mergeIntoItem: mergeIntoProposalItemProcedure,
		},

		// Read-only AI Backlog change history (Session history + Audit tabs)
		history: {
			sessions: {
				list: listBacklogSessionHistoryProcedure,
				get: getBacklogSessionHistoryProcedure,
			},
			audit: {
				list: listBacklogAuditHistoryProcedure,
			},
		},
	},

	// Architecture Decision Log (ADL)
	architectureDecisions: {
		list: listArchitectureDecisionsProcedure,
		get: getArchitectureDecisionProcedure,
		create: createArchitectureDecisionProcedure,
		update: updateArchitectureDecisionProcedure,
		delete: deleteArchitectureDecisionProcedure,
		acknowledge: acknowledgeArchitectureDecisionProcedure,
		comments: {
			list: listArchitectureDecisionCommentsProcedure,
			create: createArchitectureDecisionCommentProcedure,
		},
		versions: {
			list: listArchitectureDecisionVersionsProcedure,
			revert: revertArchitectureDecisionVersionProcedure,
		},
		meetingDecisions: {
			list: listMeetingDecisionCandidatesProcedure,
			createFrom: createDecisionFromMeetingProcedure,
			dismiss: dismissMeetingDecisionProcedure,
		},
		livingMemoryDecisions: {
			list: listLivingMemoryDecisionCandidatesProcedure,
			createFrom: createDecisionFromLivingMemoryProcedure,
			dismiss: dismissLivingMemoryDecisionProcedure,
			scanFirstSync: scanLivingMemoryFirstSyncFilesProcedure,
		},
		types: {
			list: listDecisionTypesProcedure,
			archive: archiveDecisionTypeProcedure,
			restore: restoreDecisionTypeProcedure,
		},
		suggestMetadata: suggestDecisionMetadataProcedure,
		pin: pinArchitectureDecisionProcedure,
		vouch: vouchArchitectureDecisionProcedure,
		view: {
			get: getDecisionsViewProcedure,
			update: updateDecisionsViewProcedure,
		},
		// Read-only admin list of accepted decision pre-check overrides
		overrides: {
			list: listDecisionOverridesProcedure,
		},
	},

	// Test Cases (authoring, work-item links, coverage rollup, plans, AI draft)
	testCases: {
		list: listTestCasesProcedure,
		/** Badge counts for the Testing tab's six sections, in one round trip. */
		sectionCounts: testingSectionCountsProcedure,
		get: getTestCaseProcedure,
		create: createTestCaseProcedure,
		update: updateTestCaseProcedure,
		delete: deleteTestCaseProcedure,
		reorder: reorderTestCasesProcedure,
		clone: cloneTestCaseProcedure,
		// The update path for cases whose feature text changed after they were
		// drafted: list what drifted, ask for a proposal, then accept or reject.
		// Accept/reject is the control — an AI proposes a suite change, a person
		// makes it.
		// Per-case coverage detail behind the richer traceability matrix: what
		// KIND of coverage a criterion has, where it lives, which commit last
		// proved it, and whether it still matches the feature.
		coverageIndex: {
			get: getCoverageIndexProcedure,
			setType: setTestCaseCoverageTypeProcedure,
		},
		// Who has approved a feature, and how many approvals the project wants.
		// The gate that reads them lives on the DONE transition in update-story.
		signOffs: {
			get: getQaSignOffsProcedure,
			record: recordQaSignOffProcedure,
			revoke: revokeQaSignOffProcedure,
		},
		drift: {
			list: listDriftedTestCasesProcedure,
			propose: proposeTestCaseStepsProcedure,
			// Same storage and the same Accept/Reject gate as `propose`; the
			// difference is what the steps were checked against, which is recorded
			// on the case so accepting knows whether it may clear the drift flag.
			proposeFromImplementation:
				proposeTestCaseStepsFromImplementationProcedure,
			accept: acceptTestCaseStepsProcedure,
			reject: rejectTestCaseStepsProcedure,
		},
		// Bulk by explicit ids OR by filter ("Select all N matching"), applied
		// server-side so the action covers the whole result set, not the page
		// the browser happens to have loaded.
		bulk: bulkMutateTestCasesProcedure,
		bulkDelete: bulkDeleteTestCasesProcedure,
		linkWorkItem: linkWorkItemProcedure,
		unlinkWorkItem: unlinkWorkItemProcedure,
		// Starts a durable background drafting run and returns its job id — the
		// drafting itself happens in a Temporal workflow, so the caller is free
		// the moment this returns.
		aiDraft: aiDraftTestCasesProcedure,
		// The run ledger: `list` is how a client rediscovers an in-flight run
		// after a reload, `get` resolves a finished run's batch of cases.
		draftJobs: {
			list: listTestCaseDraftJobsProcedure,
			get: getTestCaseDraftJobProcedure,
			cancel: cancelTestCaseDraftJobProcedure,
			// The QA tab's per-feature run history: every drafting run that
			// covered one feature, project-wide (not just the caller's).
			forFeature: listFeatureDraftRunsProcedure,
		},
		coverageForStory: coverageForStoryProcedure,
		// Batched sibling of `coverageForStory`: one row per work item with its
		// coverage rollup, searchable + paginated (the per-story call would be
		// N+1 across a features list or a picker).
		featureCoverage: listFeatureCoverageProcedure,
		// Run results: manual mark, project reset-all (history preserved),
		// and the per-case provenance history.
		recordResult: recordResultProcedure,
		resetResults: resetResultsProcedure,
		resultHistory: getResultHistoryProcedure,
		// The edit half of the per-case Activity timeline (merged client-side
		// with resultHistory).
		activityHistory: getActivityHistoryProcedure,
		generatePlaywrightScript: generatePlaywrightScriptProcedure,
		playwrightScript: {
			sources: listPlaywrightScriptSourcesProcedure,
			revisions: listPlaywrightScriptRevisionsProcedure,
			revision: getPlaywrightScriptRevisionProcedure,
			restore: restorePlaywrightScriptRevisionProcedure,
		},
		plans: {
			list: listTestPlansProcedure,
			get: getTestPlanProcedure,
			create: createTestPlanProcedure,
			update: updateTestPlanProcedure,
			delete: deleteTestPlanProcedure,
			addCase: addCaseToPlanProcedure,
			removeCase: removeCaseFromPlanProcedure,
			reorderCases: reorderPlanCasesProcedure,
		},
		sync: {
			bulk: syncTestCasesBulkProcedure,
			importFromPm: importTestCaseFromPmProcedure,
			listPmTestCases: listPmTestCasesProcedure,
			pmCapabilities: getTestCasePmCapabilitiesProcedure,
			retry: retryTestCasePmSyncProcedure,
			linkPmItem: linkTestCasePmItemProcedure,
			retryBatch: retryTestCasePmSyncBatchProcedure,
			dismiss: dismissTestCasePmSyncFailureProcedure,
			dismissBatch: dismissTestCasePmSyncFailureBatchProcedure,
		},
	},

	// Automated-test pipeline results — read surface for the QA tab.
	// Ingestion is driven by the temporal pipeline-results activities; these
	// procedures expose the recent runs and per-source fetch state for display.
	// Per-project QA policy (Settings ▸ Testing) + the deployment targets it
	// references (Settings ▸ Environments).
	qaSettings: {
		get: getProjectQaSettingsProcedure,
		update: updateProjectQaSettingsProcedure,
		webhook: {
			get: getProjectQaWebhookProcedure,
			create: createProjectQaWebhookProcedure,
			rotate: rotateProjectQaWebhookProcedure,
			updateExpiry: updateProjectQaWebhookExpiryProcedure,
			revoke: revokeProjectQaWebhookProcedure,
			// What became of each pull-request webhook delivery.
			pullRequestDeliveries: listPrReviewWebhookDeliveriesProcedure,
		},
	},
	// The QA open-questions log — testing unknowns tracked to resolution.
	qaOpenQuestions: {
		list: listQaOpenQuestionsProcedure,
		create: createQaOpenQuestionProcedure,
		update: updateQaOpenQuestionProcedure,
		delete: deleteQaOpenQuestionProcedure,
	},
	environments: {
		list: listProjectEnvironmentsProcedure,
		create: createProjectEnvironmentProcedure,
		update: updateProjectEnvironmentProcedure,
		delete: deleteProjectEnvironmentProcedure,
		/**
		 * Sign-in credentials for a target. Read returns a REDACTED summary; the
		 * secret has no read path to any client. Consumed by the agentic runner.
		 */
		credentials: {
			list: listEnvironmentCredentialsProcedure,
			set: setEnvironmentCredentialProcedure,
		},
	},

	/**
	 * Fabric-orchestrated test runs — a browser driven through a case's authored
	 * steps against a deployment target. Distinct from `pipelineResults`, which
	 * ingests runs the customer's own CI executed.
	 */
	agenticRuns: {
		dispatch: dispatchAgenticRunProcedure,
		quote: quoteAgenticRunProcedure,
		list: listAgenticRunsProcedure,
		listPage: listAgenticRunsPageProcedure,
		get: getAgenticRunProcedure,
		cancel: cancelAgenticRunProcedure,
		/** Saved, reusable run shapes (mocks C8) — the run dialog's picker. */
		configurations: {
			list: listRunConfigurationsProcedure,
			create: createRunConfigurationProcedure,
			update: updateRunConfigurationProcedure,
			delete: deleteRunConfigurationProcedure,
		},
	},

	pipelineResults: {
		/** CI config a team can commit so its pipeline reports back. */
		ciConfigTemplate: getCiConfigTemplateProcedure,
		listRuns: listPipelineRunsProcedure,
		listRunsPage: listPipelineRunsPageProcedure,
		runDetail: pipelineRunDetailProcedure,
		unmatchedTests: listUnmatchedAutomatedTestsProcedure,
		syncStates: listPipelineSyncStatesProcedure,
		/** Per-repository sync health for Settings ▸ Development (card #2383). */
		syncHealth: getProjectRepositoryPipelineSyncHealthProcedure,
		sync: syncPipelineResultsProcedure,
		/** Whether the exact run `sync` started or joined has closed (Fizzy #2722). */
		syncRun: syncRunStateProcedure,
		sources: listQaPipelineSourcesProcedure,
		setBranch: setQaPipelineBranchProcedure,
		/** Start a run in the customer's existing CI. */
		triggerable: listTriggerablePipelinesProcedure,
		trigger: triggerPipelineProcedure,
		/** Distinct CI failures tracked across runs.
		 * Named QA-explicitly: `listFindingsProcedure` already belongs to the
		 * SECURITY SCAN surface, and importing both unqualified made this
		 * registration silently resolve to that one. */
		findings: listQaFindingsProcedure,
		promoteFinding: promoteQaFindingProcedure,
		dismissFinding: dismissQaFindingProcedure,
		mergeFindings: mergeQaFindingsProcedure,
		analyseFinding: analyseQaFindingProcedure,
	},

	/**
	 * Pull requests Fabric has read.
	 *
	 * Ingest only: `read` fetches a PR's metadata and diff through the project's
	 * own repository credential and stores what it saw. No model is involved —
	 * the review lenses are built on top of this, against an ingest that can be
	 * inspected on its own.
	 */
	pullRequestReviews: {
		list: listPullRequestReviewsProcedure,
		get: getPullRequestReviewProcedure,
		read: readPullRequestProcedure,
		/**
		 * The QA lens (phase 2). Separate from `read` because the read is a fact
		 * that costs an API call and this is a judgement that costs credits — so
		 * re-reading a PR after a new commit never silently re-bills an analysis.
		 */
		analyseQa: analysePullRequestQaProcedure,
		/**
		 * The architecture lens (phase 3). COMPUTED from Atlas's import graph, not
		 * asked of a model — which is why it needs no false-positive gate: a cycle
		 * either exists in the graph or it does not.
		 */
		analyseArchitecture: analysePullRequestArchitectureProcedure,
		judgeFinding: setPullRequestFindingStatusProcedure,
		/**
		 * Each lens's FALSE-POSITIVE rate, project-wide — findings dismissed as
		 * "not correct" over findings judged, against the feature's stated
		 * target. Not the dismissal rate, which counts three reasons a CORRECT
		 * finding went unactioned.
		 */
		lensStats: getPrReviewLensStatsProcedure,
		/**
		 * Put the findings back on the pull request, as one comment per pull
		 * request edited in place. This procedure is the button; the webhook
		 * posts the same comment for projects that opted into automatic review.
		 */
		postComment: postPullRequestReviewCommentProcedure,
	},

	// Publishing Suite (AI-suggested + manual topic pipeline)
	publishingSuite: {
		listTopics: listPublishingTopicsProcedure,
		// #1851 (2A-1): the Topic Item Page's single-topic read. Returns the
		// same enriched shape `listTopics` returns, so the page header and the
		// Inbox row cannot drift apart.
		getTopic: getPublishingTopicProcedure,
		latestCycle: latestPublishingCycleProcedure,
		listCycles: listPublishingCyclesProcedure,
		cycleChatDeliveries: listCycleChatDeliveriesProcedure,
		createTopic: createPublishingTopicProcedure,
		updateTopicStatus: updatePublishingTopicStatusProcedure,
		// The summary (`pitch`) only — the title stays fixed, because
		// `dedupeKey` is derived from it and backs the project-wide uniqueness
		// index, so a rename is a recompute plus a collision to handle. Stamps
		// `pitchUpdatedAt`, which is what lets the page tell a reader that a
		// planning analysis predates the summary it was built from.
		updateTopicSummary: updatePublishingTopicSummaryProcedure,
		updateTopicPostTypes: updatePublishingTopicPostTypesProcedure,
		updateTopicContributors: updatePublishingTopicContributorsProcedure,
		// A8: who should PICK THIS UP, distinct from the contributor override
		// above (whose work the topic derives from). Informational only.
		updateTopicAssignees: updatePublishingTopicAssigneesProcedure,
		setTopicSnooze: setTopicSnoozeProcedure,
		setTopicReadState: setTopicReadStateProcedure,
		// The topic's PRIVATE notebook. Update-gated like the rest of the topic,
		// but unlike every other field here the AI neither reads nor writes it —
		// `notes` appears in no prompt variable builder, no planning/draft
		// context and no AI-facing select, and must not start to.
		setTopicNotes: setPublishingTopicNotesProcedure,
		// The caller's OWN Inbox sort and layout for this project. Read-gated,
		// not update-gated: how your list is sorted is not an edit to the
		// project, and a read-only member must not be stuck on a default.
		getListPreference: getPublishingListPreferenceProcedure,
		setListPreference: setPublishingListPreferenceProcedure,
		getSettings: getPublishingSuiteSettingsProcedure,
		updateSettings: updatePublishingSuiteSettingsProcedure,
		generateNow: generatePublishingTopicsNowProcedure,
		// #1851 (2A-2): the topic's planning worksheet. `getPlanningAnalysis`
		// returns TWO rows — the latest attempt and the latest READY one — so a
		// failed regeneration cannot blank a good analysis the reader still wants.
		generatePlanningAnalysis: generatePlanningAnalysisProcedure,
		getPlanningAnalysis: getPlanningAnalysisProcedure,
		// #1851: the editable Planning & Analysis document. `saveAnalysisRevision`
		// is a compare-and-set on the current version — the same reason
		// `saveBlogPostBody` below is one — and `listAnalysisRevisions` is the
		// version history the editor's drawer reads, with the same
		// read/write eligibility asymmetry as `listTopicDecisions` and
		// `answerTopicQuestion` below (see `analysis-revision.ts`'s module doc).
		saveAnalysisRevision: saveAnalysisRevisionProcedure,
		listAnalysisRevisions: listAnalysisRevisionsProcedure,
		// The SAME history as one dense sequence, AI runs and hand saves
		// numbered together, so a first manual save after six AI runs reads as
		// v7 rather than "Version 1 · AI v6". A read-time projection over the
		// rows that already exist — nothing is renumbered and nothing was
		// backfilled, and its `seq` is display only: the write tokens stay the
		// stored `expectedVersion` and `sourceAnalysisVersion`.
		listAnalysisTimeline: listAnalysisTimelineProcedure,
		// The confirm-time digest of an assistant rewrite, mirroring
		// `stories.maturation.summarizeChanges`. Read-gated and read-only: it
		// writes no revision and records no outcome, so it can run against the
		// author's unsaved text without racing `saveAnalysisRevision` above.
		// Advisory — the diff bar's Accept and Reject must never wait on it.
		// Its `changeSummary` is a list of model-derived bullets and is stored
		// nowhere, unlike `saveAnalysisRevision`'s same-named field, which is a
		// short label the author types and the revision row keeps.
		summarizeAnalysisChanges: summarizeAnalysisChangesProcedure,
		// #1851 (2A-3): the topic's decision thread — questions, their answers,
		// and the AI Updates a regeneration writes.
		listTopicDecisions: listTopicDecisionsProcedure,
		// Routing, NOT answering: `setQuestionAssignees` leaves the root OPEN.
		// A separate procedure from `answerTopicQuestion` below for exactly that
		// reason — asking somebody is not settling the question.
		saveShortPostBody: saveTweetBodyProcedure,
		saveLinkedInPostBody: saveLinkedinPostBodyProcedure,
		claimDraftLock: claimDraftLockProcedure,
		releaseDraftLock: releaseDraftLockProcedure,
		restoreQuestion: restorePublishingQuestionProcedure,
		setQuestionAssignees: setPublishingQuestionAssigneesProcedure,
		answerTopicQuestion: answerTopicQuestionProcedure,
		// A settled question is not a closed one: `amendTopicQuestion` appends a
		// superseding answer, mirroring `stories.maturation.amendAnswer`. It is
		// a SEPARATE procedure rather than a mode of `answerTopicQuestion`,
		// because that one's refusal to answer twice is what stops a
		// double-submit minting two replies for one act.
		amendTopicQuestion: amendTopicQuestionProcedure,
		// #1853 (2B-1): the topic's generated-draft state, and the poll target
		// while a generation runs. Like `getPlanningAnalysis`, it returns TWO
		// rows per content type — the latest attempt and the latest READY one —
		// so a failed regeneration cannot blank a good draft the reader still
		// wants.
		listTopicDrafts: listTopicDraftsProcedure,
		markTopicDraftRead: markTopicDraftReadProcedure,
		// The SAME draft history as one dense sequence per content type —
		// generated runs, hand edits and restores numbered together, so a
		// restore reads as the next version rather than leaving no trace. A
		// read-time projection: `seq` is display only, and adoption and the
		// editor both still send the working draft's `expectedUpdatedAt`.
		listDraftTimeline: listDraftTimelineProcedure,
		// #1853 (2B-2): Short Post / Tweet. `generateShortPost` starts one run
		// and returns immediately — the panel polls `listTopicDrafts` for the
		// result. `selectShortPostOption` adopts one of the three generated
		// options as the topic's working draft; it takes the option's LABEL, not
		// its text, and reads the text from the stored draft.
		generateShortPost: generateShortPostProcedure,
		selectShortPostOption: selectShortPostOptionProcedure,
		// #1851 follow-up: working-draft refinement, for EVERY content type.
		// `refineDraft` starts one run and returns immediately — the panel polls
		// `listTopicDrafts` and reads `workingDrafts[].refinement`. The result is
		// ONE revised document held as a proposal ON the working draft: it writes
		// no candidate, consumes no version number and never appears in the
		// candidates grid. `acceptRefinement` adopts it (appending a REFINED
		// revision, so it is recoverable like any edit); `rejectRefinement`
		// discards it. Neither accept nor refine takes a body from the client.
		refineDraft: refineDraftProcedure,
		acceptRefinement: acceptRefinementProcedure,
		rejectRefinement: rejectRefinementProcedure,
		// #1851: LinkedIn Post. The same candidate-based pair as the short post,
		// and a separate one rather than a post-type parameter on it: LinkedIn
		// folds a post behind "see more" after the first line or two and caps
		// nothing where X caps hard and folds nothing, so the two run different
		// prompts and bound an option's text differently.
		generateLinkedInPost: generateLinkedInPostProcedure,
		selectLinkedInPostOption: selectLinkedInPostOptionProcedure,
		// #1853 (2B-3): Blog Post. `generateBlogPost` starts one run the panel
		// polls for, and the FIRST run seeds the topic's working draft inside
		// the activity (DV5/FR21) — which is why this pair exists where the
		// short post needs only one: `adoptBlogPostDraft` replaces a body that
		// already exists, and `saveBlogPostBody` is the editor. Both are
		// compare-and-set on the working draft's `updatedAt`.
		generateBlogPost: generateBlogPostProcedure,
		adoptBlogPostDraft: adoptBlogPostDraftProcedure,
		saveBlogPostBody: saveBlogPostBodyProcedure,
		// #1854 (2C): Case Study. Same three-endpoint shape as the Blog Post —
		// the FIRST run seeds the working draft inside the activity, so
		// `adoptCaseStudyDraft` replaces a body that already exists and
		// `saveCaseStudyBody` is the editor; both are compare-and-set on the
		// working draft's `updatedAt`. The difference from the sibling is one
		// layer down: adoption composes the body with the SHARED
		// `composeCaseStudyWorkingDraftBody`, the same function the activity
		// seeds with, so the two texts cannot drift.
		generateCaseStudy: generateCaseStudyProcedure,
		adoptCaseStudyDraft: adoptCaseStudyDraftProcedure,
		saveCaseStudyBody: saveCaseStudyBodyProcedure,
		// #1854 (2C slice 2): Stakeholder Email, the fourth and last content
		// type. Same three-endpoint shape as the Case Study — the FIRST run
		// seeds the working draft inside the activity, so
		// `adoptStakeholderEmailDraft` replaces a body that already exists and
		// `saveStakeholderEmailBody` is the editor; both are compare-and-set on
		// the working draft's `updatedAt`. Adoption composes the body with the
		// SHARED `composeStakeholderEmailWorkingDraftBody`, the same function
		// the activity seeds with, so the two texts cannot drift.
		generateStakeholderEmail: generateStakeholderEmailProcedure,
		adoptStakeholderEmailDraft: adoptStakeholderEmailDraftProcedure,
		saveStakeholderEmailBody: saveStakeholderEmailBodyProcedure,
		// Fizzy #1988 (Phase 2D-1): Webinar / Demo Script, the sixth content
		// type. Same three-endpoint shape as the Case Study and Stakeholder
		// Email — the FIRST run seeds the working draft inside the activity, so
		// `adoptWebinarScriptDraft` replaces a body that already exists and
		// `saveWebinarScriptBody` is the editor; both are compare-and-set on
		// the working draft's `updatedAt`. Adoption composes the body with the
		// SHARED `composeWebinarScriptWorkingDraftBody`, the same function the
		// activity seeds with, so the two texts cannot drift.
		generateWebinarScript: generateWebinarScriptProcedure,
		adoptWebinarScriptDraft: adoptWebinarScriptDraftProcedure,
		saveWebinarScriptBody: saveWebinarScriptBodyProcedure,
		// Fizzy #1988 (Phase 2D slice 2): Newsletter Blurb, the seventh content
		// type. Same three-endpoint shape as the Webinar Script — the FIRST run
		// seeds the working draft inside the activity, so
		// `adoptNewsletterBlurbDraft` replaces a body that already exists and
		// `saveNewsletterBlurbBody` is the editor; both are compare-and-set on
		// the working draft's `updatedAt`. Adoption composes the body with the
		// SHARED `composeNewsletterBlurbWorkingDraftBody`, the same function
		// the activity seeds with, so the two texts cannot drift. The one
		// number that is NOT the Webinar Script's is the edited-body cap:
		// 24,000, following the Stakeholder Email, because a blurb is the
		// shortest thing this suite writes.
		generateNewsletterBlurb: generateNewsletterBlurbProcedure,
		adoptNewsletterBlurbDraft: adoptNewsletterBlurbDraftProcedure,
		saveNewsletterBlurbBody: saveNewsletterBlurbBodyProcedure,
		generateWalkthroughScript: generateWalkthroughScriptProcedure,
		adoptWalkthroughScriptDraft: adoptWalkthroughScriptDraftProcedure,
		saveWalkthroughScriptBody: saveWalkthroughScriptBodyProcedure,
		attachSupportingAsset: attachSupportingAssetProcedure,
		captureSupportingStill: captureSupportingStillProcedure,
		discoverSupportingAssets: discoverSupportingAssetsProcedure,
		listSupportingAssets: listSupportingAssetsProcedure,
		openSupportingAsset: openSupportingAssetProcedure,
		referenceSupportingAsset: referenceSupportingAssetProcedure,
		reviewSupportingAsset: reviewSupportingAssetProcedure,
	},

	// User Stories & Tasks (Kanban)
	stories: {
		list: listStoriesProcedure,
		board: boardStoriesProcedure,
		searchDescriptions: searchDescriptionsProcedure,
		// #1902 — meetings whose action items reference this work item (FR5/FR6).
		listMeetingReferences: listMeetingReferencesProcedure,
		listDuplicates: listDuplicatesProcedure,
		listImplementationCandidates: listImplementationCandidatesProcedure,
		dismissImplementationCandidate: dismissImplementationCandidateProcedure,
		scanDuplicates: scanDuplicatesProcedure,
		// Fizzy #2180: the same duplicate-detection engine the feature-proposal
		// review flow uses, run against one manually typed description before
		// the roadmap "Add" dialog creates it.
		checkDuplicate: checkDuplicateProcedure,
		semanticSearch: semanticSearchProcedure,
		// The roadmap's AI search thread: matches or one clarifying question
		// per turn, picked from a bounded candidate list.
		searchChat: searchChatProcedure,
		proposeDuplicateMerge: proposeDuplicateMergeProcedure,
		mergeDuplicate: mergeDuplicateProcedure,
		dismissDuplicate: dismissDuplicateProcedure,
		get: getStoryProcedure,
		create: createStoryProcedure,
		update: updateStoryProcedure,
		setBlocked: setBlockedProcedure,
		share: shareStoryProcedure,
		delete: deleteStoryProcedure,
		createBatchDownloadUrl: createStoriesBatchDownloadUrlProcedure,
		move: moveStoryProcedure,
		reorder: reorderStoriesProcedure,
		reorderRoadmap: reorderStoriesRoadmapProcedure,
		moveRoadmap: moveStoryRoadmapProcedure,
		// Roadmap "Priority" view: shared manual rank, its reset, and the batched
		// decision counts the ranking reads. The within-band ordering is computed
		// client-side.
		reorderPriority: reorderStoriesPriorityProcedure,
		resetPriorityOrder: resetStoriesPriorityOrderProcedure,
		openDecisions: openDecisionsProcedure,
		// Priority BAND writes and their trail. These two are the Priority
		// view's dedicated writers; the other band-changing paths (stories
		// .update, moveRoadmap, the AI backlog apply) reach the SAME
		// recordPriorityMove helper inside their own procedures — that shared
		// helper, not this router, is what keeps `priorityHistory` from ever
		// disagreeing with the field it describes.
		setPriority: setStoryPriorityProcedure,
		reprioritize: reprioritizeStoriesProcedure,
		reprioritizeStory: reprioritizeStoryProcedure,
		priorityHistory: priorityHistoryProcedure,
		queueForKanban: queueForKanbanProcedure,
		generateTasks: generateTasksProcedure,
		regenerateTitle: regenerateStoryTitleProcedure,
		updateDraftingStage: updateDraftingStageProcedure,
		updateStageWithVersion: updateDraftingStageWithVersionProcedure,
		// Readiness gates + governed approvals (plan Slice 5). Mounted flat
		// to keep router depth ≤ 3 (see media operations note below).
		readiness: storyReadinessProcedure,
		listStageRequests: listStageRequestsProcedure,
		approveStageRequest: approveStageRequestProcedure,
		rejectStageRequest: rejectStageRequestProcedure,
		enhance: enhanceFeatureProcedure,
		// Fizzy #2048: the server picks the template for a detail-view action,
		// from the item's STORED kind. The caller sends no kind, no agent name.
		resolvePrompt: resolveStoryPromptProcedure,
		updateWithContext: updateWithContextProcedure,
		// Flip kind (BUG ↔ FEATURE) via the kebab convert-type action. Fizzy
		// #2048: this now also starts a rewrite of the body through the new
		// type's template, whose state is polled through `regenerationStatus`.
		convertKind: convertStoryKindProcedure,
		regenerationStatus: getStoryRegenerationStatusProcedure,
		// F-171: re-runs bug_reanalysis prompt; clears or re-affirms needsMoreInfo
		reevaluateBug: reevaluateBugProcedure,
		// Pre-investigation of one work item against the project's code and
		// context; its findings are stored on the item.
		preInvestigate: preInvestigateStoryProcedure,
		getPreInvestigation: getStoryPreInvestigationProcedure,
		// Type-switch reformat: re-runs the proposed body through the target
		// kind's structure prompt when a reviewer flips a proposal Bug ↔ Feature.
		reformatProposalBody: reformatProposalBodyProcedure,
		// Create-vs-Enrich review: merges a proposed action item into a chosen
		// target ticket so the row can diff the real before/after when the
		// reviewer re-targets the enrichment. Persists nothing.
		previewEnrichment: previewEnrichmentProcedure,
		checkPmSyncConflicts: checkPmSyncConflictsProcedure,
		dismissPmSyncConflict: dismissPmSyncConflictProcedure,
		dismissPmSyncFailure: dismissPmSyncFailureProcedure,
		dismissPmSyncFailureBatch: dismissPmSyncFailureBatchProcedure,
		retryPmSync: retryPmSyncProcedure,
		linkPmItem: linkStoryPmItemProcedure,
		retryPmSyncBatch: retryPmSyncBatchProcedure,

		// Delivery tracks (inverted-loop Slice 2)
		setDeliveryTrack: setDeliveryTrackProcedure,
		classifyTracks: classifyTracksProcedure,
		classificationProgress: classificationProgressProcedure,

		// Estimate roll-up (inverted-loop Slice 7)
		setEstimate: setEstimateProcedure,
		exportScopeEstimate: exportScopeEstimateProcedure,

		// Media operations (pasted/dropped images in story descriptions) —
		// flattened to avoid 4-level nesting which causes oRPC RPCLink to
		// use dot-separated paths (404). Mirrors documents.* shape.
		createMediaUploadUrl: createStoryMediaUploadUrlProcedure,
		resolveMediaUrls: resolveStoryMediaUrlsProcedure,
		resolveMediaForAgent: resolveStoryMediaForAgentProcedure,

		// First-class file attachments (#1702 Part 1) — FLAT, mirroring the media
		// block above (4-level nesting would 404 via RPCLink dot-paths).
		createAttachmentUploadUrl: createAttachmentUploadUrlProcedure,
		resolveAttachmentContextForAgent:
			resolveStoryAttachmentContextForAgentProcedure,
		createAttachment: createAttachmentProcedure,
		listAttachments: listAttachmentsProcedure,
		promoteAttachment: promoteAttachmentProcedure,
		removeAttachment: removeAttachmentProcedure,
		setAttachmentDesignation: setAttachmentDesignationProcedure,

		// PM Tool Sync operations
		sync: syncStoryProcedure,
		syncBulk: syncStoriesBulkProcedure,
		syncProgress: syncProgressProcedure,
		cancelSync: cancelSyncProcedure,
		importFromPM: importFromPMProcedure,
		resolveConflict: resolveConflictProcedure,
		proposeAiMerge: proposeAiMergeProcedure,
		listPMTickets: listPMTicketsProcedure,
		pmCapabilities: getPMCapabilitiesProcedure,
		testPMSync: testPMSyncProcedure,
		listProjectTeams: listProjectTeamsProcedure,
		listProjectWorkItemTypes: listProjectWorkItemTypesProcedure,
		getTeamFieldValues: getTeamFieldValuesProcedure,

		// Status (Kanban columns) operations
		statuses: {
			list: listStoryStatusesProcedure,
			create: createStoryStatusProcedure,
			update: updateStoryStatusProcedure,
			delete: deleteStoryStatusProcedure,
			reorder: reorderStoryStatusesProcedure,
		},

		// Version operations
		versions: {
			list: listFeatureVersionsProcedure,
			restore: restoreFeatureVersionProcedure,
		},

		comments: {
			list: listStoryCommentsProcedure,
			create: createStoryCommentProcedure,
		},

		// Feature Maturation V2 — three-tab editor (TG3 non-gated backend).
		// Decision Log and working-notes writes are PM-sync isolated (§7.7).
		// Maturation runs sync the integrated Clean Spec.
		maturation: {
			getEditorState: getEditorStateProcedure,
			listDecisionLog: listDecisionLogProcedure,
			appendDecisionEntry: appendDecisionEntryProcedure,
			answerQuestion: answerQuestionProcedure,
			amendAnswer: amendAnswerProcedure,
			ensureSeeded: ensureSeededProcedure,
			setWorkingNotes: setWorkingNotesProcedure,
			summarizeChanges: summarizeChangesProcedure,
			recordChangeNote: recordChangeNoteProcedure,
			restoreQuestion: restoreQuestionProcedure,
			searchAssignableMembers: searchAssignableMembersProcedure,
			setQuestionAssignees: setQuestionAssigneesProcedure,
			setAutoProposeAnswers: setAutoProposeAnswersProcedure,
			generateQaAnalysis: generateQaAnalysisProcedure,
			qaAnalysisVersions: listQaAnalysisVersionsProcedure,
			evaluateAiReadiness: evaluateAiReadinessProcedure,
		},

		tags: {
			add: addStoryTagProcedure,
			remove: removeStoryTagProcedure,
			list: listStoryTagsProcedure,
		},

		// Work item categories (Area and custom ones) and their values.
		categories: {
			list: listStoryCategoriesProcedure,
			create: createStoryCategoryProcedure,
			rename: renameStoryCategoryProcedure,
			delete: deleteStoryCategoryProcedure,
			resolveValue: resolveStoryCategoryValueProcedure,
			addValue: addStoryCategoryValueProcedure,
			renameValue: renameStoryCategoryValueProcedure,
			addAlias: addStoryCategoryValueAliasProcedure,
			mergeValues: mergeStoryCategoryValuesProcedure,
			deleteValue: deleteStoryCategoryValueProcedure,
			setForStory: setStoryCategoryValuesProcedure,
			updateSettings: updateStoryCategorySettingsProcedure,
			setValueDescription: setStoryCategoryValueDescriptionProcedure,
			suggestInstruction: suggestStoryCategoryInstructionProcedure,
			fillForStory: fillStoryCategoriesProcedure,
			refill: refillStoryCategoriesProcedure,
			refillStatus: getStoryCategoryRefillProcedure,
		},

		// Task operations
		tasks: {
			create: createTaskProcedure,
			update: updateTaskProcedure,
			delete: deleteTaskProcedure,
			toggle: toggleTaskProcedure,
			comments: {
				list: listTaskCommentsProcedure,
				create: createTaskCommentProcedure,
			},
		},
	},

	// Diagram operations
	diagrams: {
		list: listDiagramsProcedure,
		get: getDiagramProcedure,
		create: createDiagramProcedure,
		createFromChat: createFromChatProcedure,
		update: updateDiagramProcedure,
		delete: deleteDiagramProcedure,
	},

	// Coding Instructions (project instruction snapshots)
	instructions: {
		begin: beginSnapshotProcedure,
		// A new version seeded from an existing READY one: the changed paths
		// are uploaded, the rest inherited. `createUploadUrls` and `finalize`
		// then run unchanged over the staged rows it returns.
		derive: deriveSnapshotProcedure,
		// A new version holding the organization template's published files
		// this project does not have yet, and whether there is one to add.
		applyTemplate: applyTemplateProcedure,
		templateStatus: templateStatusProcedure,
		// "Commit to <branch>" on a repository-backed project (Fizzy #2878
		// §10): the change is validated and scanned, then pushed as one commit.
		commitChange: commitChangeProcedure,
		getGitOperation: getGitInstructionOperationProcedure,
		submitGitChange: submitGitInstructionChangeProcedure,
		// Undo one commit of the synced branch with a revert commit.
		revertCommit: revertCommitProcedure,
		createUploadUrls: createUploadUrlsProcedure,
		finalize: finalizeSnapshotProcedure,
		list: listSnapshotsProcedure,
		get: getSnapshotProcedure,
		getPublished: getPublishedSnapshotProcedure,
		// What a coding-tool plugin leaves out of the published files.
		getPluginReport: getPluginReportProcedure,
		listFiles: listFilesProcedure,
		getFile: getFileProcedure,
		// Path-level diff of two versions. Bodies stay behind `getFile`, which
		// the tab calls per expanded row.
		compare: compareSnapshotsProcedure,
		// What changed since the caller last looked, and the marker it reads.
		getDigest: getInstructionsDigestProcedure,
		markSeen: markInstructionsSeenProcedure,
		publish: publishSnapshotProcedure,
		delete: deleteSnapshotProcedure,
		// Every version at once, the published one included: start over.
		removeAll: removeAllInstructionsProcedure,
		removeAllPreview: removeAllInstructionsPreviewProcedure,
		createDownloadUrl: createDownloadUrlProcedure,
		getSettings: getInstructionSettingsProcedure,
		// The plugin's name in coding tools (specs/2026-10-21).
		getPluginName: getInstructionPluginNameProcedure,
		// Named sets of instructions, each for chosen code repositories
		// (spec 2026-11-11).
		listSets: listInstructionSetsProcedure,
		createSet: createInstructionSetProcedure,
		updateSet: updateInstructionSetProcedure,
		deleteSet: deleteInstructionSetProcedure,
		// Rules health and AI review (specs/2026-10-21 §5.8).
		rulesHealth: instructionRulesHealthProcedure,
		reviewRules: reviewInstructionRulesProcedure,
		// The review as concrete file edits; nothing is written until they
		// are submitted through the ordinary change path.
		suggestRuleEdits: suggestInstructionRuleEditsProcedure,
		setPluginName: setInstructionPluginNameProcedure,
		updateSettings: updateInstructionSettingsProcedure,
		// Members' read access to the instructions repository, so they can
		// install the plugin (spec 2026-11-04 §4.4, on request).
		memberAccess: {
			list: listInstructionsMemberAccessProcedure,
			grant: grantInstructionsMemberAccessProcedure,
			revoke: revokeInstructionsMemberAccessProcedure,
		},
		proposals: {
			list: listInstructionProposalsProcedure,
			get: getInstructionProposalProcedure,
			file: getInstructionProposalFileProcedure,
			approve: approveInstructionProposalProcedure,
			reject: rejectInstructionProposalProcedure,
			cancel: cancelInstructionProposalProcedure,
			// The proposer's rebase of a stale upload-mode proposal.
			rebase: rebaseInstructionProposalProcedure,
			// A REPOSITORY proposal's pull request (Fizzy #2563 spec §12).
			getPullRequestStatus: getInstructionProposalPullRequestProcedure,
			refreshPullRequest: refreshInstructionProposalPullRequestProcedure,
			// The member's proposal branch (Fizzy #2738 spec §10).
			myBranch: getMyProposalBranchProcedure,
			myBranchFile: getMyProposalBranchFileProcedure,
			// One file on the caller's branch back to its published version.
			restoreMyBranchFile: restoreMyBranchFileProcedure,
			// Every member's tracked branch, for a reviewer (spec §10
			// "Reviewers see every member's branches read-only") —
			// independent of the proposal list's own pagination.
			branches: getProposalBranchesForReviewerProcedure,
			refreshBranch: refreshProposalBranchProcedure,
			closeBranch: closeProposalBranchProcedure,
			startOverBranch: startOverProposalBranchProcedure,
			retryBranch: retryProposalBranchProcedure,
			stopTrackingBranch: stopTrackingProposalBranchProcedure,
			retryConflict: retryProposalConflictProcedure,
			proposeAgain: proposeAgainProcedure,
		},
		// Direct, commit-pinned repository reads. Configuration remains under
		// `repositorySync` while old setup and migration records are supported.
		repository: {
			getState: getDirectInstructionRepositoryStateProcedure,
			listFiles: listDirectInstructionRepositoryFilesProcedure,
			readFiles: readDirectInstructionRepositoryFilesProcedure,
			getFile: getDirectInstructionRepositoryFileProcedure,
			previewFileRestore: previewInstructionFileRestoreProcedure,
			restoreFile: restoreInstructionFileProcedure,
			listCommits: listDirectInstructionRepositoryCommitsProcedure,
			getCommitParent:
				getDirectInstructionRepositoryCommitParentProcedure,
			listPullRequests:
				listDirectInstructionRepositoryPullRequestsProcedure,
		},
		// Repository as the source of truth (design 2026-09-23 §5.1).
		repositorySync: {
			get: getRepositorySyncProcedure,
			listRuns: listRepositorySyncRunsProcedure,
			// The configure dialog's folder browser (Fizzy #2725).
			listTree: listInstructionRepositoryTreeProcedure,
			// The synced branch's history, a commit diff and one file at a
			// commit (Fizzy #2878 §10).
			listCommits: listInstructionRepositoryCommitsProcedure,
			compareCommits: compareInstructionRepositoryCommitsProcedure,
			readCommitFile: readInstructionRepositoryCommitFileProcedure,
			// The folder's .fabricignore rules, for the browser's
			// exclusions (Fizzy #2726).
			readIgnoreFile: readInstructionRepositoryIgnoreFileProcedure,
			configure: configureRepositorySyncProcedure,
			syncNow: syncRepositoryNowProcedure,
			disable: disableRepositorySyncProcedure,
			// "Move these instructions into a repository" (Fizzy #2878 §9):
			// start, read, cancel and retry the move of an upload-backed
			// project's published tree into a repository folder.
			migrate: migrateRepositorySyncProcedure,
			getMigration: getRepositoryMigrationProcedure,
			cancelMigration: cancelRepositoryMigrationProcedure,
			retryMigration: retryRepositoryMigrationProcedure,
			// "Move AI files out of the code repository" (specs/2026-10-21
			// §5.2): Fabric creates an instructions repository, moves the
			// files there and opens a cleanup pull request.
			previewConsolidation: previewConsolidationProcedure,
			startConsolidation: startConsolidationProcedure,
			getConsolidation: getConsolidationProcedure,
			retryConsolidation: retryConsolidationProcedure,
			syncConsolidation: syncConsolidationProcedure,
			// Its cleanup pull request: live state, and a merge from Fabric
			// after the person confirms.
			getConsolidationCleanupPullRequest:
				getConsolidationCleanupPullRequestProcedure,
			mergeConsolidationCleanupPullRequest:
				mergeConsolidationCleanupPullRequestProcedure,
			// "Let read-only members propose changes as pull requests"
			// (Fizzy #2563 Decision 4): never bumps the generation.
			updateProposalSettings:
				updateRepositorySyncProposalSettingsProcedure,
		},
	},

	decisionReplay: {
		getSummary: getDecisionReplaySummaryProcedure,
		listNeedsReview: listNeedsReviewProcedure,
		getProposalTimeline: getProposalTimelineProcedure,
		getEmbedToken: getEmbedTokenProcedure,
	},

	// AI usage reporting (per-project cost attribution)
	usage: {
		getSummary: getUsageSummaryProcedure,
		getBreakdown: getUsageBreakdownProcedure,
		getTimeSeries: getUsageTimeSeriesProcedure,
		listRecent: listRecentUsageProcedure,
		getConfiguredModels: getConfiguredModelsProcedure,
	},

	// PM State Changes (ADO state polling review)
	pmStateChanges: {
		list: listPendingStateChangesProcedure,
		count: countPendingStateChangesProcedure,
		review: reviewPendingStateChangeProcedure,
		bulkReview: bulkReviewPendingStateChangesProcedure,
		resolveContentDrift: resolveContentDriftProcedure,
		suggestTerminalStatuses: suggestTerminalStatusesProcedure,
	},

	// PM Sync audit log (Sync History tab — read-only)
	pmSyncLog: {
		list: listPmSyncLogProcedure,
	},

	// PM custom field read-mapping — enumerate a project's PM
	// fields and preview a real ticket's values so an admin can pick + order the
	// fields aggregated into Fabric content.
	pm: {
		enumerateFields: enumerateFieldsProcedure,
		previewTicketFields: previewTicketFieldsProcedure,
		suggestFieldMapping: suggestFieldMappingProcedure,
		composeFieldPreview: composeFieldPreviewProcedure,
	},

	// Unified Review Center (live actionable inbox — conflicts/failures/pull-drift)
	reviewCenter: {
		items: getReviewCenterItemsProcedure,
		count: getReviewCenterCountProcedure,
	},

	// Code Indexing (GitHub push webhook for auto-reindex)
	codeIndexing: {
		githubWebhook: githubPushWebhookProcedure,
	},

	// Glossy Version Export editions (Fizzy #2589): read an edition, run
	// Align-first detection, start a build, and regenerate or review one
	// visual. Every procedure is gated on the rollout flag (NOT_FOUND when
	// off); writes need edit access.
	glossy: {
		get: getGlossyEditionProcedure,
		detect: detectGlossyOpportunitiesProcedure,
		build: buildGlossyEditionProcedure,
		regenerateVisual: regenerateGlossyVisualProcedure,
		reviewVisual: reviewGlossyVisualProcedure,
	},

	// Glossy Version Export: the party an edition is prepared for (Fizzy
	// #2589). A fetch or an upload yields a token; `update` confirms it
	// against the version the editor read (KTD23).
	recipientBrand: {
		get: getRecipientBrandProcedure,
		update: updateRecipientBrandProcedure,
		fetch: fetchRecipientBrandProcedure,
		createLogoUploadUrl: createRecipientLogoUploadUrlProcedure,
		// Fizzy #2946: apply one field of a website fetch's suggestion,
		// copied server-side from the attempt the editor saw.
		confirmSuggestion: confirmRecipientSuggestionProcedure,
		requestFetch: requestRecipientBrandFetchProcedure,
	},

	// Proposal artifact (Fizzy #2801): a Proposal's Internal Analysis and
	// its Style. Gated on the rollout flag for the project's owning
	// organization (NOT_FOUND when off), and organization members only: a
	// project guest is refused whatever their project role. Answering a
	// finding, clearing an answer and re-running the analysis also need edit
	// rights. The exceptions are the client document's own surfaces, which a
	// project guest may use (Fizzy #2946): `getThemeTokens` carries its look,
	// never the Style's direction or the Brand kit's guidance, and `export`
	// and `exportStatus` print it to PDF or Word through the same guest-safe
	// brand. They are not behind the gate middleware: a document the gate
	// does not cover answers a code that sends the download menu to the
	// export every other document uses.
	proposalArtifact: {
		getAnalysis: getProposalAnalysisProcedure,
		respondToFinding: respondToFindingProcedure,
		clearFindingResponse: clearFindingResponseProcedure,
		rerunAnalysis: rerunProposalAnalysisProcedure,
		getStyle: getProposalStyleProcedure,
		updateStyle: updateProposalStyleProcedure,
		getThemeTokens: getProposalThemeTokensProcedure,
		// Fizzy #2946: an uploaded Brand kit font for the live page, under the
		// same guest-safe gate as the tokens; and, for members, where each
		// brand value comes from.
		getThemeFont: getProposalThemeFontProcedure,
		getBrandSources: getProposalBrandSourcesProcedure,
		export: exportProposalProcedure,
		exportStatus: getProposalExportStatusProcedure,
		// Fizzy #2946: the generated diagrams' ids, hashes, kind and origin
		// (never their specs) under the same guest-safe gate as the tokens;
		// and Edit with instructions, which also needs edit rights and is
		// open to a project guest who holds them, as chat is.
		listVisualSpecs: listProposalVisualSpecsProcedure,
		editVisual: editProposalVisualProcedure,
		// Fizzy #2946: apply a finding's recommendation to its section and
		// return the candidate; members of the owning organization with edit
		// rights only, since findings are internal.
		reviseSection: reviseProposalSectionProcedure,
	},

	// @mentions autocomplete search
	searchCodeFiles: searchCodeFilesProcedure,
	searchStories: searchStoriesProcedure,
};
