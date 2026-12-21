/**
 * @fabricorg/sdk — TypeScript SDK for the Fabric AI platform
 *
 * @example
 * ```ts
 * import { createFabric } from '@fabricorg/sdk';
 *
 * const fabric = createFabric({
 *   apiKey: process.env.FABRIC_API_KEY,
 *   org: 'acme',                           // default context for every call
 * });
 *
 * const me      = await fabric.auth.whoami();
 * const project = await fabric.projects.list();
 *
 * // Bound clones — context is implicit from here on.
 * const proj = fabric.withProject('proj_123');
 * await proj.features.create({ title: 'Add SSO', priority: 'P1_HIGH' });
 * ```
 */

import { type FabricClientOptions, FabricHttpClient } from "./client.js";
import { AgentRunsResource } from "./resources/agent-runs.js";
import { AgentsResource } from "./resources/agents.js";
import { ApprovalsResource } from "./resources/approvals.js";
import { AuthResource } from "./resources/auth.js";
import { ChannelsResource } from "./resources/channels.js";
import { ChatsResource } from "./resources/chats.js";
import { ContextQualityResource } from "./resources/context-quality.js";
import { ContextsResource } from "./resources/contexts.js";
import { FramesResource } from "./resources/frames.js";
import { InstructionsResource } from "./resources/instructions.js";
import {
	createIntegrationsResource,
	type IntegrationsResource,
} from "./resources/integrations.js";
import { KnowledgeResource } from "./resources/knowledge.js";
import { McpResource } from "./resources/mcp.js";
import { MemoryResource } from "./resources/memory.js";
import { OrgsResource } from "./resources/orgs.js";
import { ProjectsResource } from "./resources/projects.js";
import { PromptsResource } from "./resources/prompts.js";
import { PrototypesResource } from "./resources/prototypes.js";
import { PublishingResource } from "./resources/publishing.js";
import { ReportsResource } from "./resources/reports.js";
import { SkillsResource } from "./resources/skills.js";
import { TimeTrackingResource } from "./resources/time-tracking.js";
import { WorkflowsResource } from "./resources/workflows.js";
import { WorkspacesResource } from "./resources/workspaces.js";

export {
	PUBLISHING_READ_ACTIONS,
	PUBLISHING_WRITE_ACTIONS,
	type PublishingAsset,
	type PublishingReadAction,
	type PublishingReadResults,
	PublishingResource,
	type PublishingWriteAction,
	type PublishingWriteResults,
	type WalkthroughStatus,
} from "./resources/publishing.js";

/**
 * Create a new Fabric client. Recommended entry point.
 *
 * Equivalent to `new FabricClient(options)`; `createFabric` is the documented
 * default because it composes naturally with `withOrg` / `withProject` /
 * `withPersonal` returning bound clones.
 */
export function createFabric(options: FabricClientOptions = {}): FabricClient {
	return new FabricClient(options);
}

export class FabricClient {
	readonly auth: AuthResource;
	readonly orgs: OrgsResource;
	readonly projects: ProjectsResource;
	readonly workflows: WorkflowsResource;
	readonly prompts: PromptsResource;
	readonly publishing: PublishingResource;
	readonly agents: AgentsResource;
	readonly agentRuns: AgentRunsResource;
	readonly skills: SkillsResource;
	readonly mcp: McpResource;
	readonly frames: FramesResource;
	readonly prototypes: PrototypesResource;
	readonly instructions: InstructionsResource;
	readonly contexts: ContextsResource;
	readonly contextQuality: ContextQualityResource;
	readonly memory: MemoryResource;
	readonly workspaces: WorkspacesResource;
	readonly chats: ChatsResource;
	readonly timeTracking: TimeTrackingResource;
	readonly reports: ReportsResource;
	readonly integrations: IntegrationsResource;
	readonly channels: ChannelsResource;
	readonly approvals: ApprovalsResource;
	readonly knowledge: KnowledgeResource;

	/** Default project ID applied to project-scoped resources when not passed per-call. */
	readonly defaultProject: string | undefined;

	private readonly http: FabricHttpClient;

	constructor(optionsOrHttp: FabricClientOptions | FabricHttpClient = {}) {
		// Internal overload: an existing FabricHttpClient is used as-is so the
		// bound-clone helpers (withOrg / withProject / withPersonal) avoid
		// rebuilding from raw options.
		this.http =
			optionsOrHttp instanceof FabricHttpClient
				? optionsOrHttp
				: new FabricHttpClient(optionsOrHttp);
		this.defaultProject = this.http.defaults.project;

		this.auth = new AuthResource(this.http);
		this.orgs = new OrgsResource(this.http);
		this.projects = new ProjectsResource(this.http);
		this.workflows = new WorkflowsResource(this.http);
		this.prompts = new PromptsResource(this.http);
		this.publishing = new PublishingResource(this.http);
		this.agents = new AgentsResource(this.http);
		this.agentRuns = new AgentRunsResource(this.http);
		this.skills = new SkillsResource(this.http);
		this.mcp = new McpResource(this.http);
		this.frames = new FramesResource(this.http);
		this.prototypes = new PrototypesResource(this.http);
		this.instructions = new InstructionsResource(this.http);
		this.contexts = new ContextsResource(this.http);
		this.contextQuality = new ContextQualityResource(this.http);
		this.memory = new MemoryResource(this.http);
		this.workspaces = new WorkspacesResource(this.http);
		this.chats = new ChatsResource(this.http);
		this.timeTracking = new TimeTrackingResource(this.http);
		this.reports = new ReportsResource(this.http);
		this.integrations = createIntegrationsResource(this.http);
		this.channels = new ChannelsResource(this.http);
		this.approvals = new ApprovalsResource(this.http);
		this.knowledge = new KnowledgeResource(this.http);
	}

	/** Returns a new client bound to the given org slug. Original is untouched. */
	withOrg(slug: string): FabricClient {
		return new FabricClient(this.http.withDefaults({ org: slug }));
	}

	/** Returns a new client bound to personal context. */
	withPersonal(): FabricClient {
		return new FabricClient(this.http.withDefaults({ personal: true }));
	}

	/** Returns a new client with a default project ID applied where resources accept one. */
	withProject(projectId: string): FabricClient {
		return new FabricClient(this.http.withDefaults({ project: projectId }));
	}

	/**
	 * Returns a new client that sends NO tenant context of its own.
	 *
	 * The constructor picks up `FABRIC_ORG` and `FABRIC_PERSONAL` from the
	 * environment, and every request then carries that context unless the call
	 * names one. For a PROJECT-AUTHORITATIVE surface that is wrong: the
	 * project decides which organization it is in, and an ambient default that
	 * happens to name another one turns a valid request into a refusal. The
	 * clearest case is an invited guest, whose own default organization is
	 * never the one hosting the project they were invited to.
	 */
	withoutContext(): FabricClient {
		return new FabricClient(
			this.http.withDefaults({ org: undefined, personal: undefined }),
		);
	}
}

export {
	PLUGIN_LEFT_OUT_REASONS,
	type PluginEntry,
	type PluginLeftOutReason,
	type PluginPlan,
	type PluginTool,
	planPluginFiles,
	pluginPathFor,
	projectRulePathFor,
} from "./plugin-mapping.js";
export type {
	AgentRunCancelResult,
	AgentRunHistory,
	AgentRunHistoryOptions,
	AgentRunList,
	AgentRunOptions,
	AgentRunScheduleInput,
	AgentRunScheduleState,
} from "./resources/agent-runs.js";
export type {
	ExecuteAgentOptions,
	InvokeAgentInstanceOptions,
	InvokeAgentOptions,
	ListAgentsOptions,
} from "./resources/agents.js";
export type {
	ApprovalRunResult,
	ListApprovalsOptions,
	PendingApproval,
} from "./resources/approvals.js";
export type { CreateKeyOptions } from "./resources/auth.js";
export type {
	ChannelInfo,
	SendChannelMessageInput,
	SendChannelMessageResult,
} from "./resources/channels.js";
export type {
	CreateChatOptions,
	ListChatsOptions,
	SendMessageOptions,
	SendMessageResult,
	UpdateChatOptions,
} from "./resources/chats.js";
export type {
	AgentResultCheck,
	AgentResultCheckInput,
	AgentResultSnapshot,
	ContextQualityCheckId,
	ContextQualityCleanupStatus,
	ContextQualityCreateRunInput,
	ContextQualityEvaluationInput,
	ContextQualityOptions,
	ContextQualityRecordedCase,
	ContextQualityReport,
	ContextQualityResult,
	ContextQualityRunCapabilities,
	ContextQualityRunComparison,
	ContextQualityRunList,
	ContextQualityRunListOptions,
	ContextQualityRunResponse,
	ContextQualityRunStatus,
	ContextQualitySavedRun,
	ContextQualitySourceSnapshot,
} from "./resources/context-quality.js";
export {
	type ContextManifest,
	type ContextManifestOptions,
	type ContextManifestSource,
	type ContextSelectionInput,
	type ContextSelectionReference,
	type CrossProjectDraftInput,
	type CrossProjectDraftResult,
	type CrossProjectDraftSourcePage,
	type DashboardDraftKind,
	type DashboardPilotResult,
	type DeletedSyncedContextFileResult,
	type DeleteSyncedContextFileInput,
	FabricContextConflictError,
	type LinkedWorkspaceDocumentContent,
	type LinkWorkspaceDocumentInput,
	type MissingSyncedContextFilesResult,
	type ProjectWorkspaceDocumentLink,
	type ProjectWorkspaceDocumentLinksPage,
	type ResetSyncedContextFilesOptions,
	type ResetSyncedContextFilesResult,
	type SelectedContextPacket,
	type SelectedContextSource,
	type SyncedContextFileConflict,
	type SyncedContextFileCurrentVersion,
	type SyncedContextFileMoveNotApplied,
	type SyncedContextFileMoveNotAppliedReason,
	type SyncedContextFileResult,
	type UpsertSyncedContextFileInput,
	type UpsertSyncedContextFileOptions,
} from "./resources/contexts.js";
export type { ListFramesOptions } from "./resources/frames.js";
export type {
	DirectInstructionRepositoryFilesRead,
	ReadDirectInstructionRepositoryFilesInput,
} from "./resources/instruction-repository-files.js";
export type {
	AiFilesCleanupPullRequest,
	AiFilesPlan,
	AiFilesPlanFile,
	AiFilesProjectOptions,
	AiFilesRun,
	AiFilesSync,
	CreateInstructionDownloadOptions,
	CreateInstructionFileDownloadsInput,
	DirectInstructionRepositoryAvailability,
	DirectInstructionRepositoryFile,
	DirectInstructionRepositoryFileRead,
	DirectInstructionRepositoryFiles,
	DirectInstructionRepositoryState,
	GetDirectInstructionRepositoryFileOptions,
	GetDirectInstructionRepositoryFilesOptions,
	GetDirectInstructionRepositoryStateOptions,
	GetOpenProposalsOptions,
	GetProposalPullRequestOptions,
	GetPublishedInstructionsOptions,
	InstructionChange,
	InstructionChangeNote,
	InstructionChanges,
	InstructionCheckoutMatch,
	InstructionDownload,
	InstructionFileDownload,
	InstructionFileDownloads,
	InstructionFileKind,
	InstructionManifestEntry,
	InstructionRepositoryProvider,
	InstructionSnapshotStatus,
	InstructionSourceOfTruth,
	InstructionVersionFileDownloads,
	OpenInstructionProposal,
	OpenInstructionProposalChange,
	ProposalAppend,
	ProposalBranch,
	ProposalBranchState,
	ProposalPullRequest,
	ProposalPullRequestFailure,
	ProposalPullRequestState,
	ProposalPullRequestStatus,
	PublishedInstructionRepository,
	PublishedInstructionRepositorySync,
	PublishedInstructionSnapshot,
	PublishedInstructionSource,
	PublishedInstructionSyncRun,
	PublishedInstructions,
	ResolvedInstructionCheckouts,
	StartAiFilesInput,
	StartedAiFiles,
	SubmitInstructionChangeOptions,
	SubmitInstructionProposalOptions,
	SubmittedInstructionChange,
} from "./resources/instructions.js";
export type {
	FabricIntegrations,
	GenericIntegrationClient,
	IntegrationConnection,
	IntegrationsResource,
} from "./resources/integrations.js";
export type {
	KnowledgeArtifactTypeInfo,
	KnowledgeArtifactTypes,
	KnowledgeChunk,
	KnowledgeScope,
	KnowledgeSearchOptions,
} from "./resources/knowledge.js";
export type { ListMcpOptions } from "./resources/mcp.js";
export type {
	GetMemoryFolderFileOptions,
	ListMemoryFolderFilesOptions,
	MemoryFolderFile,
	MemoryFolderFileContent,
	MemoryFolderFiles,
	MemoryUploadUrls,
	MemoryWriteEntry,
	MemoryWriteMode,
	MemoryWriteOutcome,
	MemoryWritePathVerdict,
	MemoryWriteReceipt,
	MemoryWriteRefusalData,
	MemoryWriteStatus,
	MemoryWriteTarget,
	MemoryWriteTargets,
	SubmitMemoryWriteInput,
	SubmittedMemoryWrite,
} from "./resources/memory.js";
export {
	type CreateDocumentOptions,
	type CreateFeatureOptions,
	type CreateProjectOptions,
	type DismissImplementationCandidateOptions,
	DOCUMENT_ERROR_CODES,
	type FabricDocumentErrorCode,
	type FabricDocumentStatus,
	type FabricDocumentType,
	type FabricDocumentWriteStatus,
	type ImplementationCandidate,
	type InstructionSet,
	type ListDocumentsOptions,
	type ListFeaturesOptions,
	type ListProjectsOptions,
	type ProjectCodeRepository,
	type ProjectSettingsSearchResult,
	type UpdateDocumentOptions,
	type UpdateFeatureOptions,
	type UpdateProjectOptions,
} from "./resources/projects.js";
export type {
	ClearPromptOverridesOptions,
	ClearPromptOverridesResult,
	CreatePromptOptions,
	ListPromptsOptions,
	SetSystemPromptEnforcementOptions,
	SystemPromptEnforcementBinding,
	SystemPromptEnforcementResult,
	UpdatePromptOptions,
} from "./resources/prompts.js";
export type { GeneratePrototypeInput } from "./resources/prototypes.js";
export type {
	ListReportExecutionsOptions,
	ListReportTemplatesOptions,
} from "./resources/reports.js";
export type { ListSkillsOptions } from "./resources/skills.js";
export type {
	TimeReportFilters,
	TimeReportSelection,
} from "./resources/time-reports.js";
export type {
	FabricExecutionStatus,
	ListExecutionsOptions,
	ListWorkflowsOptions,
	TriggerOptions,
} from "./resources/workflows.js";
export type {
	ListWorkspaceDocumentsOptions,
	ListWorkspacesOptions,
	QueryWorkspaceOptions,
	ReadWorkspaceDocumentOptions,
	WorkspaceDocumentContentPage,
	WorkspaceDocumentListPage,
	WorkspaceQueryHit,
} from "./resources/workspaces.js";
// Re-export types for consumers
export type {
	FabricAgent,
	FabricAgentExecution,
	FabricAgentInstanceExecution,
	FabricAgentInstanceInvocation,
	FabricApiKey,
	FabricApiKeyCreated,
	FabricCategory,
	FabricCategoryFillResult,
	FabricCategoryInstructionSuggestion,
	FabricCategoryRefillJob,
	FabricCategorySettingsUpdate,
	FabricCategoryValue,
	FabricCategoryValueRef,
	FabricChangeInvestigation,
	FabricChat,
	FabricClientOptions,
	FabricContext,
	FabricDocument,
	FabricDocumentSummary,
	FabricExecution,
	FabricFeature,
	FabricFrame,
	FabricInvestigationEvidence,
	FabricMcpConfig,
	FabricMcpConfigDetail,
	FabricMcpServer,
	FabricOrg,
	FabricProject,
	FabricPrompt,
	FabricProposalInvestigation,
	FabricPrototypeRun,
	FabricPrototypeRunStart,
	FabricPrototypeRunStatus,
	FabricReportExecution,
	FabricReportTemplate,
	FabricRetryOptions,
	FabricSkill,
	FabricTask,
	FabricTelemetryEvent,
	FabricUser,
	FabricWorkflow,
	FabricWorkItemKind,
	FabricWorkspace,
	FabricWorkspaceDetail,
	ListOptions,
	OrgContext,
	PersonalContext,
	WhoamiResult,
} from "./types.js";
export {
	FabricAuthError,
	FabricError,
	FabricForbiddenError,
	FabricNotFoundError,
} from "./types.js";
