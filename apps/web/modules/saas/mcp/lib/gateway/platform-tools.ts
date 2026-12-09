/**
 * Fabric MCP Gateway - Platform Tool Definitions & Handlers
 *
 * Exposes all Fabric platform capabilities as MCP tools:
 * - Identity & organization management
 * - Projects (list, get, create, update, delete)
 * - Documents (list, get, create, update)
 * - Document workspaces & RAG queries (the `*_workspace` tools)
 * - Frames (pages on a project's Artifacts tab and organization Pages;
 *   see ./tools/frame-tools)
 * - Workflows (see ./tools/workflow-tools)
 * - AI Chats
 * - Connected MCP servers (list)
 *
 * All tools enforce multi-tenant isolation via the gateway session.
 */

import { createHash } from "node:crypto";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
// Leaf module: zod and constants, no database.
import { INPUT_BOUNDS } from "@repo/api/lib/zod-bounds";
// The audit row for a context metadata edit, shared with the oRPC procedure
// that makes the same edit so the two surfaces write identical rows. Also a
// pure leaf: its only `@repo/database` import is type-only.
import { buildContextMetadataAuditEvent } from "@repo/api/modules/projects/lib/context-metadata-audit";
import { instructionChangeBaseSchema } from "@repo/api/modules/projects/procedures/instructions/change-base";
import { PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH } from "@repo/config/project-settings";
// Type-only: erased at compile time, so this does not pull `@repo/database`
// (and Prisma) into module scope the way a value import would. The runtime
// binding is always the dynamic `await import("@repo/database")` used inside
// each handler.
import type {
	getPublishedInstructionSnapshot as GetPublishedInstructionSnapshotFn,
	PublishedInstructionRepositoryConfig,
	PublishedInstructionSource as PublishedInstructionSourceType,
} from "@repo/database";
// How a context row reads to an agent — title, provider, why it has no text —
// shared with the chat engines' live source reads and the export's
// skip-reason taxonomy (Fizzy #2228, #2578). The last time this repo kept two
// copies of one explanation, only one of them got fixed. A deep import of a
// pure leaf — no I/O, no Prisma — so the database barrel stays out of module
// scope.
import {
	resolveContextProvider,
	resolveContextTitle,
	resolveContextUnavailableReason,
} from "@repo/database/src/project-context-presentation";
// A value import, deliberately: the ROOT entry of `@repo/instructions` is a
// pure leaf (string and RegExp work only — no I/O, no Prisma), so it costs
// nothing at module scope, and the alternative is a second hand-written copy
// of the kind enum in this file. The package's server-only code — the export
// builder, which does reach storage and Prisma — is behind the separate
// `@repo/instructions/export` subpath and is not pulled in by this.
import {
	INSTRUCTION_FILE_KINDS,
	type InstructionFileKind,
	validateRelativePath,
} from "@repo/instructions";
import { FABRIC_CATEGORY_TOOL_DEFINITIONS } from "@repo/temporal/fabric-category-tool-definitions";
import { FABRIC_DOCS_TOOL_DEFINITIONS } from "@repo/temporal/fabric-docs-tool-definitions";
import { FABRIC_WORKSPACE_TOOL_DEFINITIONS } from "@repo/temporal/fabric-gateway-tools";
import { FABRIC_PAGE_DISCOVERY_TOOL_DEFINITIONS } from "@repo/temporal/fabric-page-discovery-tool-definitions";
import { pageMayDeclareTool } from "@repo/temporal/fabric-page-tool-definitions";
import { FABRIC_PROJECT_READ_TOOL_DEFINITIONS } from "@repo/temporal/fabric-project-read-tool-definitions";
import { FABRIC_WORKFLOW_TOOL_DEFINITIONS } from "@repo/temporal/fabric-workflow-tool-definitions";
// The body identity a document read returns and a write sends back as half
// of its base, the same value `projects.documents.get` returns.
import { contentIdentity } from "@repo/utils/content-identity";
import {
	isCreatableDocumentType,
	RETIRED_TYPE_MESSAGE,
} from "@repo/utils/document-type-catalog";
import {
	DOCUMENT_STATUS_GENERATION_OWNED,
	generationOwnedStatusMessage,
	isGenerationOwnedStatus,
	isRunGuardedDocumentType,
} from "@repo/utils/generation-run-guard";
// A pure leaf (string work only, no Node built-ins): the one helper every
// body-replacing write path runs so a Glossy visual slot survives it (KTD17).
import {
	hasVisualSlots,
	preserveVisualSlots,
} from "@repo/utils/glossy/visual-slots";
import { preserveVisualMarkers } from "@repo/utils/proposal-artifact/visual-identity";
import { createCodeRepositoriesTools } from "./code-repositories-tools";
import { createInstructionAiFilesTools } from "./instruction-ai-files-tools";
import {
	CHECKOUT_INPUT_SCHEMA,
	instructionCheckoutCheck,
	readCheckoutFacts,
} from "./instruction-checkout-check";
// Pure and dependency-free, with a byte-identical twin in the CLI, so the MCP
// report and `fabric instructions doctor --format json` share one shape.
import {
	buildChecksReport,
	CHECK_TITLES,
	type CheckEvidence,
	type CheckId,
	type CheckItem,
	type CheckoutFacts,
	type CheckStatus,
	ENVIRONMENT_VARIABLE_NAME,
	evaluateDeclaredVariables,
	INSTRUCTION_ENVIRONMENT_FILE,
	INSTRUCTION_ENVIRONMENT_MAX_BYTES,
	type InstructionCheck,
	type InstructionEnvironment,
	parseInstructionEnvironment,
	sanitizeDisplayText,
} from "./instruction-checks";
import {
	handleDirectInstructionBundle,
	handleDirectInstructionChecks,
	handleDirectInstructionFile,
	handleDirectInstructionList,
} from "./instruction-direct-tools";
import { lessonPath, renderLesson } from "./instruction-lessons";
import {
	proposeNativeInstructionChange,
	proposeNativeInstructionLesson,
} from "./instruction-native-write";
import { createInstructionSetTools } from "./instruction-set-tools";
import {
	KNOWLEDGE_SEARCH_DEFAULT_BYTES,
	KNOWLEDGE_SEARCH_MAX_BYTES,
	KNOWLEDGE_SEARCH_MIN_BYTES,
	knowledgeSearchFingerprint,
	parseKnowledgeSearchCursor,
	serializeKnowledgeSearchPage,
} from "./knowledge-search";
import { createKnowledgeTools } from "./knowledge-tools";
import { createMemoryWriteTools } from "./memory-write-tools";
import { parlumeAuditActor } from "./parlume-audit-actor";
import {
	bindToolCall,
	boundProjectId,
	pinnedProjectId,
	serviceSessionHasTool,
	sessionMayReachProject,
} from "./project-binding";
import { createProjectRagTools } from "./project-rag-tools";
import {
	type PlatformRefusalTransport,
	recordPlatformArgumentRefusal,
} from "./record-platform-argument-refusal";
import { createRulesTools } from "./rules-tools";
import {
	selectionAllowsTool,
	selectionRefusalMessage,
} from "./server-selection";
import { errorResult, jsonResult } from "./tool-results";
import {
	credentialSubject,
	scopeSatisfied,
	type ToolScope,
} from "./tool-scope";
import { createAgentResultQualityTools } from "./tools/agent-result-quality-tools";
import { createAgentRunTools } from "./tools/agent-run-tools";
import { createContextQualityTools } from "./tools/context-quality-tools";
import { createContextSelectionTools } from "./tools/context-selection-tools";
import { CROSS_PROJECT_DRAFT_TOOLS } from "./tools/cross-project-draft-tools";
import { createDashboardPilotTools } from "./tools/dashboard-pilot-tools";
import { handleSearchDocs } from "./tools/docs-search-tools";
import { createFrameTools } from "./tools/frame-tools";
import { createFrameVersionTools } from "./tools/frame-version-tools";
import { createImplementationCandidateTools } from "./tools/implementation-candidate-tools";
import { createPageTools } from "./tools/page-tools";
import { createProjectOverviewTools } from "./tools/project-overview-tools";
import { createProjectPmTools } from "./tools/project-pm-tools";
import { PROPOSAL_INVESTIGATION_TOOL_DEFINITIONS } from "./tools/proposal-investigation-tools";
import { createPrototypeTools } from "./tools/prototype-tools";
import { createPublishingTools } from "./tools/publishing-tools";
import { createReportTools } from "./tools/report-tools";
import { type PlatformToolHandler, toolFamily } from "./tools/tool-family";
import { WORKFLOW_TOOL_HANDLERS } from "./tools/workflow-tools";
import { createWorkspaceDocumentLinkTools } from "./tools/workspace-document-link-tools";
import {
	type GatewaySession,
	type GatewayToolDefinition,
	isOrganizationBoundCredential,
	type ToolCallResult,
} from "./types";

// ─── Tool Definitions ───────────────────────────────────────────────────────

// The workflow and frame tools are families: Fabric's one list of definitions
// (shared with the Orchestrator's catalogue) paired with their handlers. A
// page may declare a tool only if the table below has it, so the frame family
// asks this module's names, which exist once the table is built.
const AGENT_RUN_TOOLS = createAgentRunTools();
const CONTEXT_SELECTION_TOOLS = createContextSelectionTools(
	resolveGatewayProjectReadAccess,
);
const DASHBOARD_PILOT_TOOLS = createDashboardPilotTools(
	resolveGatewayProjectReadAccess,
);
const WORKFLOW_TOOLS = toolFamily(
	FABRIC_WORKFLOW_TOOL_DEFINITIONS,
	WORKFLOW_TOOL_HANDLERS,
);
const FRAME_TOOLS = createFrameTools((name) =>
	pageMayDeclareTool(name, PLATFORM_TOOL_NAMES),
);
const FRAME_VERSION_TOOLS = createFrameVersionTools((name) =>
	pageMayDeclareTool(name, PLATFORM_TOOL_NAMES),
);
const PAGE_TOOLS = createPageTools();
const PROJECT_PM_TOOLS = createProjectPmTools(resolveGatewayProjectReadAccess);
const IMPLEMENTATION_CANDIDATE_TOOLS = createImplementationCandidateTools(
	resolveGatewayProjectReadAccess,
	(session) => ({
		request: gatewayAuditRequest(session),
		actor: parlumeAuditActor(session) ?? {
			type:
				session.credential === "session"
					? "user"
					: session.credential === "oauth"
						? "agent"
						: "api_key",
			userId: session.userId,
		},
	}),
);
const REPORT_TOOLS = createReportTools(resolveGatewayReportProjectAccess);
const PUBLISHING_TOOLS = createPublishingTools(
	resolveGatewayProjectWriteAccessWithHost,
);
const AGENT_RESULT_QUALITY_TOOLS = createAgentResultQualityTools(
	resolveGatewayProjectReadAccess,
);
const CONTEXT_QUALITY_TOOLS = createContextQualityTools(
	resolveGatewayProjectReadAccess,
	resolveGatewayProjectWriteAccessWithHost,
);
const WORKSPACE_DOCUMENT_LINK_TOOLS = createWorkspaceDocumentLinkTools(
	resolveGatewayProjectReadAccess,
);
const PROJECT_OVERVIEW_TOOLS = createProjectOverviewTools(
	resolveGatewayProjectReadAccess,
);
const PROJECT_READ_TOOLS = toolFamily(
	FABRIC_PROJECT_READ_TOOL_DEFINITIONS,
	new Map([
		...WORKSPACE_DOCUMENT_LINK_TOOLS.readHandlers,
		...PROJECT_OVERVIEW_TOOLS,
		["fabric_list_projects", handleListProjects],
		["fabric_get_project", handleGetProject],
		["fabric_list_project_instructions", handleListProjectInstructions],
		["fabric_get_project_instruction", handleGetProjectInstruction],
		[
			"fabric_get_project_instruction_bundle",
			handleGetProjectInstructionBundle,
		],
		[
			"fabric_list_connected_servers",
			(_args, session) => handleListConnectedServers(session),
		],
	]),
);
const CATEGORY_TOOLS = toolFamily(
	FABRIC_CATEGORY_TOOL_DEFINITIONS,
	new Map([
		["fabric_list_categories", handleListCategories],
		["fabric_update_category", handleUpdateCategory],
		["fabric_resolve_category_value", handleResolveCategoryValue],
		["fabric_set_feature_categories", handleSetFeatureCategories],
		["fabric_fill_feature_categories", handleFillFeatureCategories],
		["fabric_refill_categories", handleRefillCategories],
		["fabric_get_category_refill", handleGetCategoryRefill],
	]),
);
const PROPOSAL_INVESTIGATION_TOOLS = toolFamily(
	PROPOSAL_INVESTIGATION_TOOL_DEFINITIONS,
	new Map([
		["fabric_investigate_proposal", handleInvestigateProposal],
		["fabric_get_proposal_investigation", handleGetProposalInvestigation],
		["fabric_pre_investigate_feature", handlePreInvestigateFeature],
		[
			"fabric_get_feature_pre_investigation",
			handleGetFeaturePreInvestigation,
		],
	]),
);
const PAGE_DISCOVERY_TOOLS = toolFamily(
	FABRIC_PAGE_DISCOVERY_TOOL_DEFINITIONS,
	new Map([
		[
			"fabric_list_page_tools",
			async (args, session) => {
				const { listPageTools } = await import(
					"./tools/page-tool-discovery"
				);
				return listPageTools(args, session, PLATFORM_TOOL_DEFINITIONS);
			},
		],
	]),
);
const DOCS_TOOLS = toolFamily(
	FABRIC_DOCS_TOOL_DEFINITIONS,
	new Map([["fabric_search_docs", handleSearchDocs]]),
);
const MEMORY_WRITE_TOOLS = createMemoryWriteTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const KNOWLEDGE_TOOLS = createKnowledgeTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const CODE_REPOSITORIES_TOOLS = createCodeRepositoriesTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const PROTOTYPE_TOOLS = createPrototypeTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const INSTRUCTION_SET_TOOLS = createInstructionSetTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const INSTRUCTION_AI_FILES_TOOLS = createInstructionAiFilesTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const PROJECT_RAG_TOOLS = createProjectRagTools({
	resolveGatewayProjectWriteAccessWithHost,
});
const RULES_TOOLS = createRulesTools({
	resolveGatewayProjectReadAccess,
	listInstructions: (args, session) =>
		handleListProjectInstructions(args, session),
	getInstruction: (args, session) =>
		handleGetProjectInstruction(args, session),
});

export const PLATFORM_TOOL_DEFINITIONS: GatewayToolDefinition[] = [
	...PROJECT_READ_TOOLS.definitions,
	...CATEGORY_TOOLS.definitions,
	...PROPOSAL_INVESTIGATION_TOOLS.definitions,
	...PROJECT_PM_TOOLS.definitions,
	...IMPLEMENTATION_CANDIDATE_TOOLS.definitions,
	...REPORT_TOOLS.definitions,
	...PUBLISHING_TOOLS.definitions,
	...CONTEXT_QUALITY_TOOLS.definitions,
	...AGENT_RESULT_QUALITY_TOOLS.definitions,
	...PAGE_DISCOVERY_TOOLS.definitions,
	...DOCS_TOOLS.definitions,
	// ── Identity ──
	{
		name: "fabric_get_identity",
		description:
			"Returns userId/email/role, active organizationId and memberships. Call first for session context. mode is always organization.",
		inputSchema: { type: "object", properties: {} },
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_list_organizations",
		description:
			"Lists your organizations and roles. Use an id with fabric_switch_organization.",
		inputSchema: { type: "object", properties: {} },
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_switch_organization",
		description:
			"Scopes subsequent calls to an organization you belong to.",
		inputSchema: {
			type: "object",
			properties: {
				organizationId: {
					type: "string",
					description: "From fabric_list_organizations.",
				},
			},
			required: ["organizationId"],
		},
		_gateway_source: "platform",
	},

	// ── Projects ──
	{
		name: "fabric_create_project",
		description:
			"Creates a project in the active organization and returns its id and name.",
		inputSchema: {
			type: "object",
			properties: {
				name: {
					type: "string",
				},
				description: {
					type: "string",
				},
			},
			required: ["name"],
		},
		annotations: { destructiveHint: false },
		_gateway_source: "platform",
	},
	{
		name: "fabric_update_project",
		description:
			"Updates a project's name or description; omitted fields are unchanged.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				name: { type: "string" },
				description: {
					type: "string",
				},
			},
			required: ["projectId"],
		},
		_gateway_source: "platform",
	},

	// ── Features ──
	{
		name: "fabric_list_features",
		description:
			"Lists features/bugs with kind, identifier, status, priority, size, draftingStage and task counts; id is featureId for both. Only PUBLISHED is fully specified; ready-to-start also needs the Backlog statusId from fabric_get_project_statuses.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				statusId: {
					type: "string",
					description:
						"Status column id from fabric_get_project_statuses",
				},
				// PASSIVE_ANALYSIS soft-deprecated per spec 2026-05-19-remove-passive-analysis;
				// kept in this public-API enum for backward compatibility (OQ-3 recommended default).
				draftingStage: {
					type: "string",
					enum: [
						"PLACEHOLDER",
						"PASSIVE_ANALYSIS",
						"ACTIVE_ANALYSIS",
						"SANITY_CHECK",
						"DRAFT",
						"PUBLISHED",
						"DECLINED",
						"CLOSED",
					],
					description: "'PUBLISHED' = ready to implement",
				},
				priority: {
					type: "string",
					enum: ["P0_CRITICAL", "P1_HIGH", "P2_MEDIUM", "P3_LOW"],
				},
				kind: {
					type: "string",
					enum: ["FEATURE", "BUG", "INITIATIVE"],
					description: "Omit for all",
				},
				search: {
					type: "string",
					description: "Match title/description/identifier",
				},
				assignedToMe: {
					type: "boolean",
					description: "Assigned to current user",
				},
				assigneeId: {
					type: "string",
					description: "Assigned user or 'me'",
				},
				limit: {
					type: "number",
					description: "Max 100",
					default: 50,
				},
				offset: {
					type: "number",
					default: 0,
				},
			},
			required: ["projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_get_feature",
		description:
			"Read before implementing: feature/bug spec, acceptance criteria, draftingStage, tasks (ids/completion/repository/branch), latest PR and PM link. If not PUBLISHED, confirm incomplete scope with the user. pmSync.autoSyncEnabled=false: PM card is a snapshot; Fabric is authoritative. Decisions/history: fabric_get_feature_decisions/fabric_get_feature_versions.",
		inputSchema: {
			type: "object",
			properties: {
				featureId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
			},
			required: ["featureId", "projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_get_feature_decisions",
		description:
			"Verbatim Decision Log threads/answers: quote content, never paraphrase as a decision. source=HUMAN or AI_CONFIRMED (AI-proposed, unchallenged); answers include answerSource. Confirm AI_CONFIRMED-only drafts; OPEN means unanswered scope risk.",
		inputSchema: {
			type: "object",
			properties: {
				featureId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
				status: {
					type: "string",
					enum: [
						"OPEN",
						"RESOLVED",
						"REJECTED",
						"FORMATTING_ONLY",
						"POSSIBLY_RESOLVED",
					],
					description: "Filter by thread status; 'OPEN' = unanswered",
				},
			},
			required: ["featureId", "projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_get_feature_versions",
		description:
			"Newest-first revision summaries/authors, no bodies. Pass version for that revision's full spec.",
		inputSchema: {
			type: "object",
			properties: {
				featureId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
				version: {
					type: "number",
					description:
						"Return this revision in full, with the spec as it stood then",
				},
				limit: {
					type: "number",
					description: "Max 50",
					default: 20,
				},
				offset: {
					type: "number",
					default: 0,
				},
			},
			required: ["featureId", "projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_get_project_statuses",
		description:
			"Lists Kanban id/name/color/isDefault (start)/isFinal (done). Use ids for status changes/filters.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
			},
			required: ["projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_update_feature_status",
		description:
			"Moves feature/bug to statusId; requires project edit permission. Use In Progress at start, Review for review, isFinal once shipped.",
		inputSchema: {
			type: "object",
			properties: {
				featureId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
				statusId: {
					type: "string",
					description:
						"Column id (not its name) from fabric_get_project_statuses",
				},
			},
			required: ["featureId", "projectId", "statusId"],
		},
		_gateway_source: "platform",
	},
	{
		name: "fabric_suggest_category_instruction",
		description:
			"Suggests a category instruction and value descriptions from a goal; saves nothing.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				categoryKey: { type: "string" },
				goal: { type: "string" },
			},
			required: ["projectId", "categoryKey", "goal"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_complete_task",
		description:
			"Completes a fabric_get_feature tasks[].id; completed=false reopens it.",
		inputSchema: {
			type: "object",
			properties: {
				taskId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
				completed: {
					type: "boolean",
					default: true,
				},
			},
			required: ["taskId", "projectId"],
		},
		_gateway_source: "platform",
	},
	{
		name: "fabric_create_feature_task",
		description:
			"Adds implementation work or breaks vague work into a concrete task on a feature/bug.",
		inputSchema: {
			type: "object",
			properties: {
				featureId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
				title: {
					type: "string",
					description: "Short, actionable task title",
				},
				description: {
					type: "string",
				},
			},
			required: ["featureId", "projectId", "title"],
		},
		_gateway_source: "platform",
	},
	{
		name: "fabric_create_bug",
		description:
			"Files BUG via project template; requires work-item create permission. Always send stable fingerprint. Matches open bugs by fingerprint then normalized title; created=false returns existing id/identifier: never reword/resend. Closed/declined permits new filing.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				title: {
					type: "string",
					description: "Specific symptom; max 500 characters.",
				},
				description: {
					type: "string",
					description:
						"Error/stack/trigger/environment/frequency/first seen; max 50000 characters.",
				},
				fingerprint: {
					type: "string",
					description:
						"Stable error fingerprint; e.g. hash exception/stack-top/route without timestamps/IDs. Reuse every sighting; max 200 characters.",
				},
				priority: {
					type: "string",
					enum: ["P0_CRITICAL", "P1_HIGH", "P2_MEDIUM", "P3_LOW"],
					description: "Default P2_MEDIUM",
				},
			},
			required: ["projectId", "title"],
		},
		_gateway_source: "platform",
	},
	{
		name: "fabric_create_feature",
		description:
			"Files an agreed FEATURE draft placeholder; short request/context suffice. Never speculative. Open normalized-title match: created=false/existing id; never reword/resend. Requires project work-item create permission.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				title: {
					type: "string",
					description: "Capability statement; max 500 characters.",
				},
				description: {
					type: "string",
					description:
						"Requester/problem/constraints/links; max 50000 characters.",
				},
				priority: {
					type: "string",
					enum: ["P0_CRITICAL", "P1_HIGH", "P2_MEDIUM", "P3_LOW"],
					description: "Default P2_MEDIUM",
				},
				size: {
					type: "string",
					enum: ["XS", "S", "M", "L", "XL"],
					description: "Omit unless you have a real basis for it",
				},
				kind: { type: "string", enum: ["FEATURE", "INITIATIVE"] },
			},
			required: ["projectId", "title"],
		},
		_gateway_source: "platform",
	},

	{
		name: "fabric_update_task",
		description:
			"Edits title/description/completion/repositoryUrl/targetBranch. After implementation record repository, branch and PR link here.",
		inputSchema: {
			type: "object",
			properties: {
				taskId: {
					type: "string",
				},
				projectId: {
					type: "string",
				},
				title: {
					type: "string",
				},
				description: {
					type: "string",
					description: "Implementation notes, e.g. the PR link",
				},
				isCompleted: {
					type: "boolean",
				},
				repositoryUrl: {
					type: "string",
					description: "Full repository URL",
				},
				targetBranch: {
					type: "string",
				},
			},
			required: ["taskId", "projectId"],
		},
		_gateway_source: "platform",
	},

	{
		name: "fabric_search_project_knowledge",
		description:
			"Literal case-insensitive search of project features/documents/readable context, excluding code index. Returns ranked excerpts/ids/full-read tools. Needs projects:read AND features:read, or MCP read/write scope. Continue nextCursor with same project/query; pages are live, not snapshots.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string", minLength: 1, maxLength: 128 },
				query: { type: "string", minLength: 1, maxLength: 256 },
				limit: {
					type: "integer",
					minimum: 1,
					maximum: 50,
					default: 20,
				},
				maxBytes: {
					type: "integer",
					minimum: 8192,
					maximum: 50000,
					default: 12000,
					description: "Max UTF-8 bytes of the whole JSON response",
				},
				cursor: {
					type: "string",
					maxLength: 1024,
					description: "nextCursor from the previous page",
				},
			},
			required: ["projectId", "query"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},

	{
		name: "fabric_search_project_settings",
		description:
			"Find accessible project settings sections by configuration intent. Uses AI. Returns section IDs and labels.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string", minLength: 1, maxLength: 128 },
				query: {
					type: "string",
					minLength: 1,
					maxLength: PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH,
				},
			},
			required: ["projectId", "query"],
			additionalProperties: false,
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},

	// ── Documents ──
	{
		name: "fabric_list_documents",
		description:
			"Lists authored project documents (id/title/type/status). Read via fabric_get_document; implementation context: PRD, TECHNICAL_SPEC, ARCHITECTURE.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				type: {
					type: "string",
					enum: [
						"GENERAL",
						"PRD",
						"PROPOSAL",
						"BUSINESS_CASE",
						"DESIGN_SYSTEM",
						"ARCHITECTURE",
						"TECHNICAL_SPEC",
						"USER_STORY",
						"API_SPEC",
						"QA_STRATEGY",
					],
				},
				limit: {
					type: "number",
					default: 20,
				},
				offset: {
					type: "number",
					default: 0,
				},
			},
			required: ["projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_get_document",
		description:
			"Reads document markdown/title/type/status/version/contentHash. `<visual-slot …></visual-slot>` is a visual placeholder marker, not prose: never quote, summarize or rewrite it. Mermaid first line `%% fabric-visual: <id>` identifies a generated diagram; `%% caption: <text>` is its caption.",
		inputSchema: {
			type: "object",
			properties: {
				documentId: {
					type: "string",
				},
			},
			required: ["documentId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_create_document",
		description:
			"Creates project markdown (PRD/spec/architecture/API spec/design/implementation notes). Default status DRAFT.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				type: {
					type: "string",
					enum: [
						"GENERAL",
						"PRD",
						"PROPOSAL",
						"BUSINESS_CASE",
						"DESIGN_SYSTEM",
						"ARCHITECTURE",
						"TECHNICAL_SPEC",
						"API_SPEC",
						"QA_STRATEGY",
					],
				},
				title: {
					type: "string",
				},
				content: {
					type: "string",
					description: "Markdown body",
				},
				status: {
					type: "string",
					enum: ["DRAFT", "IN_PROGRESS", "REVIEW", "COMPLETE"],
				},
			},
			required: ["projectId", "type", "title", "content"],
		},
		annotations: { destructiveHint: false },
		_gateway_source: "platform",
	},
	{
		name: "fabric_update_document",
		description:
			"Edits title/content/status; omitted fields stay. Content replaces the body and saves a version. Send read version/contentHash as expectedVersion/expectedContentHash (both or neither). Keep mermaid's first `%% fabric-visual: <id>`; never invent or copy it. `%% caption: <text>` is its caption. Fabric restores markers only while a diagram body is unchanged; changed bodies become a person's diagram, saved spec unused.",
		inputSchema: {
			type: "object",
			properties: {
				documentId: {
					type: "string",
				},
				title: {
					type: "string",
				},
				content: {
					type: "string",
					description:
						"Whole markdown body. Stored `<visual-slot …></visual-slot>` tags are kept in place and sent ones ignored, so omit them. A changed mermaid body loses its marker.",
				},
				status: {
					type: "string",
					enum: ["DRAFT", "IN_PROGRESS", "REVIEW", "COMPLETE"],
				},
				changeDescription: {
					type: "string",
					description: "Short note for the version history",
				},
				expectedVersion: {
					type: "integer",
				},
				expectedContentHash: {
					type: "string",
				},
			},
			required: ["documentId"],
		},
		_gateway_source: "platform",
	},

	// ── Project Context ──
	{
		name: "fabric_list_project_contexts",
		description:
			"Lists Context summaries (no bodies): uploads/transcripts/crawls/notes/integrations; read via fabric_get_project_context (authored docs: fabric_list_documents). Linked Workspace docs: fabric_list_project_workspace_documents/fabric_read_project_workspace_document. Code index excluded by default. format=manifest returns revisions and read refs. inheritedSourceGuidance is read-only guidance inherited from the file's connected document folder; never pass it as `expected`.",
		inputSchema: {
			type: "object",
			properties: {
				format: {
					type: "string",
					enum: ["summary", "manifest"],
					default: "summary",
				},
				projectId: {
					type: "string",
				},
				type: {
					type: "string",
					enum: [
						"FILE",
						"IMAGE",
						"DOCUMENT",
						"SPREADSHEET",
						"LINK",
						"TEXT",
						"INTEGRATION",
						"MEETING_TRANSCRIPT",
						"SLACK_HUDDLE_NOTES",
						"CODE_FILE",
						"CODE_FILE_SUMMARY",
						"TECH_STACK",
						"FEATURES",
						"GOALS",
						"DESCRIPTION",
						"ARCHITECTURE_DECISION",
						"TEST_CASE",
					],
					description:
						"CODE_FILE/CODE_FILE_SUMMARY override code-index exclusion.",
				},
				includeCodeContexts: {
					type: "boolean",
					description:
						"Include code index in unfiltered lists; potentially thousands",
					default: false,
				},
				limit: {
					type: "number",
					description: "Max 200; manifest 50",
					default: 50,
				},
				offset: {
					type: "number",
					default: 0,
				},
			},
			required: ["projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_get_project_context",
		description:
			"Reads Context transcript/upload text/crawl/note/captured Teams or Slack. If truncated, continue offset=nextOffset. Upload originalFile.url expires. contentAvailable=false: read unavailableReason; empty body need not mean empty source. inheritedSourceGuidance is read-only guidance inherited from the file's connected document folder; never pass it as `expected`.",
		inputSchema: {
			type: "object",
			properties: {
				contextId: {
					type: "string",
				},
				offset: {
					type: "integer",
					description:
						"Character offset; nextOffset from a truncated response",
					default: 0,
					minimum: 0,
					maximum: 2_147_483_646,
				},
				maxLength: {
					type: "integer",
					default: 50000,
					minimum: 1,
					maximum: 200_000,
				},
			},
			required: ["contextId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_update_project_context",
		description:
			"Edits only sourceType/aiInstructions (Source details), not title/type/body. Send both last-read values as expected; drift writes nothing and returns current values. Omit to keep, null to clear.",
		inputSchema: {
			type: "object",
			properties: {
				contextId: {
					type: "string",
				},
				projectId: {
					type: "string",
					description: "projectId from fabric_get_project_context",
				},
				sourceType: {
					type: ["string", "null"],
					minLength: 1,
					maxLength: 80,
					description: "e.g. 'Client Chat', 'QA Thread', 'SDK Docs'",
				},
				aiInstructions: {
					type: ["string", "null"],
					maxLength: 500,
					description: "How the AI should use this source",
				},
				expected: {
					type: "object",
					description:
						"Last-read sourceType/aiInstructions; null if empty",
					properties: {
						sourceType: {
							type: ["string", "null"],
							maxLength: 2000,
						},
						aiInstructions: {
							type: ["string", "null"],
							maxLength: 2000,
						},
					},
					required: ["sourceType", "aiInstructions"],
				},
			},
			required: ["contextId", "projectId", "expected"],
		},
		// Not `destructiveHint: false`: that promises additive-only, and this
		// overwrites and clears text. Idempotent because a retry whose values
		// are already stored succeeds without writing (see updateContextMetadata).
		annotations: { idempotentHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_upsert_project_context",
		description:
			"Upserts text keyed by the file's path (sourcePath): 'created'/'updated' (re-indexed)/'unchanged'/'duplicate' (identical stored content). Replace needs 'expectedContentHash' from fabric_get_project_context/fabric_list_project_contexts or 'conflict'; omission never means overwrite. 'conflict' writes nothing: re-read/merge/retry. Rename: 'movedFromSourcePath' + its hash + unchanged content returns 'moved'; otherwise ordinary result/moveNotApplied. 'REPOSITORY_MANAGED' refused. Coding instructions (CLAUDE.md, AGENTS.md, .claude/, skills/agents/hooks) use fabric_propose_project_instruction_change.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
				},
				sourcePath: {
					type: "string",
					minLength: 1,
					maxLength: 512,
					description:
						"Relative working-tree path; absolute paths and .. refused",
				},
				content: {
					type: "string",
					description: "The file's full text, at most 2 MiB of UTF-8",
				},
				title: {
					type: "string",
					minLength: 1,
					maxLength: 255,
					description: "Context title; defaults to file name",
				},
				expectedContentHash: {
					type: "string",
					pattern: "^[0-9a-fA-F]{64}$",
					description: "Stored contentHash; required on replacement",
				},
				movedFromSourcePath: {
					type: "string",
					minLength: 1,
					maxLength: 512,
					description:
						"Rename source path; expectedContentHash must be its hash. Moves never replace content.",
				},
			},
			required: ["projectId", "sourcePath", "content"],
		},
		// Not `destructiveHint: false`: an update replaces the stored text.
		// Idempotent because a repeat of a call that already landed finds the
		// same content stored and writes nothing (see upsertContextBySourcePath).
		annotations: { idempotentHint: true },
		_gateway_source: "platform",
	},

	// ── Coding Instructions ──
	{
		name: "fabric_instruction_checks",
		description:
			"Read-only credential/instruction report. Repository: live commit; uploads: lockDigest and declared env names, never values. Does not verify local files/hooks/MCP config. Reports grant no authority to install, change credentials, pull, reset or overwrite.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: {
					type: "string",
					minLength: 1,
					maxLength: 128,
				},
				lockDigest: {
					type: "string",
					description:
						".fabric/instructions.lock digest; omit without lock",
					minLength: 1,
					maxLength: 128,
					pattern: "^[A-Fa-f0-9]+$",
				},
				presentVariables: {
					type: "array",
					description: "Declared env names set locally; never values",
					maxItems: 500,
					items: {
						type: "string",
						pattern: "^[A-Za-z_][A-Za-z0-9_]{0,127}$",
					},
				},
				checkout: CHECKOUT_INPUT_SCHEMA,
			},
			required: ["projectId"],
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
	{
		name: "fabric_propose_project_instruction_change",
		description:
			"Proposes instruction fixes: uploaded instructions need approval in Coding Instructions; repositories open a pull request in the configured provider. Max 50 whole-file put/delete changes. Pin nativeBase (generation/commitSha) or baseSnapshotId; if a file changed, re-read and redo.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				nativeBase: {
					type: "object",
					properties: {
						generation: { type: "integer", minimum: 1 },
						commitSha: { type: "string" },
					},
					required: ["generation", "commitSha"],
				},
				changes: {
					type: "array",
					minItems: 1,
					maxItems: 50,
					items: {
						type: "object",
						properties: {
							op: {
								type: "string",
								enum: ["put", "delete"],
							},
							path: {
								type: "string",
								description:
									"As fabric_list_project_instructions reports it",
							},
							content: {
								type: "string",
								description:
									"The whole new content; required for 'put'",
							},
							encoding: {
								type: "string",
								enum: ["utf8", "base64"],
								description:
									"Default utf8; base64 for a binary file",
							},
						},
						required: ["op", "path"],
					},
				},
				baseSnapshotId: {
					type: "string",
					description: "Uploaded read snapshot.id",
					minLength: 1,
					maxLength: 128,
				},
				note: {
					type: "object",
					description:
						"Optional title (one line, max 120 chars)/markdown body (max 4096 bytes). Never credentials.",
					properties: {
						title: {
							type: "string",
						},
						body: {
							type: "string",
						},
					},
				},
			},
			required: ["projectId", "changes"],
			oneOf: [
				{
					required: ["nativeBase"],
					not: { required: ["baseSnapshotId"] },
				},
				{
					required: ["baseSnapshotId"],
					not: { required: ["nativeBase"] },
				},
			],
		},
		// No `readOnlyHint`: this writes a row and starts a validation run.
		// There is deliberately no `mode` argument either — this surface
		// proposes, full stop. Publishing stays with a person in the tab.
		_gateway_source: "platform",
	},
	{
		name: "fabric_change_instructions",
		description:
			"Changes the project's coding instructions on the user's request: each file's whole new content or a delete, the base you read, a one-line summary. Commits when allowed, else proposes for review.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				summary: {
					type: "string",
					minLength: 1,
					maxLength: 300,
					description: "One line: what changes and why",
				},
				intent: {
					type: "string",
					enum: ["commit", "propose"],
					description: "Default commit",
				},
				nativeBase: {
					type: "object",
					properties: {
						generation: { type: "integer", minimum: 1 },
						commitSha: { type: "string" },
					},
					required: ["generation", "commitSha"],
				},
				baseSnapshotId: {
					type: "string",
					minLength: 1,
					maxLength: 128,
				},
				changes: {
					type: "array",
					minItems: 1,
					maxItems: 50,
					items: {
						type: "object",
						properties: {
							op: { type: "string", enum: ["put", "delete"] },
							path: { type: "string" },
							content: { type: "string" },
							encoding: {
								type: "string",
								enum: ["utf8", "base64"],
							},
						},
						required: ["op", "path"],
					},
				},
			},
			required: ["projectId", "summary", "changes"],
		},
		_gateway_source: "platform",
	},
	{
		name: "fabric_add_instruction_lesson",
		description:
			"Proposes a lesson (mistake/cause/prevention) as Lessons/<date>-<slug>.md: uploaded instructions need approval in Coding Instructions; repositories get pull-request suggestions in the configured provider.",
		inputSchema: {
			type: "object",
			properties: {
				projectId: { type: "string" },
				title: {
					type: "string",
					description: "One line; becomes the file name",
					minLength: 1,
					maxLength: 120,
				},
				body: {
					type: "string",
					description:
						"Markdown: what happened, why it was a mistake, what to do instead",
					minLength: 1,
					maxLength: 20000,
				},
				relatedPaths: {
					type: "array",
					maxItems: 20,
					description:
						"Instruction paths, as listed, to read alongside the lesson",
					items: {
						type: "string",
						minLength: 1,
						maxLength: 512,
					},
				},
				note: {
					type: "object",
					description:
						"Optional title (one line, max 120 chars)/markdown body (max 4096 bytes). Never credentials.",
					properties: {
						title: {
							type: "string",
						},
						body: {
							type: "string",
						},
					},
				},
			},
			required: ["projectId", "title", "body"],
		},
		// No `readOnlyHint`: this writes a row and starts a validation run,
		// the same as the proposal tool above. No `mode` either, for the
		// same reason — this surface proposes, full stop.
		_gateway_source: "platform",
	},

	// Document Workspaces use the same definitions in MCP and every chat engine.
	...FABRIC_WORKSPACE_TOOL_DEFINITIONS.map(({ scope: _scope, ...tool }) => ({
		...tool,
		_gateway_source: "platform" as const,
	})),

	// ── Workflows ── (./tools/workflow-tools)
	...WORKFLOW_TOOLS.definitions,
	...AGENT_RUN_TOOLS.definitions,
	...CONTEXT_SELECTION_TOOLS.definitions,
	...DASHBOARD_PILOT_TOOLS.definitions,
	...CROSS_PROJECT_DRAFT_TOOLS.definitions,
	...WORKSPACE_DOCUMENT_LINK_TOOLS.writes.definitions,

	// ── AI Chats ──
	{
		name: "fabric_list_chats",
		description:
			"Lists recent chats (id/title/timestamps) in the active organization.",
		inputSchema: {
			type: "object",
			properties: {
				limit: {
					type: "number",
					default: 20,
				},
			},
		},
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},

	// ── Frames ── (./tools/frame-tools, ./tools/frame-version-tools, ./tools/page-tools)
	...FRAME_TOOLS.definitions,
	...FRAME_VERSION_TOOLS.definitions,
	...PAGE_TOOLS.definitions,
	...PROTOTYPE_TOOLS.definitions,

	// ── Living Memory writes ── (./memory-write-tools)
	...MEMORY_WRITE_TOOLS.definitions,
	...KNOWLEDGE_TOOLS.definitions,
	...RULES_TOOLS.definitions,
	...CODE_REPOSITORIES_TOOLS.definitions,
	...INSTRUCTION_SET_TOOLS.definitions,
	...INSTRUCTION_AI_FILES_TOOLS.definitions,
	...PROJECT_RAG_TOOLS.definitions,

	// ── Connected MCP Servers ──

	// ── Runtime Authority ──
	{
		name: "fabric_request_authority",
		description:
			"Requests temporary READ/WRITE access to connected tools. A person must approve in Fabric; poll fabric_check_authority.",
		inputSchema: {
			type: "object",
			properties: {
				providers: {
					type: "array",
					items: {
						type: "object",
						properties: {
							providerKey: {
								type: "string",
								description:
									'e.g. "github", "linear" or "custom:<server-name>"',
							},
							accessLevel: {
								type: "string",
								enum: ["READ", "WRITE"],
							},
							reason: {
								type: "string",
								description: "Why this access is needed",
							},
						},
						required: ["providerKey", "accessLevel"],
					},
				},
				ttlMinutes: {
					type: "number",
					description: "Max 480",
					default: 30,
				},
			},
			required: ["providers"],
		},
		_gateway_source: "platform",
	},
	// NOTE: fabric_approve_authority is intentionally NOT exposed as an MCP tool.
	// Approval must happen through the Fabric UI or API to ensure human-in-the-loop.
	// Agents can request authority (fabric_request_authority) and check status
	// (fabric_check_authority), but only humans can approve via the UI.
	{
		name: "fabric_revoke_authority",
		description:
			"Revokes an authority session, ending all of its grants immediately.",
		inputSchema: {
			type: "object",
			properties: {
				sessionId: {
					type: "string",
				},
			},
			required: ["sessionId"],
		},
		_gateway_source: "platform",
	},
	{
		name: "fabric_check_authority",
		description:
			"Shows the active authority sessions and grants for the current context.",
		inputSchema: { type: "object", properties: {} },
		annotations: { readOnlyHint: true },
		_gateway_source: "platform",
	},
];

/** Every platform tool's name. */
const PLATFORM_TOOL_NAMES: ReadonlySet<string> = new Set(
	PLATFORM_TOOL_DEFINITIONS.map((tool) => tool.name),
);

// Historical null values handled as omissions, or explicitly refused before lookup.
const NULLABLE_TOOL_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
	fabric_switch_organization: ["organizationId"],
	fabric_list_projects: ["limit", "offset", "status", "search"],
	fabric_create_project: ["description"],
	fabric_create_document: ["status"],
	fabric_list_features: [
		"assigneeId",
		"assignedToMe",
		"draftingStage",
		"limit",
		"offset",
		"priority",
		"search",
		"statusId",
	],
	fabric_get_feature_decisions: ["status"],
	fabric_get_feature_versions: ["limit", "offset"],
	fabric_complete_task: ["completed"],
	fabric_list_documents: ["limit", "offset"],
	fabric_update_document: ["expectedVersion", "expectedContentHash"],
	fabric_list_project_contexts: [
		"limit",
		"offset",
		"includeCodeContexts",
		"type",
	],
	fabric_get_project_context: ["offset", "maxLength"],
	fabric_upsert_project_context: [
		"title",
		"expectedContentHash",
		"movedFromSourcePath",
	],
	fabric_list_project_instructions: ["sinceDigest"],
	fabric_get_project_instruction: ["offset", "maxLength"],
	fabric_propose_project_instruction_change: ["note"],
	fabric_change_instructions: ["note"],
	fabric_list_workspaces: ["limit", "offset", "search"],
	fabric_query_workspace: ["limit"],
	fabric_list_chats: ["limit"],
	fabric_request_authority: ["ttlMinutes"],
	fabric_list_page_tools: ["query", "limit"],
	fabric_semantic_search: ["limit"],
	fabric_list_frame_versions: ["frameId", "limit"],
	fabric_list_frames: ["projectId"],
	fabric_create_frame: ["projectId"],
	fabric_get_frame: ["frameId"],
	fabric_edit_frame_block: ["frameId"],
	fabric_restore_frame_version: ["frameId"],
	fabric_duplicate_frame: ["frameId"],
	fabric_page_data_list: ["scope", "since", "cursor", "limit"],
	fabric_page_data_get: ["scope"],
	fabric_page_data_set: ["records[].scope"],
	fabric_page_comment_list: ["cursor", "limit"],
	fabric_rules_for: ["task", "limit"],
	fabric_page_read_connected: ["args"],
	fabric_instruction_checks: [
		"checkout.branch",
		"checkout.containsPublished",
	],
};

type InputTypeSchema = {
	type?: unknown;
	const?: unknown;
	enum?: readonly unknown[];
	properties?: Record<string, InputTypeSchema>;
	items?: InputTypeSchema;
	additionalProperties?: boolean | InputTypeSchema;
	oneOf?: InputTypeSchema[];
	anyOf?: InputTypeSchema[];
	allOf?: InputTypeSchema[];
};

function literalJsonType(value: unknown) {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	return typeof value;
}

/** Keep the type of supplied values. Handlers own defaults and semantic checks. */
function toolArgumentTypes(
	schema: InputTypeSchema,
	nullableProperties: readonly string[] = [],
	path = "",
): InputTypeSchema {
	const type =
		schema.type ??
		(schema.enum && [...new Set(schema.enum.map(literalJsonType))]) ??
		(Object.hasOwn(schema, "const")
			? literalJsonType(schema.const)
			: undefined);
	return {
		...(type === undefined ? {} : { type }),
		...(schema.properties && {
			properties: Object.fromEntries(
				Object.entries(schema.properties).map(([name, property]) => {
					const propertyPath = path ? `${path}.${name}` : name;
					const projected = toolArgumentTypes(
						property,
						nullableProperties,
						propertyPath,
					);
					return [
						name,
						nullableProperties.includes(propertyPath)
							? { anyOf: [{ type: "null" }, projected] }
							: projected,
					];
				}),
			),
		}),
		...(schema.items && {
			items: toolArgumentTypes(
				schema.items,
				nullableProperties,
				`${path}[]`,
			),
		}),
		...(typeof schema.additionalProperties === "object" && {
			additionalProperties: toolArgumentTypes(
				schema.additionalProperties,
			),
		}),
		...((schema.oneOf || schema.anyOf) &&
			unionArgumentTypes([
				...(schema.oneOf ?? []),
				...(schema.anyOf ?? []),
			])),
		...(schema.allOf && {
			allOf: schema.allOf.map((branch) => toolArgumentTypes(branch)),
		}),
	};
}

function unionArgumentTypes(branches: InputTypeSchema[]): InputTypeSchema {
	const objectBranches = branches.filter(
		(branch) => branch.type === "object" || branch.properties,
	);
	const alternatives = branches
		.filter((branch) => !objectBranches.includes(branch))
		.map((branch) => toolArgumentTypes(branch))
		.filter((branch) => Object.keys(branch).length > 0);
	if (objectBranches.length > 0) {
		// Check the supplied properties from each object variant even when
		// the discriminator is absent or the property belongs to another variant.
		alternatives.push({
			type: "object",
			allOf: objectBranches.map((branch) => toolArgumentTypes(branch)),
		});
	}
	return alternatives.length > 0 ? { anyOf: alternatives } : {};
}

const argumentValidator = new AjvJsonSchemaValidator();
type CompiledArgumentSchema = {
	schema: InputTypeSchema;
	validate: ReturnType<AjvJsonSchemaValidator["getValidator"]>;
};
const platformToolArgumentValidators = new Map<
	string,
	CompiledArgumentSchema | null
>();

function platformToolArgumentValidator(toolName: string) {
	const cached = platformToolArgumentValidators.get(toolName);
	if (cached !== undefined) {
		return cached;
	}

	const inputSchema = PLATFORM_TOOL_DEFINITIONS.find(
		(tool) => tool.name === toolName,
	)?.inputSchema;
	let compiled: CompiledArgumentSchema | null = null;
	if (inputSchema?.type === "object") {
		try {
			const schema = toolArgumentTypes(
				inputSchema,
				toolName.startsWith("fabric_page_")
					? ["frameId", ...(NULLABLE_TOOL_ARGUMENTS[toolName] ?? [])]
					: NULLABLE_TOOL_ARGUMENTS[toolName],
			);
			compiled = {
				schema,
				validate: argumentValidator.getValidator(
					schema as Record<string, unknown>,
				),
			};
		} catch (error) {
			console.error(
				"[MCP Gateway] Invalid platform tool schema:",
				toolName,
				error,
			);
		}
	}
	if (PLATFORM_TOOL_NAMES.has(toolName)) {
		platformToolArgumentValidators.set(toolName, compiled);
	}
	return compiled;
}

type ArgumentTypeIssue = {
	argumentPath: string;
	expectedType: string;
	receivedType: string;
};

// The SDK validator owns the refusal and client error text. Walk its
// projected schema for diagnostics because the formatted text can include
// caller-chosen map keys.
function findArgumentTypeIssue(
	schema: InputTypeSchema,
	value: unknown,
	path = "",
): ArgumentTypeIssue | undefined {
	const receivedType = literalJsonType(value);
	const expected = Array.isArray(schema.type) ? schema.type : [schema.type];
	if (
		schema.type !== undefined &&
		!expected.includes(receivedType) &&
		!(expected.includes("integer") && Number.isInteger(value))
	) {
		return {
			argumentPath: path || "$",
			expectedType: expected.join(" | "),
			receivedType,
		};
	}

	for (const branch of schema.allOf ?? []) {
		const issue = findArgumentTypeIssue(branch, value, path);
		if (issue) {
			return issue;
		}
	}

	if (schema.anyOf) {
		const issues = schema.anyOf.map((branch) =>
			findArgumentTypeIssue(branch, value, path),
		);
		if (issues.every((issue) => issue !== undefined)) {
			// Prefer a field mismatch from a matching container over a sibling
			// alternative that rejects the container itself.
			const nested = issues.find(
				(issue) => issue.argumentPath !== (path || "$"),
			);
			return (
				nested ?? {
					...issues[0],
					expectedType: [
						...new Set(issues.map((issue) => issue.expectedType)),
					].join(" | "),
				}
			);
		}
	}

	if (Array.isArray(value) && schema.items) {
		for (const item of value) {
			const issue = findArgumentTypeIssue(
				schema.items,
				item,
				`${path}[]`,
			);
			if (issue) {
				return issue;
			}
		}
	}

	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		for (const [key, item] of Object.entries(value)) {
			if (schema.properties && Object.hasOwn(schema.properties, key)) {
				const issue = findArgumentTypeIssue(
					schema.properties[key],
					item,
					path ? `${path}.${key}` : key,
				);
				if (issue) {
					return issue;
				}
			} else if (typeof schema.additionalProperties === "object") {
				const issue = findArgumentTypeIssue(
					schema.additionalProperties,
					item,
					`${path}[*]`,
				);
				if (issue) {
					return issue;
				}
			}
		}
	}
}

function validatePlatformToolArguments(
	toolName: string,
	args: unknown,
	session: GatewaySession,
	transport: PlatformRefusalTransport,
): (() => { ok: false; result: ToolCallResult }) | undefined {
	const compiled = platformToolArgumentValidator(toolName);
	if (!compiled) {
		return () => ({
			ok: false,
			result: errorResult(
				PLATFORM_TOOL_NAMES.has(toolName)
					? "Invalid arguments: no usable argument schema"
					: `Unknown platform tool: ${toolName}`,
			),
		});
	}

	const parsed = compiled.validate(args);
	if (!parsed.valid) {
		return () => {
			const issue = findArgumentTypeIssue(compiled.schema, args);
			if (issue) {
				recordPlatformArgumentRefusal(session, {
					toolName,
					transport,
					...issue,
				});
			}
			return {
				ok: false,
				result: errorResult(
					`Invalid arguments: ${parsed.errorMessage}`,
				),
			};
		};
	}
}

// ─── Tool Handlers ──────────────────────────────────────────────────────────

// ─── Scope Enforcement ──────────────────────────────────────────────────────

/**
 * What a key must hold to call each platform tool.
 *
 * The scopes chosen when a key is created were stored and never read on this
 * surface: `GatewaySession` carried no scope list at all, so a key ticked "MCP
 * Read" and nothing else could still call every write tool here. On the REST v1
 * surface the same scopes have always been enforced. This is that check, in the
 * one place every platform tool passes through.
 *
 * `kind` is what makes the umbrella work. Keys in the wild default to
 * `["mcp:read", "mcp:write"]` (see `createOrganizationApiKey`), and demanding
 * `projects:write` from them the day this deploys would break every one. So a
 * tool is reachable with its own specific scope OR with the coarse `mcp:*`
 * scope for its direction — which is also what `AGENTS.md` § Scope vocabulary
 * describes `mcp:read` / `mcp:write` as granting. Reads accept either coarse
 * scope, because a key permitted to write is not meaningfully denied a read.
 */

export const TOOL_SCOPES: Record<string, ToolScope> = {
	// Identity and organizations
	fabric_get_identity: { scope: "orgs:read", kind: "read" },
	fabric_list_organizations: { scope: "orgs:read", kind: "read" },
	fabric_switch_organization: { scope: "orgs:read", kind: "write" },

	// Projects, documents and context
	fabric_get_project_statuses: { scope: "projects:read", kind: "read" },
	fabric_list_documents: { scope: "projects:read", kind: "read" },
	fabric_search_project_knowledge: { scope: "projects:read", kind: "read" },
	fabric_search_project_settings: { scope: "projects:read", kind: "read" },
	fabric_get_document: { scope: "projects:read", kind: "read" },
	fabric_list_project_contexts: { scope: "projects:read", kind: "read" },
	fabric_get_project_context: { scope: "projects:read", kind: "read" },
	// Contexts ride on the projects scopes, like the two reads above. The
	// handler's live CONTEXT_UPDATE check is what holds the per-call line.
	fabric_update_project_context: { scope: "projects:write", kind: "write" },
	// Same scope as the edit above; the handler's live CONTEXT_CREATE check
	// holds the per-call line.
	fabric_upsert_project_context: { scope: "projects:write", kind: "write" },
	// Same gate as the bundle: it reads the published snapshot and one file
	// of it, and reports on the caller's own credential.
	fabric_instruction_checks: {
		scope: "instructions:read",
		kind: "read",
	},
	// A write, so `mcp:write` satisfies it and `mcp:read` does not. The finer
	// scope is `instructions:write`, which a viewer's key may carry: what it
	// reaches is the proposal path, which is what a reader can already do in
	// the Coding Instructions tab. The handler's own live permission check is
	// what holds that line per call.
	fabric_propose_project_instruction_change: {
		scope: "instructions:write",
		kind: "write",
	},
	// The lesson-recording sibling of the proposal tool above: same surface,
	// same review-gated scope, same reasoning.
	fabric_add_instruction_lesson: {
		scope: "instructions:write",
		kind: "write",
	},
	// Proposes under this scope. Commits only for a sign-in that also names
	// `instructions:publish` and whose owner LIVE holds INSTRUCTION_CREATE
	// (the tab's own "Commit to <branch>" gate) on a repository-backed
	// project.
	fabric_change_instructions: {
		scope: "instructions:write",
		kind: "write",
	},
	fabric_create_project: { scope: "projects:write", kind: "write" },
	fabric_update_project: { scope: "projects:write", kind: "write" },
	fabric_create_document: { scope: "projects:write", kind: "write" },
	fabric_update_document: { scope: "projects:write", kind: "write" },

	// Features, bugs and their tasks
	fabric_list_features: { scope: "features:read", kind: "read" },
	fabric_get_feature: { scope: "features:read", kind: "read" },
	fabric_get_feature_decisions: { scope: "features:read", kind: "read" },
	fabric_get_feature_versions: { scope: "features:read", kind: "read" },
	fabric_create_feature: { scope: "features:write", kind: "write" },
	fabric_create_bug: { scope: "features:write", kind: "write" },
	fabric_create_feature_task: { scope: "features:write", kind: "write" },
	fabric_update_feature_status: { scope: "features:write", kind: "write" },
	fabric_suggest_category_instruction: {
		scope: "features:write",
		kind: "read",
	},
	fabric_complete_task: { scope: "features:write", kind: "write" },
	fabric_update_task: { scope: "features:write", kind: "write" },

	// Workspaces
	fabric_list_workspaces: { scope: "workspaces:read", kind: "read" },
	fabric_get_workspace: { scope: "workspaces:read", kind: "read" },
	fabric_get_workspace_document: { scope: "workspaces:read", kind: "read" },
	fabric_query_workspace: { scope: "workspaces:read", kind: "read" },

	// Workflows and frames: each tool's scope is part of its definition
	...PROJECT_READ_TOOLS.scopes,
	...CATEGORY_TOOLS.scopes,
	...PROPOSAL_INVESTIGATION_TOOLS.scopes,
	...PROJECT_PM_TOOLS.scopes,
	...IMPLEMENTATION_CANDIDATE_TOOLS.scopes,
	...REPORT_TOOLS.scopes,
	...PUBLISHING_TOOLS.scopes,
	...CONTEXT_QUALITY_TOOLS.scopes,
	...AGENT_RESULT_QUALITY_TOOLS.scopes,
	...PAGE_DISCOVERY_TOOLS.scopes,
	...DOCS_TOOLS.scopes,
	...WORKFLOW_TOOLS.scopes,
	...AGENT_RUN_TOOLS.scopes,
	...CONTEXT_SELECTION_TOOLS.scopes,
	...DASHBOARD_PILOT_TOOLS.scopes,
	...CROSS_PROJECT_DRAFT_TOOLS.scopes,
	...WORKSPACE_DOCUMENT_LINK_TOOLS.writes.scopes,
	...FRAME_TOOLS.scopes,
	...FRAME_VERSION_TOOLS.scopes,
	...PAGE_TOOLS.scopes,
	...PROTOTYPE_TOOLS.scopes,
	...MEMORY_WRITE_TOOLS.scopes,
	...KNOWLEDGE_TOOLS.scopes,
	...RULES_TOOLS.scopes,
	...CODE_REPOSITORIES_TOOLS.scopes,
	...INSTRUCTION_SET_TOOLS.scopes,
	...INSTRUCTION_AI_FILES_TOOLS.scopes,
	...PROJECT_RAG_TOOLS.scopes,

	// Chats
	fabric_list_chats: { scope: "chats:read", kind: "read" },

	// MCP plumbing and delegated authority. Authority is granted to a specific
	// gateway session for a bounded time, so requesting or revoking it changes
	// what this session may reach — a write, whatever it reads afterwards.
	fabric_check_authority: { scope: "mcp:read", kind: "read" },
	fabric_request_authority: { scope: "mcp:write", kind: "write" },
	fabric_revoke_authority: { scope: "mcp:write", kind: "write" },
};

/**
 * A tool with no entry above is treated as a write needing `mcp:write`.
 *
 * Unmapped means unclassified, and the safe reading of "we do not know what
 * this does" is the stricter one. The drift test asserts every exported tool
 * definition has an entry, so this should never be reached in practice — it is
 * the behaviour if it ever is.
 */
const UNMAPPED_TOOL_SCOPE: ToolScope = { scope: "mcp:write", kind: "write" };

/**
 * The scope a platform tool requires of the credential: its `TOOL_SCOPES`
 * entry, or `UNMAPPED_TOOL_SCOPE` without one. `executePlatformTool` enforces
 * it and `./tool-eligibility` reads it to decide what discovery mode offers, so
 * the two answer from this one lookup.
 */
export function platformToolScope(toolName: string): ToolScope {
	return TOOL_SCOPES[toolName] ?? UNMAPPED_TOOL_SCOPE;
}

const FAMILY_HANDLERS: ReadonlyMap<string, PlatformToolHandler> = new Map([
	...PROJECT_READ_TOOLS.handlers,
	...CATEGORY_TOOLS.handlers,
	...PROPOSAL_INVESTIGATION_TOOLS.handlers,
	...PROJECT_PM_TOOLS.handlers,
	...IMPLEMENTATION_CANDIDATE_TOOLS.handlers,
	...REPORT_TOOLS.handlers,
	...PUBLISHING_TOOLS.handlers,
	...CONTEXT_QUALITY_TOOLS.handlers,
	...AGENT_RESULT_QUALITY_TOOLS.handlers,
	...PAGE_DISCOVERY_TOOLS.handlers,
	...DOCS_TOOLS.handlers,
	...WORKFLOW_TOOLS.handlers,
	...AGENT_RUN_TOOLS.handlers,
	...CONTEXT_SELECTION_TOOLS.handlers,
	...DASHBOARD_PILOT_TOOLS.handlers,
	...CROSS_PROJECT_DRAFT_TOOLS.handlers,
	...WORKSPACE_DOCUMENT_LINK_TOOLS.writes.handlers,
	...FRAME_TOOLS.handlers,
	...FRAME_VERSION_TOOLS.handlers,
	...PAGE_TOOLS.handlers,
	...PROTOTYPE_TOOLS.handlers,
	...MEMORY_WRITE_TOOLS.handlers,
	...KNOWLEDGE_TOOLS.handlers,
	...RULES_TOOLS.handlers,
	...CODE_REPOSITORIES_TOOLS.handlers,
	...INSTRUCTION_SET_TOOLS.handlers,
	...INSTRUCTION_AI_FILES_TOOLS.handlers,
	...PROJECT_RAG_TOOLS.handlers,
]);

export type AuthorizedPlatformToolCall = {
	toolName: string;
	args: Record<string, unknown>;
	session: GatewaySession;
};

export type PlatformToolAuthorization =
	| { ok: true; context: AuthorizedPlatformToolCall }
	| { ok: false; result: ToolCallResult };

/**
 * Validate and authorize a platform call before the tool handler. Durable replay asks
 * this same function before it claims or returns a receipt.
 */
export async function authorizePlatformToolCall(
	toolName: string,
	requestedArgs: Record<string, unknown>,
	session: GatewaySession,
	transport: PlatformRefusalTransport = "mcp-gateway",
): Promise<PlatformToolAuthorization> {
	if (
		session.credential === "service" &&
		!serviceSessionHasTool(session, toolName)
	) {
		return {
			ok: false,
			result: errorResult(
				`${toolName} is not available to this agent runtime.`,
			),
		};
	}
	// A session opened from a project's URL has the project's tools, on the
	// project: see ./project-binding.
	const bound = bindToolCall(toolName, requestedArgs ?? {}, session);
	// Binding can supply a project for omitted or null IDs. Preserve the
	// input's root type when binding would spread a non-object into a record.
	const argsToValidate =
		bound.ok &&
		requestedArgs &&
		typeof requestedArgs === "object" &&
		!Array.isArray(requestedArgs)
			? bound.args
			: requestedArgs;
	// Only emit if the chosen result is the argument refusal.
	const invalid = validatePlatformToolArguments(
		toolName,
		argsToValidate,
		session,
		transport,
	);
	if (!bound.ok) {
		if (
			invalid &&
			requestedArgs?.projectId !== undefined &&
			typeof requestedArgs.projectId !== "string"
		) {
			return invalid();
		}
		return { ok: false, result: errorResult(bound.message) };
	}

	// A platform tool the session's server selection leaves out is not run:
	// see ./server-selection.
	if (!selectionAllowsTool(session, toolName)) {
		return {
			ok: false,
			result: errorResult(selectionRefusalMessage(toolName)),
		};
	}

	const required = platformToolScope(toolName);
	if (!scopeSatisfied(session.scopes, required, session.credential)) {
		let humanApprovedWrite = false;
		if (
			session.credential === "oauth" &&
			session.scopes.includes("mcp:read") &&
			required.kind === "write" &&
			!required.scope.startsWith("chats:")
		) {
			if (invalid) {
				return invalid();
			}
			try {
				const {
					authorityRequestFingerprint,
					checkAuthority,
					consumeRequestGrant,
				} = await import("@repo/database");
				if (typeof checkAuthority === "function") {
					const requestFingerprint =
						typeof authorityRequestFingerprint === "function"
							? authorityRequestFingerprint(toolName, bound.args)
							: undefined;
					const authCheck = await checkAuthority({
						userId: session.userId,
						organizationId: session.organizationId || undefined,
						providerKey: "fabric",
						accessLevel: "WRITE",
						toolName,
						requestFingerprint,
						boundRunType: "MCP_GATEWAY",
						boundRunId: session.sessionId,
					});
					if (authCheck?.authorized) {
						if (authCheck.grant?.kind === "REQUEST") {
							if (typeof consumeRequestGrant === "function") {
								const consumed = await consumeRequestGrant(
									authCheck.grant.id,
								);
								humanApprovedWrite =
									consumed?.consumed === true;
							} else {
								humanApprovedWrite = false;
							}
						} else {
							humanApprovedWrite = true;
						}
					}
				}
			} catch {
				humanApprovedWrite = false;
			}
		}

		if (!humanApprovedWrite) {
			const hint =
				session.credential === "oauth" &&
				session.scopes.includes("mcp:read") &&
				required.kind === "write" &&
				!required.scope.startsWith("chats:")
					? ' Call fabric_request_authority with providerKey "fabric" and accessLevel "WRITE" to request human approval.'
					: "";
			return {
				ok: false,
				result: errorResult(
					`This ${credentialSubject(session.credential)} does not have the "${required.scope}" scope required by ${toolName}.${hint}`,
				),
			};
		}
	}

	if (invalid) {
		return invalid();
	}

	// The durable envelope reads these from the original request.
	const { _durable, _idempotencyKey, ...args } = bound.args;
	return { ok: true, context: { toolName, args, session } };
}

/**
 * Execute a platform handler after {@link authorizePlatformToolCall} succeeds.
 * All DB imports are dynamic to avoid pulling Prisma into the module scope.
 */
export async function executeAuthorizedPlatformToolCall({
	toolName,
	args,
	session,
}: AuthorizedPlatformToolCall): Promise<ToolCallResult> {
	try {
		switch (toolName) {
			case "fabric_get_identity":
				return await handleGetIdentity(session);
			case "fabric_list_organizations":
				return await handleListOrganizations(session);
			case "fabric_switch_organization":
				return await handleSwitchOrganization(args, session);
			case "fabric_create_project":
				return await handleCreateProject(args, session);
			case "fabric_update_project":
				return await handleUpdateProject(args, session);
			case "fabric_list_features":
				return await handleListFeatures(args, session);
			case "fabric_get_feature":
				return await handleGetFeature(args, session);
			case "fabric_get_feature_decisions":
				return await handleGetFeatureDecisions(args, session);
			case "fabric_get_feature_versions":
				return await handleGetFeatureVersions(args, session);
			case "fabric_get_project_statuses":
				return await handleGetProjectStatuses(args, session);
			case "fabric_update_feature_status":
				return await handleUpdateFeatureStatus(args, session);
			case "fabric_suggest_category_instruction":
				return await handleSuggestCategoryInstruction(args, session);
			case "fabric_complete_task":
				return await handleCompleteTask(args, session);
			case "fabric_create_feature_task":
				return await handleCreateFeatureTask(args, session);
			case "fabric_create_bug":
				return await handleCreateBug(args, session);
			case "fabric_create_feature":
				return await handleCreateFeature(args, session);
			case "fabric_update_task":
				return await handleUpdateTask(args, session);
			case "fabric_search_project_knowledge":
				return await handleSearchProjectKnowledge(args, session);
			case "fabric_search_project_settings":
				return await handleSearchProjectSettings(args, session);
			case "fabric_list_documents":
				return await handleListDocuments(args, session);
			case "fabric_get_document":
				return await handleGetDocument(args, session);
			case "fabric_create_document":
				return await handleCreateDocument(args, session);
			case "fabric_update_document":
				return await handleUpdateDocument(args, session);
			case "fabric_list_project_contexts":
				return await handleListProjectContexts(args, session);
			case "fabric_get_project_context":
				return await handleGetProjectContext(args, session);
			case "fabric_update_project_context":
				return await handleUpdateProjectContext(args, session);
			case "fabric_upsert_project_context":
				return await handleUpsertProjectContext(args, session);
			case "fabric_instruction_checks":
				return await handleGetInstructionChecks(args, session);
			case "fabric_propose_project_instruction_change":
				return await handleProposeProjectInstructionChange(
					args,
					session,
				);
			case "fabric_add_instruction_lesson":
				return await handleAddInstructionLesson(args, session);
			case "fabric_change_instructions":
				return await handleChangeInstructions(args, session);
			case "fabric_list_workspaces":
				return await handleListWorkspaces(args, session);
			case "fabric_get_workspace":
				return await handleGetWorkspace(args, session);
			case "fabric_get_workspace_document":
				return await handleGetWorkspaceDocument(args, session);
			case "fabric_query_workspace":
				return await handleQueryWorkspace(args, session);
			case "fabric_list_chats":
				return await handleListChats(args, session);
			case "fabric_request_authority":
				return await handleRequestAuthority(args, session);
			// fabric_approve_authority is not an MCP tool — approval is human-only via Fabric UI/API
			case "fabric_revoke_authority":
				return await handleRevokeAuthority(args, session);
			case "fabric_check_authority":
				return await handleCheckAuthority(session);
			default: {
				const familyTool = FAMILY_HANDLERS.get(toolName);
				return familyTool
					? await familyTool(args, session)
					: errorResult(`Unknown platform tool: ${toolName}`);
			}
		}
	} catch (error) {
		console.error("[MCP Gateway] Platform tool error:", {
			toolName,
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
		// Deliberate refusals carry a message written for a person; anything
		// else (a database, storage or network failure) names internals that
		// are not the caller's to see, so it gets one generic sentence and the
		// detail stays in the server log above.
		const { aiConfigurationRefusalMessage } = await import(
			"@repo/temporal/ai-configuration-refusal"
		);
		return errorResult(
			aiConfigurationRefusalMessage(error) ??
				instructionRefusalMessage(error) ??
				`${toolName} failed because of an internal error. Nothing was confirmed; try again.`,
		);
	}
}

/** Authorize and execute one platform tool call. */
export async function executePlatformTool(
	toolName: string,
	requestedArgs: Record<string, unknown>,
	session: GatewaySession,
	transport: PlatformRefusalTransport = "mcp-gateway",
): Promise<ToolCallResult> {
	const authorization = await authorizePlatformToolCall(
		toolName,
		requestedArgs,
		session,
		transport,
	);
	return authorization.ok
		? executeAuthorizedPlatformToolCall(authorization.context)
		: authorization.result;
}

/**
 * Only the self-identity tool has no handler-level resource or permission
 * check. Other platform tools execute normally but bypass stored replay until
 * their live handler authority can be factored into the preflight above.
 */
export function platformToolReplayAllowed(toolName: string): boolean {
	return toolName === "fabric_get_identity";
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * `errorResult`, plus the project's current repository-sync configuration
 * (Fizzy #2709 review) — for a refusal that is specifically "nothing
 * published", where the caller may still want to know what repository the
 * project would publish from.
 */
function errorResultWithRepository(
	message: string,
	repository: PublishedInstructionRepositoryConfig | null,
): ToolCallResult {
	return {
		content: [
			{
				type: "text",
				text: JSON.stringify({ error: message, repository }),
			},
		],
		isError: true,
	};
}

/**
 * Build XOR tenant filter. Returns a discriminated union rather than a widened
 * `organizationId: string | null` so it satisfies query helpers that type their
 * tenant argument as the union (e.g. `listDecisionLogThreads`).
 */
function tenantFilter(session: GatewaySession) {
	return session.organizationId
		? { organizationId: session.organizationId, userId: session.userId }
		: { organizationId: null, userId: session.userId };
}

// ─── Identity Handlers ──────────────────────────────────────────────────────

/**
 * The organizations this session may be told about. A credential whose tenant
 * is fixed (an organization key, an OAuth sign-in) sees only that tenant: it
 * was issued for one organization, and its person's other memberships are not
 * part of what it was given.
 */
async function listVisibleOrganizations(session: GatewaySession) {
	const { db } = await import("@repo/database");

	const memberships = await db.member.findMany({
		where: {
			userId: session.userId,
			...(isOrganizationBoundCredential(session.credential)
				? { organizationId: session.organizationId ?? "" }
				: {}),
		},
		include: {
			organization: { select: { id: true, name: true, slug: true } },
		},
	});

	return memberships.map((m) => ({
		id: m.organization.id,
		name: m.organization.name,
		slug: m.organization.slug,
		role: m.role,
	}));
}

async function handleGetIdentity(
	session: GatewaySession,
): Promise<ToolCallResult> {
	const organizations = await listVisibleOrganizations(session);

	return jsonResult({
		userId: session.userId,
		userName: session.userName,
		email: session.email,
		role: session.role,
		organizationId: session.organizationId,
		organizationName: session.organizationId
			? (organizations.find((o) => o.id === session.organizationId)
					?.name ?? null)
			: null,
		// One value, written as a literal rather than a ternary so no reader
		// has to work out which branch is dead. Both key-authenticated entry
		// points resolve an organization before a session exists, and
		// fabric_switch_organization refuses a null one, so nothing a caller
		// can do produces a personal session. `organizationId` above stays the
		// authoritative field: the one path that can still carry a null one is
		// a browser session sitting in personal context, which is out of scope
		// here until personal context is removed, and it reports that null.
		mode: "organization" as const,
		organizations,
	});
}

async function handleListOrganizations(
	session: GatewaySession,
): Promise<ToolCallResult> {
	const organizations = await listVisibleOrganizations(session);

	return jsonResult({
		organizations,
		count: organizations.length,
		activeOrganizationId: session.organizationId,
	});
}

async function handleSwitchOrganization(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const organizationId = (args.organizationId as string | null) ?? null;

	// A null organization used to mean "back to personal context". It no
	// longer means anything: every session runs inside exactly one
	// organization, so there is no context to go back to (R5). The refusal
	// names the reason rather than reading as a validation slip, because the
	// caller is a model that will otherwise retry the same call.
	if (!organizationId) {
		return errorResult(
			"organizationId is required. Fabric is organization-only: a session always runs inside one organization, and there is no personal context to switch back to. " +
				"Call fabric_list_organizations and pass one of the organization IDs it returns.",
		);
	}

	// An organization key names its tenant in the key record, and the protocol
	// routes already refuse to let a request header move it. This tool was the
	// way around that: it checks the *creator's* memberships, so a key issued
	// for one organization could be walked into any other its creator belongs
	// to — which made the key's `organizationId` look like a boundary while
	// being a starting position. A key issued for an organization belongs to
	// that organization; callers who need to move between tenants authenticate
	// as themselves.
	if (isOrganizationBoundCredential(session.credential)) {
		return errorResult(
			session.credential === "oauth"
				? "This agent signed in for a single organization and cannot switch to another. " +
						"Sign in again and choose the organization you want."
				: session.credential === "service"
					? "This agent run acts in a single organization and cannot switch to another."
					: "This API key is issued for a single organization and cannot switch to another. " +
						"Use a key issued for the organization you want, or authenticate as yourself.",
		);
	}

	// Same verifier the protocol routes use on a caller-supplied
	// organization, so the two selectors cannot drift into disagreeing
	// about who is a member of what.
	const { db, isOrganizationMember } = await import("@repo/database");
	if (!(await isOrganizationMember(session.userId, organizationId))) {
		return errorResult(
			`Access denied: you are not a member of organization ${organizationId}`,
		);
	}

	// Persist last-active BEFORE moving the session, and from here rather
	// than through the oRPC procedure that owns the browser switcher — this
	// handler has no request context to call it with.
	//
	// The session and the shared resolver must not disagree about the same
	// caller. Both protocol entry points now re-resolve the organization on
	// every request and keep a stored session only while it still equals that
	// answer; the resolver's answer for a multi-organization caller IS
	// `User.lastActiveOrganizationId`. So a switch that moved only the
	// in-memory session would be undone by the next request — the resolver
	// would return the unchanged last-active, the session would no longer
	// match, and it would be dropped and reissued in the organization the
	// caller just switched away from. Writing first also means a failed write
	// leaves the session where it was instead of stranding it somewhere the
	// resolver will not agree with.
	await db.user.update({
		where: { id: session.userId },
		data: { lastActiveOrganizationId: organizationId },
	});

	// Update the session — the caller (gateway route) will persist this
	const previousOrgId = session.organizationId;
	session.organizationId = organizationId;

	return jsonResult({
		success: true,
		previousOrganizationId: previousOrgId,
		newOrganizationId: organizationId,
		mode: "organization" as const,
	});
}

// ─── Project Handlers ───────────────────────────────────────────────────────

/**
 * Metadata for direct repository or published uploaded instructions.
 *
 * Direct repositories have a separate source discriminator and no snapshot
 * digest. `published: false` means no uploaded version is available. An absent
 * field means the credential was not permitted to look.
 */
type CodingInstructionsField =
	| {
			published: true;
			version: number;
			fileCount: number;
			digest: string;
			publishedAt: Date | null;
	  }
	| { published: false }
	| {
			source: "repository";
			repository: {
				provider: string;
				host: string;
				path: string;
				cloneUrl: string | null;
				ref: string;
				rootPath: string;
				generation: number;
			} | null;
	  };

/**
 * Advertises each project's published coding instructions on the project
 * response itself, so a connected agent discovers them without being told a
 * project has any.
 *
 * Gated on the SAME scope as `fabric_get_project_instruction_bundle`, through
 * the same `TOOL_SCOPES`/`scopeSatisfied` machinery `executePlatformTool` uses
 * — not a second copy of the rule. A key that holds only `projects:read` can
 * reach these two tools but not the instruction tools, so it gets no
 * `codingInstructions` key at all: metadata about a surface a key may not read
 * is still metadata about it, and an absent key is the honest shape for
 * "not permitted to look" (`published: false` would be a claim).
 *
 * One query for the whole page, and only when the scope check passes.
 */
async function attachCodingInstructions<T extends { id: string }>(
	projects: T[],
	session: GatewaySession,
): Promise<Array<T & { codingInstructions?: CodingInstructionsField }>> {
	const required =
		TOOL_SCOPES.fabric_get_project_instruction_bundle ??
		UNMAPPED_TOOL_SCOPE;
	if (
		projects.length === 0 ||
		!scopeSatisfied(session.scopes, required, session.credential)
	) {
		return projects;
	}
	const { getInstructionSummariesForProjects } = await import(
		"@repo/database"
	);
	const projectIds = projects.map((project) => project.id);
	const summaries = await getInstructionSummariesForProjects(projectIds);
	const readableProjects = new Set(
		(
			await Promise.all(
				projects.map(async (project) =>
					(await callerCanReadInstructions(project.id, session))
						? project.id
						: null,
				),
			)
		).filter((projectId): projectId is string => projectId !== null),
	);
	return projects.map((project) => {
		if (!readableProjects.has(project.id)) {
			return project;
		}
		const summary = summaries.get(project.id) ?? null;
		if (summary && "source" in summary) {
			return {
				...project,
				codingInstructions: summary,
			};
		}
		return {
			...project,
			codingInstructions: summary
				? { published: true as const, ...summary }
				: { published: false as const },
		};
	});
}

/** The fields of a project every listing and lookup of one returns. */
function projectListing(project: {
	id: string;
	name: string;
	description: string | null;
	status: string;
	heroEmojis: string[];
	createdAt: Date;
	updatedAt: Date;
}) {
	return {
		id: project.id,
		name: project.name,
		description: project.description,
		status: project.status,
		heroEmojis: project.heroEmojis,
		createdAt: project.createdAt,
		updatedAt: project.updatedAt,
	};
}

async function handleListProjects(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	// A session bound or pinned to one project lists that project and no other.
	const boundId = boundProjectId(session) ?? pinnedProjectId(session);
	if (
		session.pageProjectId !== undefined &&
		!sessionMayReachProject(session, session.pageProjectId)
	) {
		return errorResult("Project not found or access denied");
	}
	if (boundId !== null && session.pageProjectId === undefined) {
		const { getProjectSummaryById } = await import("@repo/database");
		const project = await getProjectSummaryById(
			boundId,
			session.userId,
			session.organizationId || undefined,
		);
		const projects = project ? [projectListing(project)] : [];
		return jsonResult({
			projects: await attachCodingInstructions(projects, session),
			total: projects.length,
			hasMore: false,
		});
	}

	const { listProjects } = await import("@repo/database");

	const result = await listProjects({
		userId: session.userId,
		organizationId: session.organizationId || undefined,
		...(session.pageProjectId !== undefined
			? { projectId: session.pageProjectId }
			: {}),
		status: args.status as "ACTIVE" | "ARCHIVED" | "COMPLETED" | undefined,
		search: args.search as string | undefined,
		limit: Math.min((args.limit as number) ?? 20, 50),
		offset: (args.offset as number) ?? 0,
	});

	return jsonResult({
		projects: await attachCodingInstructions(
			result.projects.map(projectListing),
			session,
		),
		total: result.total,
		hasMore: result.hasMore,
	});
}

async function handleGetProject(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { getProjectSummaryById } = await import("@repo/database");

	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}

	// This lookup goes straight to the summary query and not through the
	// project-access helpers, so a bound session's project is asked here.
	if (!sessionMayReachProject(session, projectId)) {
		return errorResult("Project not found or access denied");
	}

	// getProjectById enforces tenant isolation via userId + organizationId
	const project = await getProjectSummaryById(
		projectId,
		session.userId,
		session.organizationId || undefined,
	);
	if (!project) {
		return errorResult("Project not found or access denied");
	}

	const [withInstructions] = await attachCodingInstructions(
		[projectListing(project)],
		session,
	);
	return jsonResult(withInstructions);
}

async function handleCreateProject(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { createProject, canCreateProjectInOrganization } = await import(
		"@repo/database"
	);

	const name = args.name as string;
	if (!name) {
		return errorResult("name is required");
	}

	// This handler had no authorization at all — a name check, then a write.
	// Its oRPC counterpart gates on PROJECT_CREATE, which the viewer role does
	// not hold, so the tool let through exactly the callers the UI refuses.
	// Asked at the organization level rather than the project level because
	// there is no project yet to have a role on.
	if (!session.organizationId) {
		return errorResult(
			"No organization in this session. Call fabric_list_organizations and switch into one first.",
		);
	}
	if (
		!(await canCreateProjectInOrganization(
			session.userId,
			session.organizationId,
		))
	) {
		return errorResult(
			"No permission to create projects in this organization",
		);
	}

	const project = await createProject({
		name,
		description: (args.description as string) ?? undefined,
		userId: session.userId,
		organizationId: session.organizationId || undefined,
	});

	return jsonResult({
		id: project.id,
		name: project.name,
		message: `Project "${project.name}" created successfully`,
	});
}

/** The project name bound of the app's own update procedure. */
const PROJECT_NAME_MAX_LENGTH = 255;

async function handleUpdateProject(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { updateProject } = await import("@repo/database");

	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}

	// The tool once advertised `status` and never applied it. A client still
	// sending it, or sending nothing this tool changes, gets told so rather
	// than a success for a change that did not happen.
	if (args.status !== undefined) {
		return errorResult(
			"fabric_update_project does not change a project's status; change it in the Fabric app",
		);
	}
	if (args.name === undefined && args.description === undefined) {
		return errorResult(
			"Nothing to update: pass name, description, or both",
		);
	}

	// The bounds the app's own project update enforces
	// (`packages/api/modules/projects/procedures/update-project.ts`), so a key
	// cannot store a name or description the browser would refuse. A blank
	// name is refused as the project title editor and the v1 REST route
	// (`packages/api/modules/v1/projects.ts`) refuse it; the value is stored
	// as sent, as the app stores it.
	const { name, description } = args;
	if (
		name !== undefined &&
		(typeof name !== "string" ||
			name.trim().length === 0 ||
			name.length > PROJECT_NAME_MAX_LENGTH)
	) {
		return errorResult(
			`name must be a non-empty string of at most ${PROJECT_NAME_MAX_LENGTH} characters`,
		);
	}
	if (
		description !== undefined &&
		(typeof description !== "string" ||
			description.length > INPUT_BOUNDS.description)
	) {
		return errorResult(
			`description must be a string of at most ${INPUT_BOUNDS.description} characters`,
		);
	}

	// The shared write resolver, so this write gets the same PROJECT_UPDATE
	// check, discovery boundary and organization-key binding as every other
	// project write here. The write is tenant-filtered, so it needs the
	// project's HOSTING organization: without it `updateProject` filters on
	// `organizationId: null` and matches no organization project at all.
	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"PROJECT_UPDATE",
	);
	if (access.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access.status === "forbidden") {
		return errorResult("No edit permission for this project");
	}
	// A project with no hosting organization is the fail-closed arm, which
	// the app's update refuses too (`requireProjectOrganization`).
	const hostOrganizationId = access.organizationId;
	if (!hostOrganizationId) {
		return errorResult("Project not found or access denied");
	}

	const data = {
		...(name !== undefined ? { name } : {}),
		...(description !== undefined ? { description } : {}),
	};
	const updated = await updateProject(
		projectId,
		session.userId,
		data,
		hostOrganizationId,
	);

	// Audit row, the same action the app's update writes. See
	// {@link gatewayAuditRequest} for why a synthetic request context is safe here;
	// `recordAuditFromRequest` never throws. The description text stays out of
	// the row: only which fields changed.
	await recordProjectUpdatedAudit(
		session,
		hostOrganizationId,
		updated,
		Object.keys(data),
	);

	return jsonResult({
		id: updated.id,
		name: updated.name,
		message: `Project "${updated.name}" updated successfully`,
	});
}

async function recordProjectUpdatedAudit(
	session: GatewaySession,
	organizationId: string,
	project: { id: string; name: string },
	changedFields: string[],
): Promise<void> {
	try {
		const { recordAuditFromRequest } = await import("@repo/api/lib/audit");
		recordAuditFromRequest(gatewayAuditRequest(session), {
			action: "project.updated",
			category: "project",
			actor: parlumeAuditActor(session),
			organizationId,
			projectId: project.id,
			resource: {
				type: "project",
				id: project.id,
				name: project.name,
			},
			metadata: { changedFields, via: "mcp-gateway" },
		});
	} catch (error) {
		console.warn("[MCP Gateway] project.updated audit failed:", {
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
	}
}

// ─── Feature (Story) Handlers ───────────────────────────────────────────────

async function handleListFeatures(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listStorySummaries } = await import("@repo/database");

	if (typeof args.projectId !== "string" || !args.projectId.trim()) {
		return errorResult(
			"projectId is required and must be a non-empty string — get one from fabric_list_projects",
		);
	}
	const projectId = args.projectId.trim();

	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}

	// The query below is scoped to the project checked above.
	if (
		args.kind !== undefined &&
		!STORY_KINDS.includes(args.kind as StoryKindValue)
	) {
		return errorResult(
			`kind must be one of ${STORY_KINDS.join(", ")} (received ${JSON.stringify(args.kind)}). Omit it to return all.`,
		);
	}

	const limit = Math.min((args.limit as number) ?? 50, 100);
	const offset = (args.offset as number) ?? 0;
	const assignedToMe = args.assignedToMe === true || args.assigneeId === "me";
	const targetAssigneeId = assignedToMe
		? session.userId
		: typeof args.assigneeId === "string" && args.assigneeId.trim()
			? args.assigneeId.trim()
			: undefined;

	const { stories, total } = await listStorySummaries({
		projectId,
		statusId: args.statusId as string | undefined,
		draftingStage: args.draftingStage as
			| "PLACEHOLDER"
			| "PASSIVE_ANALYSIS"
			| "ACTIVE_ANALYSIS"
			| "SANITY_CHECK"
			| "DRAFT"
			| "PUBLISHED"
			| "DECLINED"
			| "CLOSED"
			| undefined,
		priority: args.priority as
			| "P0_CRITICAL"
			| "P1_HIGH"
			| "P2_MEDIUM"
			| "P3_LOW"
			| undefined,
		// Omitted => both features and bugs, which is what this tool has always
		// returned; the filter only makes the split addressable.
		kind: args.kind as StoryKindValue | undefined,
		assigneeId: targetAssigneeId,
		search: args.search as string | undefined,
		limit,
		offset,
	});

	return jsonResult({
		features: stories.map((s) => ({
			id: s.id,
			identifier: s.identifier,
			title: s.title,
			kind: s.kind,
			status: {
				id: s.status.id,
				name: s.status.name,
				color: s.status.color,
			},
			priority: s.priority,
			size: s.size,
			storyPoints: s.storyPoints,
			draftingStage: s.draftingStage,
			assigneeId: s.assigneeId,
			taskCount: s.taskCount,
			completedTaskCount: s.completedTaskCount,
			externalUrl: s.externalUrl,
			createdAt: s.createdAt,
			updatedAt: s.updatedAt,
		})),
		total,
		hasMore: offset + limit < total,
		...(assignedToMe ? { assignedToMe: true } : {}),
	});
}

/**
 * Whether this session's CREDENTIAL may act on a project hosted by
 * `hostOrganizationId`: the second question every project-scoped tool asks,
 * after the project-authoritative "can this user reach the project at all?".
 * The workspace tools ask it too, of the workspace's hosting organization —
 * see {@link resolveGatewayWorkspaceReadAccess}.
 *
 * That first answer (`getProjectAccessContext`, `resolveProjectAccess`) is
 * deliberately project-authoritative. An invited guest holds a `ProjectMember`
 * row and no membership in the host organization, and the app admits them
 * (ADR-018; the oRPC side resolves the hosting organization through
 * `resolveOrganizationId` in `packages/api/orpc/procedures.ts`), so a
 * membership-based check would refuse them a project they can open in the
 * browser. The same answer says nothing about the credential, though. An
 * `org_` key names its tenant in the key record and must never reach another
 * organization's project, guest grant or not: the REST twin's rule
 * (`packages/api/modules/v1/instructions.ts`, "An ORGANIZATION key stays bound
 * to its own organization"). Without it, a key issued for organization A whose
 * creator is a guest on a project hosted by B read and wrote B's data.
 *
 * A personal key and a browser session get no organization comparison, which
 * is the browser's own rule for the same person. A personal project (`null`
 * host) never matches an organization key, and an organization key that
 * somehow carries no organization matches nothing. Callers turn `false` into
 * their not-found refusal, never a forbidden one: a caller must not learn from
 * it that a project id exists in someone else's tenant.
 */
function credentialMayReachHost(
	session: GatewaySession,
	hostOrganizationId: string | null,
): boolean {
	if (!isOrganizationBoundCredential(session.credential)) {
		return true;
	}
	return (
		session.organizationId !== null &&
		hostOrganizationId === session.organizationId
	);
}

/**
 * The read gate for every project-scoped read tool: the caller's project
 * access plus the credential binding, or `null` when either refuses.
 *
 * Project access is `getProjectAccessContext`, the single query
 * `hasProjectAccess` wraps, so this costs nothing extra and also yields the
 * project's hosting organization — which {@link credentialMayReachHost} needs,
 * and which `hasProjectAccess` discards (it ignores its organization argument
 * entirely).
 */
async function resolveGatewayProjectReadAccess(
	projectId: string,
	session: GatewaySession,
): Promise<{ organizationId: string | null } | null> {
	// A session bound to one project reaches that project alone, including
	// through a feature, document or context id that resolves to another.
	if (!sessionMayReachProject(session, projectId)) {
		return null;
	}
	const { getProjectAccessContext, isProjectSoftDeleted } = await import(
		"@repo/database"
	);
	const access = await getProjectAccessContext(projectId, session.userId);
	if (!access || !credentialMayReachHost(session, access.organizationId)) {
		return null;
	}
	// A project in the trash is gone as far as an agent is concerned: the web
	// app keeps resolving it for restore, but nothing here should read or
	// change it, and the refusal is the same one a missing project gets.
	if (await isProjectSoftDeleted(projectId)) {
		return null;
	}
	if (!(await hostOrganizationIsLive(access.organizationId))) {
		return null;
	}
	return access;
}

/**
 * Whether a project's hosting organization is outside its deletion window.
 * The app's project gate refuses a project whose organization is being
 * deleted, for reads and writes alike (`assertProjectPermission` in
 * `packages/api/orpc/middleware/require-permission.ts`), and so does every
 * gateway project gate. The MCP route checks only that the SESSION's
 * organization is live, and a guest's session sits in another, live one.
 *
 * Asked only after the credential binding, so an organization key never
 * learns anything about another organization from it. A project with no
 * hosting organization has none to be deleted; each caller has its own
 * fail-closed arm for that case.
 */
async function hostOrganizationIsLive(
	organizationId: string | null,
): Promise<boolean> {
	if (!organizationId) {
		return true;
	}
	const { isOrganizationLive } = await import("@repo/database");
	return isOrganizationLive(organizationId);
}

/**
 * The project gate for the report tools: {@link resolveGatewayProjectReadAccess},
 * or an admin or owner of the project's organization, who inherits Project
 * Editor on its reports without a project row. The session's project binding
 * and the credential binding hold for them too, and a project in the trash is
 * not found.
 */
async function resolveGatewayReportProjectAccess(
	projectId: string,
	session: GatewaySession,
): Promise<{ organizationId: string | null } | null> {
	const access = await resolveGatewayProjectReadAccess(projectId, session);
	if (access || !sessionMayReachProject(session, projectId)) {
		return access;
	}
	const { getReportAdminProjectOrganization } = await import(
		"@repo/database"
	);
	const administered = await getReportAdminProjectOrganization(
		projectId,
		session.userId,
	);
	return administered &&
		credentialMayReachHost(session, administered.organizationId) &&
		(await hostOrganizationIsLive(administered.organizationId))
		? administered
		: null;
}

/** {@link resolveGatewayProjectReadAccess} for a handler that needs only the yes/no. */
async function hasGatewayProjectAccess(
	projectId: string,
	session: GatewaySession,
): Promise<boolean> {
	return (await resolveGatewayProjectReadAccess(projectId, session)) !== null;
}

/**
 * The read gate for every workspace tool: the caller's workspace access plus
 * the credential binding, or `null` when either refuses.
 *
 * A workspace is not a project. It has no guests — access to an organization
 * workspace requires membership in that organization first
 * (`getWorkspaceAccessContext`) — so there is no invited-guest path to keep
 * open here. The credential rule is the same one, though: an `org_` key names
 * its tenant in the key record and never reaches another organization's
 * workspace, even one its creator is a member of. Workspace access answers
 * only "can this user open the workspace"; `hasWorkspaceAccess` takes no
 * organization at all, so without {@link credentialMayReachHost} a key issued
 * for organization A whose creator also holds a role on a workspace in B read
 * B's workspace.
 *
 * `getWorkspaceAccessContext` is the single query `hasWorkspaceAccess` wraps,
 * so this costs nothing extra and also yields the workspace's hosting
 * organization. Callers turn `null` into their not-found refusal, never a
 * forbidden one: a caller must not learn from it that a workspace id exists in
 * someone else's tenant.
 */
async function resolveGatewayWorkspaceReadAccess(
	workspaceId: string,
	session: GatewaySession,
): Promise<{ organizationId: string | null } | null> {
	const { getWorkspaceAccessContext } = await import("@repo/database");
	const access = await getWorkspaceAccessContext(workspaceId, session.userId);
	if (!access || !credentialMayReachHost(session, access.organizationId)) {
		return null;
	}
	return access;
}

/**
 * Resolve visibility and write permission from the same authoritative project
 * access result. A caller outside the narrower project-discovery boundary, or
 * holding a credential that may not reach the project's organization, remains
 * indistinguishable from a missing project; a caller who may see the project
 * but lacks the requested permission gets the existing explicit refusal. The
 * owner shortcut matches the oRPC gate.
 *
 * One write resolver, not two: this is
 * {@link resolveGatewayProjectWriteAccessWithHost} without the tenant.
 */
async function resolveGatewayProjectWriteAccess(
	projectId: string,
	session: GatewaySession,
	permission: GatewayWritePermission,
): Promise<"allowed" | "not-found" | "forbidden"> {
	return (
		await resolveGatewayProjectWriteAccessWithHost(
			projectId,
			session,
			permission,
		)
	).status;
}

type GatewayWritePermission =
	| "PROJECT_UPDATE"
	| "PUBLISHING_TOPIC_READ"
	| "PUBLISHING_TOPIC_UPDATE"
	| "STORY_UPDATE"
	| "STORY_READ"
	| "CONTEXT_READ"
	| "CONTEXT_CREATE"
	| "CONTEXT_UPDATE"
	| "INSTRUCTION_CREATE"
	| "INSTRUCTION_READ"
	| "INSTRUCTION_UPDATE"
	| "PROJECT_SETTINGS_EDIT";

/**
 * {@link resolveGatewayProjectWriteAccess}, plus the tenant to write under —
 * for a handler whose write is tenant-filtered rather than keyed on the
 * project alone.
 *
 * The tenant is the project's HOSTING organization, read fresh from the same
 * `resolveProjectAccess` answer that decided the permission — not
 * `session.organizationId`. The two differ for an invited project guest: their
 * session sits in their own organization while the project lives in another,
 * and the app lets them edit it because the oRPC side resolves the middleware's
 * `effectiveWriteOrgId`, the hosting organization
 * (`packages/api/orpc/procedures.ts` `resolveOrganizationId`). Filtering by the
 * session's organization refused them here what the browser grants them.
 *
 * The organization-key binding is then explicit rather than an accident of
 * that filter — {@link credentialMayReachHost}, the rule every project-scoped
 * tool applies. It runs before the permission check, so an `org_` key learns
 * nothing about another organization's project from a forbidden refusal.
 *
 * A hosting organization in its deletion window counts as gone
 * ({@link hostOrganizationIsLive}), checked before the permission so the
 * answer is not found, never forbidden.
 */
async function resolveGatewayProjectWriteAccessWithHost(
	projectId: string,
	session: GatewaySession,
	permission: GatewayWritePermission,
): Promise<
	| { status: "allowed"; organizationId: string | null }
	| { status: "not-found" }
	| { status: "forbidden" }
> {
	if (!sessionMayReachProject(session, projectId)) {
		return { status: "not-found" };
	}
	const {
		hasPermission,
		isProjectSoftDeleted,
		Permissions,
		resolveProjectAccess,
	} = await import("@repo/database");
	const access = await resolveProjectAccess(projectId, session.userId);
	if (!access || !access.isVisible) {
		return { status: "not-found" };
	}
	if (!credentialMayReachHost(session, access.organizationId)) {
		return { status: "not-found" };
	}
	if (await isProjectSoftDeleted(projectId)) {
		return { status: "not-found" };
	}
	if (!(await hostOrganizationIsLive(access.organizationId))) {
		return { status: "not-found" };
	}
	if (
		access.source !== "owner" &&
		!hasPermission(access.permissions, Permissions[permission])
	) {
		return { status: "forbidden" };
	}
	return { status: "allowed", organizationId: access.organizationId };
}

async function handleGetFeature(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { getVisibleStoryById } = await import("@repo/database");

	const featureId = args.featureId as string;
	const projectId = args.projectId as string;
	if (!featureId) {
		return errorResult("featureId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}

	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}

	const story = await getVisibleStoryById(featureId, projectId);
	if (!story) {
		return errorResult("Feature not found");
	}

	// Find latest coding run with PR info (across story-level and task-level runs)
	const latestRun = [
		...(story.codingRuns ?? []),
		...story.tasks.flatMap((t) => t.codingRuns ?? []),
	].sort(
		(a, b) =>
			new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
	)[0];

	return jsonResult({
		id: story.id,
		projectId: story.projectId,
		identifier: story.identifier,
		title: story.title,
		description: story.description,
		acceptanceCriteria: story.acceptanceCriteria,
		status: {
			id: story.status.id,
			name: story.status.name,
			color: story.status.color,
			isFinal: story.status.isFinal,
		},
		priority: story.priority,
		size: story.size,
		storyPoints: story.storyPoints,
		draftingStage: story.draftingStage,
		maturationStatus: story.maturationStatus,
		assigneeId: story.assigneeId,
		externalId: story.externalId,
		externalUrl: story.externalUrl,
		// Whether the linked PM-tool card still reflects this spec. Auto-sync is
		// off by default, so a card is a snapshot of the last manual push rather
		// than a live mirror — without this an agent reads the card as current.
		pmSync: {
			autoSyncEnabled: story.pmAutoSyncEnabled,
			lastSyncedStatusId: story.lastSyncedStatusId,
			statusDrifted:
				story.lastSyncedStatusId !== null &&
				story.lastSyncedStatusId !== story.statusId,
		},
		tasks: story.tasks.map((t) => ({
			id: t.id,
			identifier: t.identifier,
			title: t.title,
			description: t.description,
			isCompleted: t.isCompleted,
			estimatedHours: t.estimatedHours,
			assignedAgentId: t.assignedAgentId,
			repositoryUrl: t.repositoryUrl,
			repositoryOwner: t.repositoryOwner,
			repositoryName: t.repositoryName,
			targetBranch: t.targetBranch,
			subtasks: t.subtasks.map((st) => ({
				id: st.id,
				title: st.title,
				isCompleted: st.isCompleted,
			})),
		})),
		latestCodingRun: latestRun
			? {
					status: latestRun.status,
					pullRequestUrl: latestRun.pullRequestUrl,
					pullRequestNumber: latestRun.pullRequestNumber,
					provider: latestRun.provider,
					createdAt: latestRun.createdAt,
				}
			: null,
		createdAt: story.createdAt,
		updatedAt: story.updatedAt,
	});
}

/**
 * The Decision Log behind a feature. `listDecisionLogThreads` already drops
 * soft-deleted rows and threads roots with their replies, so this handler only
 * resolves the tenant filter, checks access and shapes the response.
 *
 * Superseded turns are excluded: this tool answers a model, and an amended
 * answer is retracted, so returning it alongside its replacement would present
 * two competing decisions for one question.
 */
async function handleGetFeatureDecisions(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { getStorySummaryById, listDecisionLogThreads } = await import(
		"@repo/database"
	);

	const featureId = args.featureId as string;
	const projectId = args.projectId as string;
	if (!featureId) {
		return errorResult("featureId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}

	// The resolving form of the read gate: decision rows are written under
	// the project's hosting organization, so the filter below must use that
	// and not the caller's session organization, which differs for an
	// invited guest. Null, or an empty stored value, only for an org-less
	// project, which then reads the caller's own rows.
	const access = await resolveGatewayProjectReadAccess(projectId, session);
	if (!access) {
		return errorResult("Project not found or access denied");
	}

	const story = await getStorySummaryById(featureId, projectId);
	if (!story) {
		return errorResult("Feature not found");
	}

	const threads = await listDecisionLogThreads({
		tenantFilter: {
			organizationId: access.organizationId || null,
			userId: session.userId,
		},
		projectId,
		userStoryId: story.id,
		excludeSuperseded: true,
	});

	const statusFilter = args.status as string | undefined;
	const selected = statusFilter
		? threads.filter((t) => t.root.status === statusFilter)
		: threads;

	return jsonResult({
		featureId,
		identifier: story.identifier,
		maturationStatus: story.maturationStatus,
		totalThreads: threads.length,
		openThreads: threads.filter((t) => t.root.status === "OPEN").length,
		// Surfaced as a count so a caller sees at a glance whether a person ever
		// weighed in — an all-AI_CONFIRMED log reads as "decided" but is not.
		humanAuthoredThreads: threads.filter((t) => t.root.source === "HUMAN")
			.length,
		threads: selected.map((thread) => ({
			id: thread.root.id,
			status: thread.root.status,
			topic: thread.root.topic,
			impactedSection: thread.root.impactedSection,
			summary: thread.root.summary,
			content: thread.root.content,
			authorType: thread.root.authorType,
			authorName: thread.root.authorName,
			source: thread.root.source,
			decidedBy: thread.root.decidedBy,
			sourceProvenance: thread.root.sourceProvenance,
			createdAt: thread.root.createdAt,
			replies: thread.replies.map((reply) => ({
				id: reply.id,
				content: reply.content,
				summary: reply.summary,
				authorType: reply.authorType,
				authorName: reply.authorName,
				source: reply.source,
				answerSource: reply.answerSource,
				decidedBy: reply.decidedBy,
				createdAt: reply.createdAt,
			})),
		})),
	});
}

/**
 * Revision history. Bodies are `@db.Text` and a mature spec runs to tens of KB,
 * so the list carries metadata only and a full revision is opt-in via `version`.
 */
async function handleGetFeatureVersions(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { getFeatureVersion, getFeatureVersions, getStorySummaryById } =
		await import("@repo/database");

	const featureId = args.featureId as string;
	const projectId = args.projectId as string;
	if (!featureId) {
		return errorResult("featureId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}

	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}

	const story = await getStorySummaryById(featureId, projectId);
	if (!story) {
		return errorResult("Feature not found");
	}

	if (args.version !== undefined) {
		const requested = Number(args.version);
		const full = await getFeatureVersion(story.id, requested, projectId);
		if (!full) {
			return errorResult(
				`Version ${requested} not found for this feature`,
			);
		}
		return jsonResult({
			featureId,
			identifier: story.identifier,
			version: {
				version: full.version,
				createdAt: full.createdAt,
				draftingStage: full.draftingStage,
				changedBy: full.changedBy,
				changeDescription: full.changeDescription,
				changeSummary: full.changeSummary,
				description: full.description,
				acceptanceCriteria: full.acceptanceCriteria,
				summaryDigestSnapshot: full.summaryDigestSnapshot,
				workingNotesSnapshot: full.workingNotesSnapshot,
			},
		});
	}

	const { versions, total, hasMore } = await getFeatureVersions(
		story.id,
		projectId,
		Math.min((args.limit as number) ?? 20, 50),
		(args.offset as number) ?? 0,
	);

	return jsonResult({
		featureId,
		identifier: story.identifier,
		total,
		hasMore,
		versions: versions.map((version) => ({
			version: version.version,
			createdAt: version.createdAt,
			draftingStage: version.draftingStage,
			changedBy: version.changedBy,
			changeDescription: version.changeDescription,
			changeSummary: version.changeSummary,
		})),
	});
}

async function handleGetProjectStatuses(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listStoryStatuses } = await import("@repo/database");

	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}

	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}

	const statuses = await listStoryStatuses(projectId);
	return jsonResult({ statuses });
}

async function handleUpdateFeatureStatus(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { moveStory, StoryMoveTargetNotFoundError } = await import(
		"@repo/database"
	);

	const featureId = args.featureId as string;
	const projectId = args.projectId as string;
	const statusId = args.statusId as string;
	if (!featureId) {
		return errorResult("featureId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}
	if (!statusId) {
		return errorResult("statusId is required");
	}

	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"PROJECT_UPDATE",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access === "forbidden") {
		return errorResult("No edit permission for this project");
	}

	let updated: Awaited<ReturnType<typeof moveStory>>;
	try {
		updated = await moveStory(featureId, projectId, statusId, undefined, {
			lastEditedByName: session.userName,
			lastEditedSource: "MANUAL",
		});
	} catch (error) {
		if (error instanceof StoryMoveTargetNotFoundError) {
			return errorResult(error.message);
		}
		throw error;
	}
	return jsonResult({
		success: true,
		featureId: updated.id,
		newStatus: { id: updated.status.id, name: updated.status.name },
	});
}

async function handleListCategories(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listStoryCategories } = await import("@repo/database");
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	if (!projectId) {
		return errorResult("projectId is required");
	}
	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}
	return jsonResult({ categories: await listStoryCategories(projectId) });
}

async function handleResolveCategoryValue(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { resolveStoryCategoryValue, StoryCategoryError } = await import(
		"@repo/database"
	);
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const categoryKey =
		typeof args.categoryKey === "string" ? args.categoryKey.trim() : "";
	const name = typeof args.name === "string" ? args.name.trim() : "";
	if (!projectId || !categoryKey || !name) {
		return errorResult("projectId, categoryKey and name are required");
	}
	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}
	try {
		const value = await resolveStoryCategoryValue({
			projectId,
			categoryKey,
			name,
		});
		return jsonResult({ value });
	} catch (error) {
		if (error instanceof StoryCategoryError) {
			return errorResult(error.message);
		}
		throw error;
	}
}

async function handleSetFeatureCategories(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { setStoryCategoryValues, StoryCategoryError } = await import(
		"@repo/database"
	);
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const featureId =
		typeof args.featureId === "string" ? args.featureId.trim() : "";
	const categoryKey =
		typeof args.categoryKey === "string" ? args.categoryKey.trim() : "";
	if (!projectId || !featureId || !categoryKey) {
		return errorResult("projectId, featureId and categoryKey are required");
	}
	if (!Array.isArray(args.values) || args.values.length > 20) {
		return errorResult(
			"values must be an array of up to 20 { id } or { name }",
		);
	}
	const values: { id?: string; name?: string }[] = [];
	for (const item of args.values as Record<string, unknown>[]) {
		const id = typeof item?.id === "string" ? item.id : undefined;
		const name =
			typeof item?.name === "string" ? item.name.trim() : undefined;
		if (!id && !name) {
			return errorResult("each value needs an id or a name");
		}
		values.push({ id, name });
	}

	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"STORY_UPDATE",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access === "forbidden") {
		return errorResult("No edit permission for this project");
	}

	try {
		const result = await setStoryCategoryValues({
			projectId,
			storyId: featureId,
			categoryKey,
			values,
			allowCreate: args.allowCreate === true,
			actorId: session.userId,
			actorName: session.userName ?? null,
		});
		return jsonResult({ success: true, ...result });
	} catch (error) {
		if (error instanceof StoryCategoryError) {
			return errorResult(error.message);
		}
		throw error;
	}
}

async function handleFillFeatureCategories(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { db, StoryCategoryError } = await import("@repo/database");
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const featureId =
		typeof args.featureId === "string" ? args.featureId.trim() : "";
	if (!projectId || !featureId) {
		return errorResult("projectId and featureId are required");
	}
	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"STORY_UPDATE",
	);
	if (access.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access.status === "forbidden") {
		return errorResult("No edit permission for this project");
	}
	const story = await db.userStory.findFirst({
		where: { id: featureId, projectId },
		select: { id: true },
	});
	if (!story) {
		return errorResult("Feature not found");
	}
	const { fillStoryCategories } = await import(
		"@repo/temporal/story-category-classifier"
	);
	try {
		const results = await fillStoryCategories({
			projectId,
			organizationId: access.organizationId,
			userId: session.userId,
			storyIds: [story.id],
			categoryKeys: Array.isArray(args.categoryKeys)
				? args.categoryKeys.filter(
						(k): k is string => typeof k === "string",
					)
				: undefined,
			withProjectContext: true,
		});
		return jsonResult({ success: true, results });
	} catch (error) {
		if (error instanceof StoryCategoryError) {
			return errorResult(error.message);
		}
		throw error;
	}
}

async function handleRefillCategories(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"STORY_UPDATE",
	);
	if (access.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access.status === "forbidden") {
		return errorResult("No edit permission for this project");
	}
	if (!access.organizationId) {
		return errorResult("Project not found or access denied");
	}
	const { startStoryCategoryRefill } = await import(
		"@repo/api/modules/projects/lib/story-category-refill"
	);
	try {
		return jsonResult(
			await startStoryCategoryRefill({
				projectId,
				organizationId: access.organizationId,
				userId: session.userId,
				categoryKeys: Array.isArray(args.categoryKeys)
					? args.categoryKeys.filter(
							(k): k is string => typeof k === "string",
						)
					: undefined,
				includeClosed: args.includeClosed === true,
			}),
		);
	} catch (error) {
		const { ORPCError } = await import("@orpc/client");
		if (error instanceof ORPCError) {
			return errorResult(error.message);
		}
		throw error;
	}
}

function readProposalArgs(args: Record<string, unknown>) {
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const proposalId =
		typeof args.proposalId === "string" ? args.proposalId.trim() : "";
	return projectId && proposalId ? { projectId, proposalId } : null;
}

async function proposalErrorResult(error: unknown): Promise<ToolCallResult> {
	const { ORPCError } = await import("@orpc/client");
	if (error instanceof ORPCError) {
		return errorResult(error.message);
	}
	throw error;
}

async function handleInvestigateProposal(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const ids = readProposalArgs(args);
	if (!ids) {
		return errorResult("projectId and proposalId are required");
	}
	const access = await resolveGatewayProjectWriteAccessWithHost(
		ids.projectId,
		session,
		"STORY_UPDATE",
	);
	if (access.status === "forbidden") {
		return errorResult("No edit permission for this project");
	}
	if (access.status === "not-found" || !access.organizationId) {
		return errorResult("Project not found or access denied");
	}
	const { startProposalInvestigation } = await import(
		"@repo/api/modules/projects/lib/proposal-investigation"
	);
	try {
		const changeIndexes = Array.isArray(args.changeIndexes)
			? args.changeIndexes
					.filter(
						(i): i is number =>
							Number.isInteger(i) && (i as number) >= 0,
					)
					.slice(0, 50)
			: undefined;
		return jsonResult(
			await startProposalInvestigation({
				...ids,
				organizationId: access.organizationId,
				userId: session.userId,
				changeIndexes,
			}),
		);
	} catch (error) {
		return proposalErrorResult(error);
	}
}

async function handleGetProposalInvestigation(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const ids = readProposalArgs(args);
	if (!ids) {
		return errorResult("projectId and proposalId are required");
	}
	const access = await resolveGatewayProjectReadAccess(
		ids.projectId,
		session,
	);
	if (!access) {
		return errorResult("Project not found or access denied");
	}
	const { getProposalInvestigation } = await import(
		"@repo/api/modules/projects/lib/proposal-investigation"
	);
	try {
		return jsonResult(
			await getProposalInvestigation({
				...ids,
				organizationId: access.organizationId,
			}),
		);
	} catch (error) {
		return proposalErrorResult(error);
	}
}

function readFeatureArgs(args: Record<string, unknown>) {
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const storyId =
		typeof args.featureId === "string" ? args.featureId.trim() : "";
	return projectId && storyId ? { projectId, storyId } : null;
}

async function handlePreInvestigateFeature(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const ids = readFeatureArgs(args);
	if (!ids) {
		return errorResult("projectId and featureId are required");
	}
	const access = await resolveGatewayProjectWriteAccessWithHost(
		ids.projectId,
		session,
		"STORY_UPDATE",
	);
	if (access.status === "forbidden") {
		return errorResult("No edit permission for this project");
	}
	if (access.status === "not-found" || !access.organizationId) {
		return errorResult("Project not found or access denied");
	}
	const { startStoryPreInvestigation } = await import(
		"@repo/api/modules/projects/lib/story-pre-investigation"
	);
	try {
		return jsonResult(
			await startStoryPreInvestigation({
				...ids,
				organizationId: access.organizationId,
				userId: session.userId,
			}),
		);
	} catch (error) {
		return proposalErrorResult(error);
	}
}

async function handleGetFeaturePreInvestigation(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const ids = readFeatureArgs(args);
	if (!ids) {
		return errorResult("projectId and featureId are required");
	}
	const access = await resolveGatewayProjectReadAccess(
		ids.projectId,
		session,
	);
	if (!access) {
		return errorResult("Project not found or access denied");
	}
	const { getStoryPreInvestigation } = await import(
		"@repo/api/modules/projects/lib/story-pre-investigation"
	);
	try {
		return jsonResult(
			await getStoryPreInvestigation({
				...ids,
				organizationId: access.organizationId,
			}),
		);
	} catch (error) {
		return proposalErrorResult(error);
	}
}

async function handleGetCategoryRefill(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	if (!projectId) {
		return errorResult("projectId is required");
	}
	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}
	const { latestStoryCategoryRefill } = await import(
		"@repo/api/modules/projects/lib/story-category-refill"
	);
	return jsonResult({ job: await latestStoryCategoryRefill(projectId) });
}

async function handleUpdateCategory(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const {
		resolveOrCreateStoryCategoryValue,
		setStoryCategoryValueDescription,
		StoryCategoryError,
		updateStoryCategorySettings,
	} = await import("@repo/database");
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const categoryKey =
		typeof args.categoryKey === "string" ? args.categoryKey.trim() : "";
	if (!projectId || !categoryKey) {
		return errorResult("projectId and categoryKey are required");
	}
	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"PROJECT_SETTINGS_EDIT",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access === "forbidden") {
		return errorResult("No permission to change this project's settings");
	}
	const descriptions = Array.isArray(args.valueDescriptions)
		? (args.valueDescriptions as Record<string, unknown>[])
		: [];
	if (descriptions.length > 50) {
		return errorResult("valueDescriptions holds at most 50 values");
	}
	try {
		const category = await updateStoryCategorySettings({
			projectId,
			categoryKey,
			instruction:
				args.instruction === null
					? null
					: typeof args.instruction === "string"
						? args.instruction
						: undefined,
			autoFill:
				typeof args.autoFill === "boolean" ? args.autoFill : undefined,
			allowNewValues:
				typeof args.allowNewValues === "boolean"
					? args.allowNewValues
					: undefined,
		});
		const values = [];
		for (const item of descriptions) {
			const name = typeof item?.name === "string" ? item.name.trim() : "";
			if (!name) {
				return errorResult("each value description needs a name");
			}
			const { value } = await resolveOrCreateStoryCategoryValue({
				projectId,
				categoryKey,
				name,
				createdById: session.userId,
			});
			values.push(
				await setStoryCategoryValueDescription({
					projectId,
					valueId: value.id,
					description:
						typeof item.description === "string"
							? item.description
							: null,
				}),
			);
		}
		return jsonResult({ success: true, category, values });
	} catch (error) {
		if (error instanceof StoryCategoryError) {
			return errorResult(error.message);
		}
		throw error;
	}
}

async function handleSuggestCategoryInstruction(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId =
		typeof args.projectId === "string" ? args.projectId.trim() : "";
	const categoryKey =
		typeof args.categoryKey === "string" ? args.categoryKey.trim() : "";
	const goal = typeof args.goal === "string" ? args.goal.trim() : "";
	if (!projectId || !categoryKey || goal.length < 3) {
		return errorResult("projectId, categoryKey and a goal are required");
	}
	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"PROJECT_SETTINGS_EDIT",
	);
	if (access.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access.status === "forbidden") {
		return errorResult("No permission to change this project's settings");
	}
	const { listStoryCategories } = await import("@repo/database");
	if (
		!(await listStoryCategories(projectId)).some(
			(c) => c.key === categoryKey,
		)
	) {
		return errorResult("Category not found");
	}
	const { suggestCategoryInstruction } = await import(
		"@repo/temporal/story-category-classifier"
	);
	const suggestion = await suggestCategoryInstruction({
		projectId,
		organizationId: access.organizationId,
		userId: session.userId,
		categoryKey,
		goal: goal.slice(0, 2000),
	});
	return jsonResult({ success: true, ...suggestion });
}

async function handleCompleteTask(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { updateTask, db } = await import("@repo/database");

	const taskId = args.taskId as string;
	const projectId = args.projectId as string;
	const completed = (args.completed as boolean) ?? true;
	if (!taskId) {
		return errorResult("taskId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}

	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"STORY_UPDATE",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}

	// The access resolver preserves the not-found boundary for callers with no
	// effective project access, then separately checks this write permission.
	// The oRPC counterpart of this tool
	// (stories/tasks/toggle-task) requires STORY_UPDATE, so this asks the same.
	if (access === "forbidden") {
		return errorResult("No permission to update tasks in this project");
	}

	// Verify task belongs to a story in this project
	const task = await db.storyTask.findFirst({
		where: { id: taskId, story: { projectId } },
		select: { id: true, title: true, isCompleted: true },
	});
	if (!task) {
		return errorResult("Task not found in this project");
	}

	const updated = await updateTask(taskId, { isCompleted: completed });
	return jsonResult({
		success: true,
		taskId: updated.id,
		title: updated.title,
		isCompleted: updated.isCompleted,
	});
}

async function handleUpdateTask(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { updateTask, db } = await import("@repo/database");

	const taskId = args.taskId as string;
	const projectId = args.projectId as string;
	if (!taskId) {
		return errorResult("taskId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}

	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"STORY_UPDATE",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}

	// Visibility is not permission — see the note in handleCompleteTask. The
	// oRPC counterpart (stories/tasks/update-task) requires STORY_UPDATE.
	if (access === "forbidden") {
		return errorResult("No permission to update tasks in this project");
	}

	// Verify task belongs to a story in this project
	const task = await db.storyTask.findFirst({
		where: { id: taskId, story: { projectId } },
		select: { id: true },
	});
	if (!task) {
		return errorResult("Task not found in this project");
	}

	const updated = await updateTask(taskId, {
		...(args.title !== undefined ? { title: args.title as string } : {}),
		...(args.description !== undefined
			? { description: args.description as string }
			: {}),
		...(args.isCompleted !== undefined
			? { isCompleted: args.isCompleted as boolean }
			: {}),
		...(args.repositoryUrl !== undefined
			? { repositoryUrl: args.repositoryUrl as string }
			: {}),
		...(args.targetBranch !== undefined
			? { targetBranch: args.targetBranch as string }
			: {}),
	});

	return jsonResult({
		success: true,
		taskId: updated.id,
		title: updated.title,
		isCompleted: updated.isCompleted,
		repositoryUrl: updated.repositoryUrl,
		targetBranch: updated.targetBranch,
	});
}

async function handleCreateFeatureTask(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { createTask, getStorySummaryById } = await import("@repo/database");

	const featureId = args.featureId as string;
	const projectId = args.projectId as string;
	const title = args.title as string;
	if (!featureId) {
		return errorResult("featureId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}
	if (!title) {
		return errorResult("title is required");
	}

	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"PROJECT_UPDATE",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access === "forbidden") {
		return errorResult("No edit permission for this project");
	}

	// Verify the feature exists in this project
	const story = await getStorySummaryById(featureId, projectId);
	if (!story) {
		return errorResult("Feature not found in this project");
	}

	const task = await createTask({
		storyId: featureId,
		title,
		description: args.description as string | undefined,
	});

	return jsonResult({
		success: true,
		taskId: task.id,
		identifier: task.identifier,
		title: task.title,
		featureId,
	});
}

/** Max stored length of a caller-supplied bug fingerprint. */
const BUG_FINGERPRINT_MAX_LENGTH = 200;

/**
 * Max title length. Matches the `z.string().min(1).max(500)` bound on the oRPC
 * `createStoryProcedure` input so the gateway cannot write a story the HTTP API
 * would have rejected.
 */
const STORY_TITLE_MAX_LENGTH = 500;

/**
 * Sanity bound on a work-item body written through the gateway. The oRPC
 * procedure sets no maximum — a human typing into the Add Feature dialog is
 * self-limiting — but a machine caller is not, and pasting a whole log file (or
 * a whole design doc) both blows up the drafting prompt and stores an
 * unreadable card. Generous enough for a full stack trace plus surrounding
 * context. Shared by every gateway create tool; the tools word the rejection
 * message for their own kind.
 */
const STORY_DESCRIPTION_MAX_LENGTH = 50_000;

const STORY_PRIORITIES = [
	"P0_CRITICAL",
	"P1_HIGH",
	"P2_MEDIUM",
	"P3_LOW",
] as const;
type StoryPriorityValue = (typeof STORY_PRIORITIES)[number];

const STORY_SIZES = ["XS", "S", "M", "L", "XL"] as const;
type StorySizeValue = (typeof STORY_SIZES)[number];

const STORY_KINDS = ["FEATURE", "BUG", "INITIATIVE"] as const;
type StoryKindValue = (typeof STORY_KINDS)[number];

/**
 * Name of the partial unique index behind `UserStory.bugFingerprint`. Used to
 * tell a fingerprint collision apart from any other P2002 raised on the same
 * INSERT — see {@link isBugFingerprintConflict}.
 */
const BUG_FINGERPRINT_INDEX = "user_story_projectId_bugFingerprint_key";

/**
 * True only for a Prisma unique-constraint violation (P2002) whose target is
 * the bug-fingerprint index.
 *
 * Both halves matter. Duck-typing the error keeps this module's "no Prisma at
 * module scope" property — every DB import here is dynamic. Matching the target
 * keeps an UNRELATED unique violation on the same INSERT (the
 * `(projectId, identifier)` allocator backstop, say) from being reported to the
 * agent as "your bug already exists", which would silently swallow a real
 * allocator bug.
 *
 * The `meta.target` shape is driver-dependent — the index name, an array of
 * column names, or an underscore-joined column string — so all three are
 * accepted, mirroring the same discrimination in
 * `packages/api/modules/projects/procedures/stories/sync/import-from-pm.ts`.
 */
function isBugFingerprintConflict(error: unknown): boolean {
	if (
		typeof error !== "object" ||
		error === null ||
		(error as { code?: unknown }).code !== "P2002"
	) {
		return false;
	}
	const target = (error as { meta?: { target?: unknown } }).meta?.target;
	if (typeof target === "string") {
		return (
			target === BUG_FINGERPRINT_INDEX ||
			(target.includes("projectId") && target.includes("bugFingerprint"))
		);
	}
	if (Array.isArray(target)) {
		return (
			target.includes("projectId") && target.includes("bugFingerprint")
		);
	}
	return false;
}

/** Either the refusal to hand straight back, or the authorized project. */
type ProjectWriteResolution =
	| { ok: false; error: ToolCallResult }
	| { ok: true; project: { id: string; organizationId: string | null } };

/**
 * Shared authorization preamble for every gateway tool that writes a work item
 * into a project. Reach → tenant XOR → STORY_CREATE, in that order.
 *
 * REACH is {@link resolveGatewayProjectReadAccess}: project-authoritative
 * access plus the organization-key binding, in one query that also yields the
 * project's hosting organization. An `org_` key naming another organization's
 * project stops here with the generic not-found, before the tenant-XOR
 * messages below — which name the hosting organization and point at
 * `fabric_switch_organization`, a tool that refuses organization keys anyway.
 * Past this step an organization key's session organization IS the project's,
 * so those messages only ever reach a personal key or a browser session.
 *
 * TENANT SCOPING — why the middle step exists at all: project access is
 * project-authoritative and says nothing about the session's ACTIVE context,
 * so a personal-key or browser caller whose session sits in org A can name an
 * org-B project they belong to (or an org-less one) and pass. Every write path
 * therefore also compares the project's hosting org against the session's and
 * refuses a mismatch — otherwise the item would be drafted with one tenant's
 * context and written into another's project. Both sides are normalised to
 * `null` so the comparison is exact, never loose.
 *
 * An org-less project (`organizationId` is `null`) is still reachable in the
 * data — this change migrated none — but no longer reachable by a caller,
 * since no session can sit in the context that owns it. Its refusal therefore
 * offers no way out, and must not suggest one.
 *
 * The ordering is load-bearing: a caller who cannot reach the project must not
 * learn which tenant owns a project id they guessed, and the permission check
 * runs last so an earlier refusal never pays for it.
 *
 * The STORY_CREATE check is `canCreateProjectStory`, not `canEditProject` —
 * project access alone also admits Viewers/Commenters. Mirrors the
 * in-platform `fabric_create_story` tool and the `createStoryProcedure` gate.
 */
async function resolveProjectForStoryWrite(
	projectId: string,
	session: GatewaySession,
): Promise<ProjectWriteResolution> {
	const { canCreateProjectStory } = await import("@repo/database");

	// Reach. Necessary but NOT sufficient — see the tenant-scoping note above.
	const access = await resolveGatewayProjectReadAccess(projectId, session);
	if (!access) {
		return {
			ok: false,
			error: errorResult("Project not found or access denied"),
		};
	}

	// Tenant XOR: the project's owning tenant must be the session's active one.
	const projectOrganizationId = access.organizationId ?? null;
	const sessionOrganizationId = session.organizationId ?? null;
	if (projectOrganizationId !== sessionOrganizationId) {
		// Only offer the switch to someone who can actually take it.
		//
		// `fabric_switch_organization` holds the caller to `isOrganizationMember`,
		// so a project-scoped guest — an accepted ProjectMember inside an
		// organization they do not belong to — is refused there. They can READ
		// this project (through a personal key or the browser — an organization
		// key never gets this far), because project access answers on the
		// ProjectMember row alone. So the guest reads the project, tries to
		// write, and is sent to a door that will not open for them. Telling
		// someone "no" is worse than nothing only when the "no" is wrong; sending
		// them somewhere they cannot go is worse than either.
		const canSwitch = projectOrganizationId
			? await (async () => {
					const { isOrganizationMember } = await import(
						"@repo/database"
					);
					return isOrganizationMember(
						session.userId,
						projectOrganizationId,
					);
				})()
			: false;

		return {
			ok: false,
			error: errorResult(
				!projectOrganizationId
					? "This project belongs to no organization and cannot be reached: every session runs inside exactly one organization, and there is no context you can switch to that would make it reachable. Pick a project from fabric_list_projects instead."
					: canSwitch
						? `This project belongs to a different organization than your active session context. Call fabric_switch_organization with organizationId="${projectOrganizationId}" first, then retry.`
						: "You have access to this project, but not to the organization that owns it, so there is no session context from which you can write to it. Reading it works. Ask an administrator of that organization for membership if you need to create work items here.",
			),
		};
	}

	const canCreate = await canCreateProjectStory(projectId, session.userId);
	if (!canCreate) {
		return {
			ok: false,
			error: errorResult(
				"No permission to create work items in this project",
			),
		};
	}

	return {
		ok: true,
		project: { id: projectId, organizationId: access.organizationId },
	};
}

/**
 * Is a row the `BacklogDedupGuard` matched still a LIVE duplicate?
 *
 * Everything the guard reports is a snapshot taken when the guard was built,
 * and every caller reaches this question after at least one more round-trip, so
 * the row may have been closed or deleted in between. A terminal row is a
 * resolved record, not a duplicate — reporting one as the dedup hit would tell
 * the agent its report is already covered by a ticket nobody is working on.
 */
async function isBacklogCollisionStillLive(storyId: string): Promise<boolean> {
	const { db, TERMINAL_DRAFTING_STAGES } = await import("@repo/database");
	const matched = await db.userStory.findUnique({
		where: { id: storyId },
		select: { id: true, draftingStage: true },
	});
	return (
		!!matched && !TERMINAL_DRAFTING_STAGES.includes(matched.draftingStage)
	);
}

/**
 * Announce a genuinely new work item. Both writes are fire-and-forget and
 * neither may fail the create — the row is already persisted by the time this
 * runs.
 *
 * Without the lifecycle event, project automations that trigger on story
 * creation fire for the Add Feature dialog and for the in-platform
 * `fabric_create_story` tool but silently skip anything an external agent
 * files, which is the one source most likely to want an automation.
 *
 * Call ONLY on an actual create — never on a dedup hit or a back-fill, where no
 * row came into existence.
 *
 * `via` names the gateway tool that filed the row, and `metadataExtras` carries
 * whatever else is diagnostic for that tool (the bug tool records whether the
 * caller supplied a fingerprint); both land on the audit row's metadata.
 */
/**
 * A session limited to a meeting's project answers a person who is waiting, and
 * drafting a body through the project's prompt takes the better part of a
 * minute. Such a session files the item from the words it was given and has
 * the body drafted afterwards by the existing body-rewrite workflow; every
 * other session drafts inline, as before.
 */
function deferredDraftingOptions(session: GatewaySession) {
	return pinnedProjectId(session) === null
		? {}
		: { skipDrafting: true, bodyAlreadyDrafted: true };
}

async function startDeferredDraft(
	session: GatewaySession,
	projectId: string,
	story: { id: string; kind: string },
): Promise<void> {
	if (pinnedProjectId(session) === null) {
		return;
	}
	const { triggerStoryBodyDraft } = await import("@repo/temporal");
	await triggerStoryBodyDraft({
		storyId: story.id,
		projectId,
		userId: session.userId,
		organizationId: session.organizationId,
		targetKind: story.kind === "BUG" ? "BUG" : "FEATURE",
	});
}

/**
 * The request context a gateway write records its audit row under. No HTTP
 * request is in scope at this layer, so ip / user-agent / request-id resolve
 * to null rather than being invented, and the session id is the MCP gateway
 * session's, not a Better Auth session id: it is the correlation handle that
 * actually exists on this path.
 */
function gatewayAuditRequest(session: GatewaySession) {
	return {
		user: {
			id: session.userId,
			email: session.email,
			name: session.userName,
		},
		session: {
			id: session.sessionId,
			activeOrganizationId: session.organizationId,
		},
	};
}

function announceStoryCreated(params: {
	session: GatewaySession;
	projectId: string;
	story: { id: string; title: string; statusId: string; kind: string };
	aiDrafted: boolean;
	via: string;
	metadataExtras?: Record<string, unknown>;
}): void {
	const { session, projectId, story, aiDrafted, via, metadataExtras } =
		params;

	import("@repo/temporal")
		.then(({ dispatchLifecycleEvent }) =>
			dispatchLifecycleEvent({
				resource: "story",
				event: "created",
				projectId,
				entityId: story.id,
				userId: session.userId,
				organizationId: session.organizationId ?? null,
				data: {
					storyId: story.id,
					title: story.title,
					statusId: story.statusId,
					aiDrafted,
				},
			}),
		)
		.catch((error) => {
			console.warn(
				"[MCP Gateway] story.created lifecycle dispatch failed:",
				{
					error: error instanceof Error ? error.message : error,
					stack: error instanceof Error ? error.stack : undefined,
				},
			);
		});

	// Audit row, mirroring createStoryProcedure. `recordAuditFromRequest`
	// is documented as callable from any shape-compatible context and
	// swallows its own failures, so the synthetic context of
	// {@link gatewayAuditRequest} is safe here.
	import("@repo/api/lib/audit")
		.then(({ recordAuditFromRequest }) => {
			recordAuditFromRequest(gatewayAuditRequest(session), {
				action: "story.created",
				category: "story",
				actor: parlumeAuditActor(session),
				organizationId: session.organizationId,
				projectId,
				resource: {
					type: "story",
					id: story.id,
					name: story.title ?? null,
				},
				metadata: {
					kind: story.kind,
					statusId: story.statusId,
					aiDrafted,
					via,
					// This helper runs ONLY for an actual insert, so a
					// row it describes is by construction not a dedup
					// hit.
					deduplicated: false,
					...metadataExtras,
				},
			});
		})
		.catch((error) => {
			console.warn("[MCP Gateway] story.created audit failed:", {
				error: error instanceof Error ? error.message : error,
				stack: error instanceof Error ? error.stack : undefined,
			});
		});
}

/**
 * `fabric_create_bug` — file a BUG work item, deduped twice.
 *
 * The caller is expected to be an autonomous monitor that re-reports the same
 * failure on every sighting, so "already filed" must be an ordinary success:
 * both dedup layers return `created: false` with the existing row's id and
 * identifier, never an error the agent would retry around.
 *
 *  1. Fingerprint (hard). An exact, title-independent key. The read below is
 *     scoped to the SAME predicate as the partial unique index — non-terminal
 *     rows only — so a closed/declined bug never blocks re-filing a regression,
 *     and the index is the backstop for the check-then-create race (P2002 →
 *     re-read the winner).
 *  2. Title, via a direct normalized-title lookup with family BUG. Same semantics as the
 *     in-platform `fabric_create_story` tool: per-project, per-family,
 *     normalized-title, non-terminal rows only. This layer is BEST-EFFORT and
 *     known to be leaky: the bug-drafting prompt may rewrite a title after
 *     creation, at which point the stored title no longer matches what the
 *     agent will send next time. That is why a title hit back-fills the
 *     caller's fingerprint onto the matched row (see below) — one title match
 *     is enough to convert a fragile match into a durable one.
 *
 * Creation goes through `createStoryFromProposal` (the shared path used by the
 * manual Add Feature procedure, proposal approval, and `fabric_create_story`)
 * so the bug gets atomic identifier allocation, default-status placement, and
 * the project's bug-drafting prompt. `skipClassifier` is set because the tool
 * name is the caller's declaration of kind — letting the classifier flip this
 * row to FEATURE would put it in the wrong dedup family on the next sighting.
 * An actual create also emits the `story.created` lifecycle event and an audit
 * row, so a machine-filed bug is indistinguishable downstream from one filed
 * through the UI — see {@link announceStoryCreated}.
 *
 * Membership, tenant XOR and STORY_CREATE are all handled by
 * {@link resolveProjectForStoryWrite}, which carries the reasoning for why a
 * membership check alone is not enough to prove tenant context.
 */
async function handleCreateBug(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { db, findOpenBacklogTitleCollision, TERMINAL_DRAFTING_STAGES } =
		await import("@repo/database");

	if (typeof args.projectId !== "string" || !args.projectId.trim()) {
		return errorResult(
			"projectId is required and must be a non-empty string — get one from fabric_list_projects",
		);
	}
	const projectId = args.projectId.trim();
	if (typeof args.title !== "string" || !args.title.trim()) {
		return errorResult("title is required");
	}
	const title = args.title.trim();
	if (title.length > STORY_TITLE_MAX_LENGTH) {
		return errorResult(
			`title must be ${STORY_TITLE_MAX_LENGTH} characters or fewer (received ${title.length}) — keep it to a one-line symptom and move the detail into 'description'`,
		);
	}

	if (
		args.description !== undefined &&
		typeof args.description !== "string"
	) {
		return errorResult("description must be a string when provided");
	}
	const trimmedDescription =
		typeof args.description === "string" ? args.description.trim() : "";
	if (trimmedDescription.length > STORY_DESCRIPTION_MAX_LENGTH) {
		return errorResult(
			`description must be ${STORY_DESCRIPTION_MAX_LENGTH} characters or fewer (received ${trimmedDescription.length}) — send the relevant stack frames and error text, not a whole log file`,
		);
	}
	const description = trimmedDescription || undefined;

	if (
		args.fingerprint !== undefined &&
		typeof args.fingerprint !== "string"
	) {
		return errorResult("fingerprint must be a string when provided");
	}
	const fingerprint =
		typeof args.fingerprint === "string" && args.fingerprint.trim()
			? args.fingerprint.trim()
			: undefined;
	if (fingerprint && fingerprint.length > BUG_FINGERPRINT_MAX_LENGTH) {
		return errorResult(
			`fingerprint must be ${BUG_FINGERPRINT_MAX_LENGTH} characters or fewer (received ${fingerprint.length}) — hash the error signature instead of sending it verbatim`,
		);
	}

	// A default priority applies when the caller omits it.
	if (
		args.priority !== undefined &&
		!STORY_PRIORITIES.includes(args.priority as StoryPriorityValue)
	) {
		return errorResult(
			`priority must be one of ${STORY_PRIORITIES.join(", ")} (received ${JSON.stringify(args.priority)})`,
		);
	}
	const priority = (args.priority as StoryPriorityValue) ?? "P2_MEDIUM";

	// Reach → tenant XOR → STORY_CREATE.
	const resolved = await resolveProjectForStoryWrite(projectId, session);
	if (!resolved.ok) {
		return resolved.error;
	}

	// ── Layer 1: fingerprint dedup (exact, title-independent) ──
	const findByFingerprint = async (key: string) =>
		db.userStory.findFirst({
			where: {
				projectId,
				bugFingerprint: key,
				draftingStage: { notIn: TERMINAL_DRAFTING_STAGES },
			},
			select: { id: true, identifier: true, title: true },
			orderBy: { createdAt: "asc" },
		});

	const fingerprintHitResult = (existing: {
		id: string;
		identifier: string;
		title: string;
	}) =>
		jsonResult({
			success: true,
			created: false,
			dedupedBy: "fingerprint",
			id: existing.id,
			identifier: existing.identifier,
			title: existing.title,
			message: `An open bug with this fingerprint already exists in this project as ${existing.identifier}. Returned it instead of filing a duplicate — add new evidence to that item rather than re-reporting.`,
		});

	if (fingerprint) {
		const existing = await findByFingerprint(fingerprint);
		if (existing) {
			return fingerprintHitResult(existing);
		}
	}

	// ── Layer 2: normalized-title dedup, BUG family only ──
	const collision = await findOpenBacklogTitleCollision(
		projectId,
		"BUG",
		title,
	);

	const titleHitResult = (
		matched: { existingId: string; existingIdentifier: string },
		fingerprintAttached: boolean,
	) =>
		jsonResult({
			success: true,
			created: false,
			dedupedBy: "title",
			id: matched.existingId,
			identifier: matched.existingIdentifier,
			title,
			fingerprintAttached,
			message: `A bug titled "${title}" already exists in this project as ${matched.existingIdentifier}. Returned it instead of filing a duplicate; update that item if you have new information, and do not resend with a reworded title.${
				fingerprintAttached
					? " Your fingerprint has been attached to that bug, so future reports of this error will match it exactly."
					: ""
			}`,
		});

	if (collision) {
		// Back-fill the fingerprint onto the matched row. Title matching is
		// fragile — the drafting prompt rewrites titles — so converting this
		// one lucky match into a fingerprint means the NEXT sighting hits
		// layer 1 and no longer depends on the title surviving unchanged.
		//
		// The `where` is a compare-and-set needing no transaction, and it
		// carries the NON-TERMINAL predicate as well as `bugFingerprint: null`.
		// The direct lookup is a snapshot: the row it matched can be closed
		// between that read and this write, and stamping a
		// fingerprint onto a closed bug would both violate terminal-item
		// immutability and park the fingerprint outside the partial index,
		// wrongly reporting a resolved ticket as the live duplicate.
		if (!fingerprint) {
			// No fingerprint to back-fill, so no fresh read is taken and the
			// direct lookup's snapshot is all we know.
			return titleHitResult(collision, false);
		}

		/** Is the title-matched row still a LIVE duplicate? */
		const collisionStillLive = () =>
			isBacklogCollisionStillLive(collision.existingId);

		/**
		 * Attempt the back-fill and decide what the caller should be told.
		 * Returns `null` to mean "nothing here covers this report" — fall
		 * through and file a new bug.
		 */
		const resolveTitleHit = async (): Promise<ToolCallResult | null> => {
			let attachedCount: number;
			try {
				const { count } = await db.userStory.updateMany({
					where: {
						id: collision.existingId,
						bugFingerprint: null,
						draftingStage: { notIn: TERMINAL_DRAFTING_STAGES },
					},
					data: { bugFingerprint: fingerprint },
				});
				attachedCount = count;
			} catch (error) {
				if (!isBugFingerprintConflict(error)) {
					throw error;
				}
				// Another row in this project already holds the fingerprint, so
				// the partial unique index refused the back-fill.
				const winner = await findByFingerprint(fingerprint);
				if (winner) {
					// That row — not this title match — is the answer.
					return fingerprintHitResult(winner);
				}
				// The holder went terminal in the window, so it is no longer a
				// live duplicate and the index no longer covers it. Fall back
				// to the title match — but only if THAT is still open too. The
				// failed update proves nothing about its current state: the
				// conflict comes from the index, so the row satisfied the
				// non-terminal predicate at write time and can have been closed
				// since. When both candidates are resolved, nothing covers this
				// report and a now-meaningless P2002 must not surface.
				return (await collisionStillLive())
					? titleHitResult(collision, false)
					: null;
			}

			if (attachedCount > 0) {
				return titleHitResult(collision, true);
			}

			// Nothing matched. Two very different reasons, so read the row to
			// find out which: it already carried a fingerprint (fine — still a
			// live duplicate), or it went terminal / was deleted underneath us
			// (in which case it is NOT a duplicate).
			return (await collisionStillLive())
				? titleHitResult(collision, false)
				: null;
		};

		const titleOutcome = await resolveTitleHit();
		if (titleOutcome) {
			return titleOutcome;
		}
		// Fall through to creation.
	}

	const { createStoryFromProposal } = await import("@repo/temporal");

	const create = async () =>
		createStoryFromProposal({
			projectId,
			organizationId: session.organizationId,
			createdById: session.userId,
			title,
			description,
			kind: "BUG",
			// The tool contract IS the kind declaration — see the doc comment.
			skipClassifier: true,
			priority,
			draftingStage: "PLACEHOLDER",
			source: "CUSTOM_AGENT",
			bugFingerprint: fingerprint ?? null,
			...deferredDraftingOptions(session),
		});

	/**
	 * Announce a genuinely new row — see {@link announceStoryCreated}. Called
	 * ONLY on an actual create, never on a dedup hit or a back-fill.
	 */
	const announceCreated = (
		story: { id: string; title: string; statusId: string; kind: string },
		aiDrafted: boolean,
	) =>
		announceStoryCreated({
			session,
			projectId,
			story,
			aiDrafted,
			via: "mcp-gateway:fabric_create_bug",
			metadataExtras: {
				// Whether the caller supplied a fingerprint is the genuinely
				// useful signal — it separates a monitor that can be deduped
				// from one that cannot.
				fingerprintProvided: Boolean(fingerprint),
			},
		});

	const createdResult = (story: {
		id: string;
		identifier: string;
		title: string;
		kind: string;
		priority: string;
		draftingStage: string;
	}) =>
		jsonResult({
			success: true,
			created: true,
			dedupedBy: null,
			id: story.id,
			identifier: story.identifier,
			title: story.title,
			kind: story.kind,
			priority: story.priority,
			draftingStage: story.draftingStage,
			...(pinnedProjectId(session) !== null && {
				draftingInBackground: true,
			}),
			fingerprint: fingerprint ?? null,
			message: fingerprint
				? `Filed bug ${story.identifier}.`
				: `Filed bug ${story.identifier}. No fingerprint was sent, so a later report of this error can only be matched by title, which drafting may rewrite: send the same stable fingerprint on every sighting.`,
		});

	try {
		const { story, aiDrafted } = await create();
		await startDeferredDraft(session, projectId, story);
		announceCreated(story, aiDrafted);
		return createdResult(story);
	} catch (error) {
		// Only a fingerprint-index conflict is a dedup outcome. Any other P2002
		// (the (projectId, identifier) allocator backstop, say) is a real fault
		// and must not be dressed up as "already filed".
		if (!fingerprint || !isBugFingerprintConflict(error)) {
			throw error;
		}
		const winner = await findByFingerprint(fingerprint);
		if (winner) {
			return fingerprintHitResult(winner);
		}
		// The row that won the race went terminal inside the window, so it no
		// longer holds the fingerprint in the index and no longer answers the
		// caller's report. Re-file EXACTLY ONCE.
		try {
			const { story, aiDrafted } = await create();
			await startDeferredDraft(session, projectId, story);
			announceCreated(story, aiDrafted);
			return createdResult(story);
		} catch (retryError) {
			// A third racer beat the retry. There is no second retry: resolve
			// to whoever now holds the fingerprint and report it as the dedup
			// hit it is. Only a conflict with nothing behind it is a real fault.
			if (isBugFingerprintConflict(retryError)) {
				const retryWinner = await findByFingerprint(fingerprint);
				if (retryWinner) {
					return fingerprintHitResult(retryWinner);
				}
			}
			throw retryError;
		}
	}
}

/**
 * `fabric_create_feature` — file a FEATURE or INITIATIVE work item, deduped by title.
 *
 * Deliberately much thinner than {@link handleCreateBug}. A bug report carries
 * an error signature, so the bug tool can dedupe on a caller-supplied
 * fingerprint and treat re-reporting as routine. A feature request has no such
 * machine key — a "fingerprint" of a capability request is just its title — so
 * this tool has exactly ONE dedup layer: a direct normalized-title lookup with
 * the requested family (FEATURE or INITIATIVE) (per-project, per-family,
 * non-terminal rows only). Titles are never matched across kinds, and a
 * closed or declined item never blocks a new filing.
 *
 * A hit is still success-shaped (`created: false`, `dedupedBy: "title"`) rather
 * than an error, so an agent that files the same request twice is told what
 * already covers it instead of being nudged into rewording the title until it
 * gets a second row. With no fingerprint there is nothing to back-fill and no
 * partial unique index to race against, so none of the bug tool's P2002
 * machinery applies here.
 *
 * Creation goes through `createStoryFromProposal` — the shared path used by the
 * manual Add Feature procedure, proposal approval, and `fabric_create_story` —
 * so the feature gets atomic identifier allocation, default-status placement,
 * and the project's feature-drafting prompt. `skipClassifier` is set because
 * the tool name is the caller's declaration of kind: letting the classifier
 * flip this row to BUG would put it in the wrong dedup family on the next
 * request, and would draft it through the wrong prompt.
 *
 * Membership, tenant XOR and STORY_CREATE are all handled by
 * {@link resolveProjectForStoryWrite}.
 */
async function handleCreateFeature(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { findOpenBacklogTitleCollision } = await import("@repo/database");

	if (typeof args.projectId !== "string" || !args.projectId.trim()) {
		return errorResult(
			"projectId is required and must be a non-empty string — get one from fabric_list_projects",
		);
	}
	const projectId = args.projectId.trim();
	if (typeof args.title !== "string" || !args.title.trim()) {
		return errorResult("title is required");
	}
	const title = args.title.trim();
	if (title.length > STORY_TITLE_MAX_LENGTH) {
		return errorResult(
			`title must be ${STORY_TITLE_MAX_LENGTH} characters or fewer (received ${title.length}) — keep it to a one-line capability statement and move the detail into 'description'`,
		);
	}

	if (
		args.description !== undefined &&
		typeof args.description !== "string"
	) {
		return errorResult("description must be a string when provided");
	}
	const trimmedDescription =
		typeof args.description === "string" ? args.description.trim() : "";
	if (trimmedDescription.length > STORY_DESCRIPTION_MAX_LENGTH) {
		return errorResult(
			`description must be ${STORY_DESCRIPTION_MAX_LENGTH} characters or fewer (received ${trimmedDescription.length}) — send the request and the context around it, not a pasted design document`,
		);
	}
	const description = trimmedDescription || undefined;

	// Reject an unrecognised priority or size rather than coercing it: the
	// gateway routes hand `arguments` straight through with no schema
	// validation, so silently defaulting "P1" or "medium" to P2_MEDIUM would
	// file an urgent request at the wrong band and report success.
	if (
		args.priority !== undefined &&
		!STORY_PRIORITIES.includes(args.priority as StoryPriorityValue)
	) {
		return errorResult(
			`priority must be one of ${STORY_PRIORITIES.join(", ")} (received ${JSON.stringify(args.priority)})`,
		);
	}
	const priority = (args.priority as StoryPriorityValue) ?? "P2_MEDIUM";

	if (
		args.size !== undefined &&
		!STORY_SIZES.includes(args.size as StorySizeValue)
	) {
		return errorResult(
			`size must be one of ${STORY_SIZES.join(", ")} (received ${JSON.stringify(args.size)}) — omit it if you do not have a basis for the estimate`,
		);
	}
	const size = args.size as StorySizeValue | undefined;

	if (
		args.kind !== undefined &&
		args.kind !== "FEATURE" &&
		args.kind !== "INITIATIVE"
	) {
		return errorResult(
			`kind must be FEATURE or INITIATIVE (received ${JSON.stringify(args.kind)})`,
		);
	}
	const kind =
		(args.kind as "FEATURE" | "INITIATIVE" | undefined) ?? "FEATURE";
	const noun = kind === "INITIATIVE" ? "initiative" : "feature";

	// Reach → tenant XOR → STORY_CREATE.
	const resolved = await resolveProjectForStoryWrite(projectId, session);
	if (!resolved.ok) {
		return resolved.error;
	}

	if (kind === "INITIATIVE") {
		const { db, InitiativesDisabledError } = await import("@repo/database");
		const project = await db.project.findUnique({
			where: { id: projectId },
			select: { initiativesEnabled: true },
		});
		if (!project?.initiativesEnabled) {
			return errorResult(new InitiativesDisabledError().message);
		}
	}

	// ── Normalized-title dedup, FEATURE or INITIATIVE family ──
	const collision = await findOpenBacklogTitleCollision(
		projectId,
		kind,
		title,
	);
	if (collision) {
		return jsonResult({
			success: true,
			created: false,
			dedupedBy: "title",
			id: collision.existingId,
			identifier: collision.existingIdentifier,
			title,
			message: `A ${noun} titled "${title}" already exists in this project as ${collision.existingIdentifier}. Returned it instead of filing a duplicate. If you have details it does not cover, attach them with fabric_create_feature_task rather than resending with a reworded title.`,
		});
	}
	const { createStoryFromProposal } = await import("@repo/temporal");
	let created: Awaited<ReturnType<typeof createStoryFromProposal>>;
	try {
		created = await createStoryFromProposal({
			projectId,
			organizationId: session.organizationId,
			createdById: session.userId,
			title,
			description,
			kind,
			// The tool contract IS the kind declaration — see the doc comment.
			skipClassifier: true,
			priority,
			size,
			draftingStage: "PLACEHOLDER",
			source: "CUSTOM_AGENT",
			...deferredDraftingOptions(session),
		});
	} catch (error) {
		const { InitiativesDisabledError } = await import("@repo/database");
		if (error instanceof InitiativesDisabledError) {
			return errorResult(error.message);
		}
		throw error;
	}
	const { story, aiDrafted } = created;

	await startDeferredDraft(session, projectId, story);
	announceStoryCreated({
		session,
		projectId,
		story,
		aiDrafted,
		via: "mcp-gateway:fabric_create_feature",
	});

	return jsonResult({
		success: true,
		created: true,
		dedupedBy: null,
		id: story.id,
		identifier: story.identifier,
		title: story.title,
		kind: story.kind,
		priority: story.priority,
		size: story.size ?? null,
		draftingStage: story.draftingStage,
		...(pinnedProjectId(session) !== null && {
			draftingInBackground: true,
		}),
		message: `Filed feature ${story.identifier}.`,
	});
}

// ─── Document Handlers ──────────────────────────────────────────────────────

async function handleSearchProjectSettings(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	if (
		typeof args.projectId !== "string" ||
		!args.projectId.trim() ||
		args.projectId.length > 128 ||
		typeof args.query !== "string" ||
		!args.query.trim() ||
		args.query.length > PROJECT_SETTINGS_SEARCH_MAX_QUERY_LENGTH
	) {
		return errorResult(
			"Provide a projectId and a settings query of 1–500 characters.",
		);
	}
	const projectId = args.projectId.trim();
	const access = await resolveGatewayProjectReadAccess(projectId, session);
	if (!access?.organizationId) {
		return errorResult("Project not found or access denied");
	}
	try {
		const { searchProjectSettings } = await import(
			"@repo/api/modules/projects/procedures/search-settings"
		);
		return jsonResult(
			await searchProjectSettings(
				{
					projectId,
					organizationId: access.organizationId,
					query: args.query,
				},
				session.userId,
			),
		);
	} catch {
		return errorResult(
			"Settings search is unavailable or access was denied.",
		);
	}
}

async function handleSearchProjectKnowledge(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	if (
		!scopeSatisfied(
			session.scopes,
			{
				scope: "features:read",
				kind: "read",
			},
			session.credential,
		)
	) {
		return errorResult(
			'This credential does not have the "features:read" scope required by fabric_search_project_knowledge.',
		);
	}
	if (
		typeof args.projectId !== "string" ||
		!args.projectId.trim() ||
		args.projectId.length > 128
	) {
		return errorResult(
			"projectId must be a non-empty string of at most 128 characters",
		);
	}
	if (
		typeof args.query !== "string" ||
		!args.query.trim() ||
		args.query.length > 256
	) {
		return errorResult(
			"query must be a non-empty string of at most 256 characters",
		);
	}
	const projectId = args.projectId.trim();
	const query = args.query.trim();
	const limit = args.limit === undefined ? 20 : args.limit;
	const maxBytes =
		args.maxBytes === undefined
			? KNOWLEDGE_SEARCH_DEFAULT_BYTES
			: args.maxBytes;
	if (
		typeof limit !== "number" ||
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > 50
	) {
		return errorResult("limit must be an integer between 1 and 50");
	}
	if (
		typeof maxBytes !== "number" ||
		!Number.isInteger(maxBytes) ||
		maxBytes < KNOWLEDGE_SEARCH_MIN_BYTES ||
		maxBytes > KNOWLEDGE_SEARCH_MAX_BYTES
	) {
		return errorResult(
			`maxBytes must be an integer between ${KNOWLEDGE_SEARCH_MIN_BYTES} and ${KNOWLEDGE_SEARCH_MAX_BYTES}`,
		);
	}
	const access = await resolveGatewayProjectReadAccess(projectId, session);
	if (!access?.organizationId) {
		return errorResult("Project not found or access denied");
	}
	const fingerprint = knowledgeSearchFingerprint(
		projectId,
		access.organizationId,
		query,
	);
	let after: ReturnType<typeof parseKnowledgeSearchCursor>;
	try {
		after = parseKnowledgeSearchCursor(args.cursor, fingerprint);
	} catch {
		return errorResult(
			"cursor must be a valid continuation for this project, query and organization",
		);
	}
	const { searchProjectKnowledge } = await import("@repo/database");
	const hits = await searchProjectKnowledge({
		projectId,
		organizationId: access.organizationId,
		query,
		limit,
		after,
	});
	return {
		content: [
			{
				type: "text",
				text: serializeKnowledgeSearchPage(hits, {
					projectId,
					limit,
					maxBytes,
					fingerprint,
				}),
			},
		],
	};
}

async function handleListDocuments(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listDocuments } = await import("@repo/database");

	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}

	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}

	const result = await listDocuments({
		projectId,
		type: args.type as
			| "GENERAL"
			| "PRD"
			| "PROPOSAL"
			| "DESIGN_SYSTEM"
			| "ARCHITECTURE"
			| "TECHNICAL_SPEC"
			| "USER_STORY"
			| "API_SPEC"
			| undefined,
		limit: Math.min((args.limit as number) ?? 20, 50),
		offset: (args.offset as number) ?? 0,
	});

	return jsonResult({
		documents: result.documents.map((d) => ({
			id: d.id,
			projectId: d.projectId,
			type: d.type,
			title: d.title,
			status: d.status,
			createdAt: d.createdAt,
			updatedAt: d.updatedAt,
		})),
		total: result.total,
		hasMore: result.hasMore,
	});
}

/**
 * What a document, or a context, that is missing and one the caller may not
 * reach both answer. These tools look a row up by its id alone, so any other
 * answer for "missing" would tell the caller which ids belong to a project or an
 * organization they cannot see.
 */
const DOCUMENT_UNAVAILABLE = "Document not found or access denied";
const CONTEXT_UNAVAILABLE = "Context not found or access denied";
const CONFIDENTIAL_TRANSCRIPT =
	"This transcript is kept out of answers: it belongs to a confidential meeting series, or it is a Parlume meeting transcript, whose notes are on the project's Parlume page.";

async function handleGetDocument(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { getDocumentById } = await import("@repo/database");

	const documentId = args.documentId as string;
	if (!documentId) {
		return errorResult("documentId is required");
	}

	const doc = await getDocumentById(documentId);
	if (!doc) {
		return errorResult(DOCUMENT_UNAVAILABLE);
	}

	// Verify access to the parent project
	if (!(await hasGatewayProjectAccess(doc.projectId, session))) {
		return errorResult(DOCUMENT_UNAVAILABLE);
	}

	return jsonResult({
		id: doc.id,
		projectId: doc.projectId,
		type: doc.type,
		title: doc.title,
		content: doc.content,
		status: doc.status,
		// Why a FAILED document failed, as the editor's failed notice shows it
		// — for a document made from a file that could not be read, the only
		// way an agent polling this tool can tell the file was the problem.
		// Null for any other status, so a stale reason from an earlier failed
		// run never reads as current.
		generationError:
			doc.status === "FAILED" ? (doc.generationError ?? null) : null,
		// The base a later fabric_update_document sends back. `contentHash`
		// is the body identity `projects.documents.get` returns; it shadows
		// the embed-owned `contentHash` column, which no reader of this tool
		// should see.
		version: doc.version,
		contentHash: contentIdentity(doc.content),
		createdAt: doc.createdAt,
		updatedAt: doc.updatedAt,
	});
}

async function handleCreateDocument(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { createDocument } = await import("@repo/database");

	const projectId = args.projectId as string;
	const type = args.type as string;
	const title = args.title as string;
	const content = args.content as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}
	if (!type) {
		return errorResult("type is required");
	}
	if (!title) {
		return errorResult("title is required");
	}
	if (!content && content !== "") {
		return errorResult("content is required");
	}
	if (isGenerationOwnedStatus(args.status)) {
		return errorResult(generationOwnedStatus(args.status));
	}

	const access = await resolveGatewayProjectWriteAccess(
		projectId,
		session,
		"PROJECT_UPDATE",
	);
	if (access === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access === "forbidden") {
		return errorResult("No edit permission for this project");
	}
	// Features is read-only now; the Roadmap owns it (Fizzy #2776).
	if (!isCreatableDocumentType(type)) {
		return errorResult(RETIRED_TYPE_MESSAGE);
	}

	const doc = await createDocument({
		projectId,
		type: type as
			| "GENERAL"
			| "PRD"
			| "PROPOSAL"
			| "DESIGN_SYSTEM"
			| "ARCHITECTURE"
			| "TECHNICAL_SPEC"
			| "API_SPEC",
		title,
		content,
		status:
			(args.status as
				| "DRAFT"
				| "IN_PROGRESS"
				| "REVIEW"
				| "COMPLETE"
				| "FAILED"
				| undefined) ?? "DRAFT",
		lastEditedBy: session.userId,
		userId: session.userId,
	});

	return jsonResult({
		success: true,
		documentId: doc.id,
		projectId: doc.projectId,
		type: doc.type,
		title: doc.title,
		status: doc.status,
		version: doc.version,
	});
}

/** A content or status write refused because a generation run holds the document. */
const GENERATION_RUN_WRITING =
	"A generation run is writing this document; try again when it finishes.";

/** A write whose base no longer matches the stored document. */
const DOCUMENT_CHANGED_DURING_UPDATE =
	"The document changed while it was being updated. Read it again with fabric_get_document and retry.";

/**
 * The create and update handlers share the refusal for generation-owned
 * statuses, including the code clients use to identify it.
 */
function generationOwnedStatus(status: "QUEUED" | "GENERATING"): string {
	return `${generationOwnedStatusMessage(status)} (${DOCUMENT_STATUS_GENERATION_OWNED})`;
}

async function handleUpdateDocument(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const {
		updateDocument,
		getDocumentById,
		IntegrationContractStatusManagedError,
		DocumentVersionConflictError,
		DocumentGenerationInProgressError,
	} = await import("@repo/database");

	const documentId = args.documentId as string;
	if (!documentId) {
		return errorResult("documentId is required");
	}
	if (isGenerationOwnedStatus(args.status)) {
		return errorResult(generationOwnedStatus(args.status));
	}

	const doc = await getDocumentById(documentId);
	if (!doc) {
		return errorResult(DOCUMENT_UNAVAILABLE);
	}

	const access = await resolveGatewayProjectWriteAccess(
		doc.projectId,
		session,
		"PROJECT_UPDATE",
	);
	if (access === "not-found") {
		return errorResult(DOCUMENT_UNAVAILABLE);
	}
	if (access === "forbidden") {
		return errorResult("No edit permission for this project");
	}

	// Integration contract status belongs to the Discovery run (plan Slice 4);
	// `updateDocument` enforces this, this just returns a clear tool error.
	if (
		doc.type === "INTEGRATION_CONTRACT" &&
		args.status !== undefined &&
		args.status !== doc.status
	) {
		return errorResult(
			"Integration contract status is managed by the discovery run; use Mark contract complete in Fabric",
		);
	}

	// The base the caller read (`version` and `contentHash` from
	// fabric_get_document). `updateDocument` refuses the write when either
	// half no longer matches the stored document. Tool callers often send
	// `null` for a field they mean to leave out, so `null` is no base.
	const rawExpectedVersion = args.expectedVersion ?? undefined;
	const rawExpectedContentHash = args.expectedContentHash ?? undefined;
	if (
		rawExpectedVersion !== undefined &&
		!(
			typeof rawExpectedVersion === "number" &&
			Number.isInteger(rawExpectedVersion) &&
			rawExpectedVersion >= 0
		)
	) {
		return errorResult("expectedVersion must be a non-negative integer");
	}
	if (
		rawExpectedContentHash !== undefined &&
		(typeof rawExpectedContentHash !== "string" ||
			rawExpectedContentHash === "")
	) {
		return errorResult("expectedContentHash must be a non-empty string");
	}
	// Half a base cannot name a body: a version alone misses a body saved at
	// the same version, so both halves come together or not at all.
	if (
		(rawExpectedVersion === undefined) !==
		(rawExpectedContentHash === undefined)
	) {
		return errorResult(
			"Send both expectedVersion and expectedContentHash, or neither",
		);
	}
	const expectedVersion = rawExpectedVersion as number | undefined;
	const expectedContentHash = rawExpectedContentHash as string | undefined;

	// A Proposal's body is written by generation runs as well as by people
	// (Fizzy #2946). A content write while a run is queued or writing would
	// be replaced by the run, or replace its body, so it is refused. A
	// content write is otherwise always guarded: by the caller's base, or
	// else by the body this call read, so a generated body that lands
	// between that read and the write is never overwritten. Decided by type,
	// not by the rollout gate: a run keeps writing when the gate is turned
	// off mid-run.
	// A status write is refused under a run as well: moving a queued or
	// generating Proposal to another status would end the run's hold, so a
	// content write after it would pass, and the run's own final save would
	// land on a status it did not expect. A title-only write touches neither
	// the body nor the status a run owns, so it stays allowed.
	const runGuarded =
		(typeof args.content === "string" || args.status !== undefined) &&
		isRunGuardedDocumentType(doc.type);
	const runGuardedContentWrite =
		runGuarded && typeof args.content === "string";
	if (
		runGuarded &&
		(doc.status === "QUEUED" || doc.status === "GENERATING")
	) {
		return errorResult(GENERATION_RUN_WRITING);
	}

	// An agent rewriting the body may drop, move, or echo a Glossy visual
	// slot. Strip whatever slot tags it sent and splice back the ones the
	// stored body holds — the body read and authorized above, not a second
	// read (KTD17). A body with no slot on either side passes through as is.
	const content =
		typeof args.content === "string"
			? preserveVisualMarkers(
					doc.content,
					preserveVisualSlots(doc.content, args.content),
				)
			: (args.content as string | undefined);
	// The spliced body is only right for the version its slots were lifted
	// from: when a slot is involved, guard the write with it so a slot added
	// or deleted in between is neither lost nor resurrected. Bodies with no
	// slot on either side keep the unguarded write they had.
	const slotsInvolved =
		typeof args.content === "string" &&
		(hasVisualSlots(doc.content) || hasVisualSlots(args.content));

	// A client-document Proposal's Main is checked like an AI chat accept
	// (Fizzy #2946), stricter on diagrams since no person reviews this diff:
	// every AI writer is held to it, and an agent calling this tool is one.
	// Against the body read above, which the write is guarded by, with the
	// session user's settled answers in the project's owning organization.
	// Only a Proposal can be a client document, so no other type reads the
	// gate or loads the check.
	if (runGuardedContentWrite && content !== undefined) {
		const {
			checkWholeBodyAiWrite,
			wholeBodyRefusalMessage,
			refusedDiagrams,
		} = await import(
			"@repo/api/modules/projects/lib/client-proposal-main-check"
		);
		const verdict = await checkWholeBodyAiWrite({
			surface: "mcp",
			projectId: doc.projectId,
			documentId,
			documentType: doc.type,
			owningOrganizationId: doc.project?.organizationId ?? null,
			userId: session.userId,
			previous: doc.content,
			next: content,
		});
		if (!verdict.ok) {
			// Checked against a body the caller's base no longer names:
			// answered as the guarded write would answer it.
			if (
				expectedVersion !== undefined &&
				(doc.version !== expectedVersion ||
					contentIdentity(doc.content) !== expectedContentHash)
			) {
				return errorResult(DOCUMENT_CHANGED_DURING_UPDATE);
			}
			return errorResult(wholeBodyRefusalMessage(verdict, doc.content), {
				code: verdict.code,
				...("violations" in verdict
					? {
							diagrams: refusedDiagrams(
								doc.content,
								verdict.violations,
							),
						}
					: {}),
			});
		}
	}

	let updated: Awaited<ReturnType<typeof updateDocument>>;
	try {
		updated = await updateDocument(documentId, {
			...(args.title !== undefined
				? { title: args.title as string }
				: {}),
			...(content !== undefined ? { content } : {}),
			...(args.status !== undefined
				? {
						status: args.status as
							| "DRAFT"
							| "IN_PROGRESS"
							| "REVIEW"
							| "COMPLETE"
							| "FAILED",
					}
				: {}),
			...(args.changeDescription !== undefined
				? { changeDescription: args.changeDescription as string }
				: {}),
			lastEditedBy: session.userId,
			userId: session.userId,
			organizationId: session.organizationId ?? undefined,
			...(expectedVersion !== undefined
				? { expectedVersion }
				: slotsInvolved || runGuardedContentWrite
					? { expectedVersion: doc.version }
					: {}),
			...(expectedContentHash !== undefined
				? { expectedContentHash }
				: runGuardedContentWrite
					? { expectedContentHash: contentIdentity(doc.content) }
					: {}),
			// A run queued after the read above is refused by the write
			// itself too: `updateDocument` refuses a Proposal's content and
			// status writes under a run by default.
		});
	} catch (error) {
		// Last line of defence in the query layer (a completion may land
		// between the pre-read above and its own read).
		if (error instanceof IntegrationContractStatusManagedError) {
			return errorResult(error.message);
		}
		if (error instanceof DocumentGenerationInProgressError) {
			return errorResult(GENERATION_RUN_WRITING);
		}
		if (error instanceof DocumentVersionConflictError) {
			return errorResult(DOCUMENT_CHANGED_DURING_UPDATE);
		}
		throw error;
	}

	// Open editors refetch on `document_change`, so a collaborative room
	// holding the body this write replaced brings itself to the saved one
	// instead of saving the older body back (Fizzy #2946). Sent for every
	// update, as the editor's own save does. `emitDocumentChange` swallows its
	// own delivery failures.
	const { emitDocumentChange } = await import("@repo/api/lib/realtime");
	await emitDocumentChange({
		projectId: doc.projectId,
		documentId,
		action: "updated",
		userId: session.userId,
		userName: session.userName || "Anonymous",
		documentType: doc.type,
		documentTitle: updated.title,
	});

	return jsonResult({
		success: true,
		documentId: updated.id,
		title: updated.title,
		status: updated.status,
		version: updated.version,
		// With `version`, the base for a next guarded update, so a chained
		// write needs no second read. The same identity fabric_get_document
		// returns, of the body as stored.
		contentHash: contentIdentity(updated.content),
	});
}

// ─── Workspace Handlers ─────────────────────────────────────────────────────

// ─── Project Context Handlers ───────────────────────────────────────────────

/** Default / ceiling for one page of context body text, in characters. */
const CONTEXT_BODY_DEFAULT_MAX_LENGTH = 50_000;
const CONTEXT_BODY_MAX_LENGTH = 200_000;
// PostgreSQL substring positions are int4. Reserve one for its one-based index.
const CONTEXT_BODY_MAX_OFFSET = 2_147_483_646;

/** How long the presigned link to a stored file stays valid. */
const CONTEXT_FILE_URL_EXPIRY_SECONDS = 300;

async function handleListProjectContexts(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	if (args.format === "manifest") {
		const projectId =
			typeof args.projectId === "string" ? args.projectId : "";
		const access = projectId
			? await resolveGatewayProjectReadAccess(projectId, session)
			: null;
		if (!access?.organizationId)
			return errorResult(
				"Project context manifest not found or access denied.",
				{ code: "NOT_FOUND" },
			);
		const { readContextManifest, ContextManifestError } = await import(
			"@repo/api/modules/projects/lib/context-manifest-reader"
		);
		try {
			return jsonResult(
				await readContextManifest(
					{
						userId: session.userId,
						organizationId: access.organizationId,
						projectId,
					},
					{
						limit: args.limit,
						offset: args.offset,
						includeCodeContexts: args.includeCodeContexts,
						type: args.type,
					},
				),
			);
		} catch (error) {
			if (error instanceof ContextManifestError)
				return errorResult(error.message, { code: error.code });
			return errorResult("Context manifest could not be read.");
		}
	}
	if (args.format !== undefined && args.format !== "summary")
		return errorResult("Use format=summary or manifest.", {
			code: "INVALID_INPUT",
		});

	const {
		findConfidentialTranscriptContextIds,
		listProjectContextSummaries,
		resolveInheritedSourceGuidance,
	} = await import("@repo/database");

	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}

	if (!(await hasGatewayProjectAccess(projectId, session))) {
		return errorResult("Project not found or access denied");
	}

	const result = await listProjectContextSummaries({
		projectId,
		type: args.type as Parameters<
			typeof listProjectContextSummaries
		>[0]["type"],
		includeCodeContexts: args.includeCodeContexts === true,
		limit: Math.min((args.limit as number) ?? 50, 200),
		offset: (args.offset as number) ?? 0,
	});
	const [inheritedGuidance, confidential] = await Promise.all([
		resolveInheritedSourceGuidance({
			projectId,
			rows: result.contexts,
		}),
		// As fabric_get_project_context: a Parlume or confidential-series
		// transcript stays listed, but nothing derived from its words.
		findConfidentialTranscriptContextIds({
			projectId,
			contextIds: result.contexts.map((ctx) => ctx.id),
		}),
	]);

	return jsonResult({
		projectId,
		contexts: result.contexts.map((ctx) => ({
			id: ctx.id,
			type: ctx.type,
			title: resolveContextTitle(ctx),
			source: resolveContextProvider(ctx),
			filename: ctx.originalFilename,
			mimeType: ctx.mimeType,
			fileSizeBytes: ctx.fileSize,
			sourceUrl: ctx.sourceUrl,
			extractionStatus: ctx.extractionStatus,
			contentAvailable: ctx.hasContent,
			...(ctx.hasContent
				? {}
				: {
						unavailableReason: resolveContextUnavailableReason(ctx),
					}),
			hasOriginalFile: ctx.hasStoredFile,
			// The two fields fabric_update_project_context edits, and who last
			// edited them: pass these two back as its 'expected'.
			sourceType: ctx.sourceType,
			aiInstructions: ctx.aiInstructions,
			// What the model reads in place of an empty aiInstructions: the
			// connected document folder's description. Not an 'expected' value.
			inheritedSourceGuidance: inheritedGuidance.get(ctx.id) ?? null,
			metadataUpdatedAt: ctx.metadataUpdatedAt,
			metadataUpdatedByUserId: ctx.metadataUpdatedByUserId,
			// A synced file's key and version (fabric_upsert_project_context):
			// pass 'contentHash' back as its 'expectedContentHash' to replace it.
			// `sourcePath` is null on sources that were not pushed by path;
			// `contentHash` is set on every source holding content (Fizzy #2619).
			sourcePath: ctx.sourcePath,
			contentHash: confidential.has(ctx.id) ? null : ctx.contentHash,
			contentUpdatedAt: ctx.contentUpdatedAt,
			contentUpdatedByUserId: ctx.contentUpdatedByUserId,
			createdAt: ctx.createdAt,
			updatedAt: ctx.updatedAt,
		})),
		total: result.total,
		hasMore: result.hasMore,
		excludedCodeContexts: result.excludedCodeContexts,
	});
}

async function handleGetProjectContext(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const {
		findConfidentialTranscriptContextIds,
		getContextById,
		readProjectContextBodyPage,
		resolveInheritedSourceGuidance,
	} = await import("@repo/database");

	const contextId = args.contextId as string;
	if (!contextId) {
		return errorResult("contextId is required");
	}

	const ctx = await getContextById(contextId);
	if (!ctx) {
		return errorResult(CONTEXT_UNAVAILABLE);
	}

	// Tenant isolation: the unscoped lookup above resolves any row, so access
	// is decided here, on the parent project — the same gate every other
	// gateway read applies. The resolving form is used because the body
	// readers below need the project's hosting organization, not the
	// caller's: an invited guest's session sits in their own organization
	// while every child row of the project carries the host's. Null, or an
	// empty stored value, only for an org-less project, which then reads the
	// caller's own rows.
	const access = await resolveGatewayProjectReadAccess(
		ctx.projectId,
		session,
	);
	if (!access) {
		return errorResult(CONTEXT_UNAVAILABLE);
	}
	const hostOrganizationId = access.organizationId || null;
	// A confidential series' transcript stays out of later answers. The reader
	// can open the project, so saying why tells them nothing new.
	const confidential = await findConfidentialTranscriptContextIds({
		projectId: ctx.projectId,
		contextIds: [ctx.id],
	});
	if (confidential.size > 0) {
		return errorResult(CONFIDENTIAL_TRANSCRIPT, { code: "FORBIDDEN" });
	}

	const offset = (args.offset as number | undefined) ?? 0;
	const maxLength =
		(args.maxLength as number | undefined) ??
		CONTEXT_BODY_DEFAULT_MAX_LENGTH;
	if (
		!Number.isInteger(offset) ||
		offset < 0 ||
		offset > CONTEXT_BODY_MAX_OFFSET
	) {
		return errorResult(
			`offset must be an integer between 0 and ${CONTEXT_BODY_MAX_OFFSET}`,
		);
	}
	if (
		!Number.isInteger(maxLength) ||
		maxLength < 1 ||
		maxLength > CONTEXT_BODY_MAX_LENGTH
	) {
		return errorResult(
			`maxLength must be an integer between 1 and ${CONTEXT_BODY_MAX_LENGTH}`,
		);
	}

	// Crawled PATH_PREFIX pages and captured Teams/Slack conversations keep
	// their text off the row; the shared reader knows where, pages it, and
	// treats a whitespace-only body as nothing to read — the Class A branch of
	// `resolveContextUnavailableReason` then points at the original file.
	const {
		content: page,
		contentLength,
		returnedLength,
		truncated,
		hasReadableText,
	} = await readProjectContextBodyPage(
		ctx,
		{ userId: session.userId, organizationId: hostOrganizationId },
		{ offset, maxLength },
	);

	const originalFile = await resolveOriginalFileLink(ctx);
	const inheritedGuidance = await resolveInheritedSourceGuidance({
		projectId: ctx.projectId,
		rows: [ctx],
	});

	return jsonResult({
		id: ctx.id,
		projectId: ctx.projectId,
		type: ctx.type,
		title: resolveContextTitle(ctx),
		source: resolveContextProvider(ctx),
		filename: ctx.originalFilename,
		mimeType: ctx.mimeType,
		fileSizeBytes: ctx.fileSize,
		sourceUrl: ctx.sourceUrl,
		extractionStatus: ctx.extractionStatus,
		// The two fields fabric_update_project_context edits, and who last
		// edited them: pass these two back as its 'expected'.
		sourceType: ctx.sourceType,
		aiInstructions: ctx.aiInstructions,
		// What the model reads in place of an empty aiInstructions: the
		// connected document folder's description. Not an 'expected' value.
		inheritedSourceGuidance: inheritedGuidance.get(ctx.id) ?? null,
		metadataUpdatedAt: ctx.metadataUpdatedAt,
		metadataUpdatedByUserId: ctx.metadataUpdatedByUserId,
		// A synced file's key and version (fabric_upsert_project_context):
		// pass 'contentHash' back as its 'expectedContentHash' to replace it.
		// `sourcePath` is null on sources that were not pushed by path;
		// `contentHash` is set on every source holding content (Fizzy #2619).
		sourcePath: ctx.sourcePath,
		contentHash: ctx.contentHash,
		contentUpdatedAt: ctx.contentUpdatedAt,
		contentUpdatedByUserId: ctx.contentUpdatedByUserId,
		createdAt: ctx.createdAt,
		updatedAt: ctx.updatedAt,
		contentAvailable: hasReadableText,
		...(hasReadableText
			? {}
			: { unavailableReason: resolveContextUnavailableReason(ctx) }),
		content: page,
		contentLength,
		offset,
		returnedLength,
		truncated,
		...(truncated ? { nextOffset: offset + returnedLength } : {}),
		...(originalFile ? { originalFile } : {}),
	});
}

/** Bounds on the two editable context fields — the same as `projects.contexts.updateMetadata`. */
const CONTEXT_SOURCE_TYPE_MAX_LENGTH = 80;
const CONTEXT_AI_INSTRUCTIONS_MAX_LENGTH = 500;
/**
 * Ceiling on each `expected` value. Generous — a stored value that predates
 * today's bounds still has to be expressible — but finite, so the comparison
 * never receives an unbounded string.
 */
const CONTEXT_EXPECTED_MAX_LENGTH = 2000;

type ContextMetadataArg =
	| { ok: true; value: string | null | undefined }
	| { ok: false; error: string };

/**
 * Validate one editable field the way the oRPC procedure's zod schema does:
 * absent leaves it alone, `null` clears it, a string is trimmed and bounded.
 * A blank label is refused rather than read as "clear" — the procedure
 * refuses it too, and an agent that meant to clear should say so with null.
 */
function readContextMetadataArg(
	args: Record<string, unknown>,
	field: "sourceType" | "aiInstructions",
): ContextMetadataArg {
	const raw = args[field];
	if (raw === undefined || raw === null) {
		return { ok: true, value: raw };
	}
	if (typeof raw !== "string") {
		return {
			ok: false,
			error: `${field} must be a string; pass null to clear it`,
		};
	}
	const value = raw.trim();
	if (field === "sourceType") {
		if (
			value.length === 0 ||
			value.length > CONTEXT_SOURCE_TYPE_MAX_LENGTH
		) {
			return {
				ok: false,
				error: `sourceType must be 1-${CONTEXT_SOURCE_TYPE_MAX_LENGTH} characters; pass null to clear it`,
			};
		}
		return { ok: true, value };
	}
	if (value.length > CONTEXT_AI_INSTRUCTIONS_MAX_LENGTH) {
		return {
			ok: false,
			error: `aiInstructions must be at most ${CONTEXT_AI_INSTRUCTIONS_MAX_LENGTH} characters`,
		};
	}
	return { ok: true, value };
}

/**
 * `fabric_update_project_context` — the Context tab's source-details edit,
 * and nothing more: a context's type label and AI instructions. Title, type
 * and body stay out of reach because no surface in the app edits them, and an
 * API key never grants more than the UI.
 *
 * Order matters:
 *  1. Validate, including the required `expected` compare-and-swap values.
 *  2. Resolve the caller's LIVE CONTEXT_UPDATE on the project — the same
 *     permission the procedure's middleware requires — and the project's
 *     hosting organization, before any read of the context, so an id in a
 *     project the caller cannot edit is never probed. An organization key is
 *     held to its own organization here, explicitly.
 *  3. Write through `updateContextMetadata`, the procedure's own write, under
 *     the HOSTING organization — the tenant the app writes under for the same
 *     person, invited guests included. A row outside that project or tenant
 *     reads as not-found; a row whose values moved since the caller read them
 *     is refused with the current values and nothing written.
 *  4. On an actual change only: the audit row (same builder as the
 *     procedure) and the realtime event that refreshes an open Context tab.
 */
async function handleUpdateProjectContext(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const contextId = args.contextId as string;
	const projectId = args.projectId as string;
	if (!contextId) {
		return errorResult("contextId is required");
	}
	if (!projectId) {
		return errorResult("projectId is required");
	}

	const sourceType = readContextMetadataArg(args, "sourceType");
	if (!sourceType.ok) {
		return errorResult(sourceType.error);
	}
	const aiInstructions = readContextMetadataArg(args, "aiInstructions");
	if (!aiInstructions.ok) {
		return errorResult(aiInstructions.error);
	}
	if (sourceType.value === undefined && aiInstructions.value === undefined) {
		return errorResult(
			"Nothing to update: pass sourceType, aiInstructions, or both",
		);
	}

	const expectedArg = args.expected;
	const isNullableString = (value: unknown) =>
		value === null ||
		(typeof value === "string" &&
			value.length <= CONTEXT_EXPECTED_MAX_LENGTH);
	if (
		!expectedArg ||
		typeof expectedArg !== "object" ||
		Array.isArray(expectedArg) ||
		!isNullableString(
			(expectedArg as Record<string, unknown>).sourceType,
		) ||
		!isNullableString(
			(expectedArg as Record<string, unknown>).aiInstructions,
		)
	) {
		return errorResult(
			`expected is required: pass the sourceType and aiInstructions you last read from fabric_get_project_context (each at most ${CONTEXT_EXPECTED_MAX_LENGTH} characters), using null for an empty field`,
		);
	}
	const expected = expectedArg as {
		sourceType: string | null;
		aiInstructions: string | null;
	};

	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"CONTEXT_UPDATE",
	);
	if (access.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access.status === "forbidden") {
		return errorResult(
			"No permission to edit context sources in this project",
		);
	}
	const hostOrganizationId = access.organizationId;

	const { normalizeContextMetadataValue, updateContextMetadata } =
		await import("@repo/database");
	const result = await updateContextMetadata(
		contextId,
		projectId,
		{ userId: session.userId, organizationId: hostOrganizationId },
		{ sourceType: sourceType.value, aiInstructions: aiInstructions.value },
		{
			expected: {
				sourceType: expected.sourceType,
				aiInstructions: expected.aiInstructions,
			},
		},
	);

	if (result.status === "not-found") {
		return errorResult("Context not found in this project");
	}
	if (result.status === "stale") {
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						error: "This context's sourceType or aiInstructions changed since you read them, so nothing was written. Re-read the context and retry with the current values as 'expected'.",
						// Normalised, like the procedure's CONFLICT: exactly what
						// to pass back as 'expected' on the retry.
						current: {
							sourceType: normalizeContextMetadataValue(
								result.current.sourceType,
							),
							aiInstructions: normalizeContextMetadataValue(
								result.current.aiInstructions,
							),
							metadataUpdatedByUserId:
								result.current.metadataUpdatedByUserId,
						},
					}),
				},
			],
			isError: true,
		};
	}

	const ctx = result.context;
	if (result.status === "updated") {
		// Audit row, the same one the procedure writes — see
		// {@link gatewayAuditRequest} for why a synthetic request context is safe
		// here. `recordAuditFromRequest` never throws and runs the shared
		// sensitive-key redactor before insert.
		try {
			const { recordAuditFromRequest } = await import(
				"@repo/api/lib/audit"
			);
			recordAuditFromRequest(gatewayAuditRequest(session), {
				...buildContextMetadataAuditEvent({
					organizationId: hostOrganizationId,
					projectId,
					context: ctx,
					before: result.before,
					after: result.after,
					changed: result.changed,
					via: "mcp-gateway",
				}),
				actor: parlumeAuditActor(session),
			});
		} catch (error) {
			console.warn(
				"[MCP Gateway] project_context metadata audit failed:",
				{
					error: error instanceof Error ? error.message : error,
					stack: error instanceof Error ? error.stack : undefined,
				},
			);
		}

		// Refreshes an open Context tab, exactly as the procedure's save does.
		// `emitContextChange` swallows its own delivery failures.
		const { emitContextChange } = await import("@repo/api/lib/realtime");
		await emitContextChange({
			projectId,
			contextId: ctx.id,
			action: "updated",
			userId: session.userId,
			userName: session.userName || "Anonymous",
			contextType: ctx.type,
			contextName:
				ctx.originalFilename ||
				ctx.sourceTitle ||
				`${ctx.type} context`,
		});
	}

	return jsonResult({
		success: true,
		// False when the values already matched: nothing was written, stamped
		// or audited, so a repeated call is harmless.
		updated: result.status === "updated",
		id: ctx.id,
		projectId: ctx.projectId,
		sourceType: ctx.sourceType,
		aiInstructions: ctx.aiInstructions,
		metadataUpdatedAt: ctx.metadataUpdatedAt,
		metadataUpdatedByUserId: ctx.metadataUpdatedByUserId,
		updatedAt: ctx.updatedAt,
	});
}

/**
 * Bound on `sourcePath` as sent, before normalising — the same as the
 * procedure's. The stored path is held to 512 characters by the normaliser;
 * this only keeps an unbounded string out of it.
 */
const SYNCED_CONTEXT_SOURCE_PATH_INPUT_MAX_LENGTH = 2048;

/** What to tell the agent about each non-conflict outcome. */
const SYNCED_CONTEXT_OUTCOME_MESSAGES = {
	created:
		"Created a new context source for this path. It is being indexed for search.",
	updated:
		"Replaced the stored version of this file. It is being re-indexed for search.",
	unchanged:
		"The same content is already stored under this path. Nothing was written.",
	duplicate:
		"Identical content is already in this project under another source, so nothing was created. 'duplicateOfContextId' is that source.",
	moved: "Renamed the source at 'movedFromSourcePath' to this path; its content is unchanged. It is being re-indexed under the new name.",
} as const;

/**
 * `fabric_upsert_project_context` — push a text file into a project's Context
 * by its relative path (Fizzy #2616). The MCP half of synced knowledge files;
 * the oRPC half is `projects.contexts.upsertSyncedFile`, and both call the
 * same `upsertSyncedContext`, which validates, writes, starts the (re-)embed
 * and records the audit row.
 *
 * Order matters:
 *  1. Check the argument types — nothing about the project yet.
 *  2. Resolve the caller's LIVE CONTEXT_CREATE on the project and its hosting
 *     organization, before anything reads a context row, with the
 *     organization-key binding applied. Wildcard keys included: the scope at
 *     the dispatcher is a ceiling, this is the floor.
 *  3. Write through `upsertSyncedContext` under the HOSTING organization — the
 *     tenant the app writes under for the same person, invited guests
 *     included.
 *  4. A conflict is an error result carrying the stored hash and who last
 *     changed it (never the stored content): nothing was written, and the
 *     agent must re-read before it may replace the file. With `current: null`
 *     the file it named was deleted since; it is told to call again without
 *     `expectedContentHash` to recreate it, which answers `duplicate` instead
 *     if that content already exists elsewhere in the project.
 */
async function handleUpsertProjectContext(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const {
		projectId,
		sourcePath,
		content,
		title,
		expectedContentHash,
		movedFromSourcePath,
	} = args;
	if (typeof projectId !== "string" || projectId.length === 0) {
		return errorResult("projectId is required");
	}
	if (typeof sourcePath !== "string" || sourcePath.length === 0) {
		return errorResult(
			"sourcePath is required: the file's path relative to your working tree, e.g. docs/architecture.md",
		);
	}
	if (sourcePath.length > SYNCED_CONTEXT_SOURCE_PATH_INPUT_MAX_LENGTH) {
		return errorResult(
			`sourcePath is longer than ${SYNCED_CONTEXT_SOURCE_PATH_INPUT_MAX_LENGTH} characters`,
		);
	}
	if (typeof content !== "string") {
		return errorResult("content is required: the file's full text");
	}
	if (title !== undefined && title !== null && typeof title !== "string") {
		return errorResult("title must be a string");
	}
	if (
		expectedContentHash !== undefined &&
		expectedContentHash !== null &&
		typeof expectedContentHash !== "string"
	) {
		return errorResult(
			"expectedContentHash must be the 'contentHash' string of the stored version",
		);
	}
	if (
		movedFromSourcePath !== undefined &&
		movedFromSourcePath !== null &&
		(typeof movedFromSourcePath !== "string" ||
			movedFromSourcePath.length >
				SYNCED_CONTEXT_SOURCE_PATH_INPUT_MAX_LENGTH)
	) {
		return errorResult(
			`movedFromSourcePath must be the file's previous path, a string of at most ${SYNCED_CONTEXT_SOURCE_PATH_INPUT_MAX_LENGTH} characters`,
		);
	}

	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"CONTEXT_CREATE",
	);
	if (access.status === "not-found") {
		return errorResult("Project not found or access denied");
	}
	if (access.status === "forbidden") {
		return errorResult(
			"No permission to add context sources to this project",
		);
	}

	const { upsertSyncedContext } = await import(
		"@repo/api/modules/projects/lib/upsert-synced-context"
	);
	let result: Awaited<ReturnType<typeof upsertSyncedContext>>;
	try {
		result = await upsertSyncedContext({
			projectId,
			sourcePath,
			content,
			title: title ?? undefined,
			expectedContentHash: expectedContentHash ?? undefined,
			movedFromSourcePath: movedFromSourcePath || undefined,
			userId: session.userId,
			organizationId: access.organizationId,
			via: "mcp-gateway",
			request: gatewayAuditRequest(session),
		});
	} catch (error) {
		// A Living Memory repository sync's refusal (Living Memory design
		// 2026-09-23 §6): checked first, and by its own `data.code`, never by
		// matching `instructionRefusalMessage`'s generic CONFLICT text —
		// this is a distinct outcome from a hash conflict (there is no
		// version to name and retry; the file changes in the repository, via
		// "Sync now"), so the code and the repository/ref travel with the
		// message rather than being flattened into a sentence.
		const { repositoryManagedBody } = await import(
			"@repo/api/modules/projects/lib/repository-managed"
		);
		const managed = repositoryManagedBody(error);
		if (managed) {
			return {
				content: [{ type: "text", text: JSON.stringify(managed) }],
				isError: true,
			};
		}
		// The shared function's own refusals (a bad path, empty or oversized
		// content, a malformed hash) are written for the caller and quoted
		// back. Anything else — a Prisma or storage error — names internals
		// and gets one generic sentence, with the detail in the server log.
		const refusal = instructionRefusalMessage(error);
		if (refusal !== null) {
			return errorResult(refusal);
		}
		console.error("[MCP Gateway] fabric_upsert_project_context failed:", {
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
		return errorResult(
			"Could not save the file to the project's Context. Try again: if this call did land, the retry is answered 'unchanged'.",
		);
	}

	if (result.status === "conflict") {
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify({
						...result,
						error:
							result.moveNotApplied?.reason === "source-changed"
								? `The file at ${result.moveNotApplied.movedFromSourcePath} was changed on the server since the version you named in 'expectedContentHash', so nothing was written and it was not moved. Read it with fabric_get_project_context and call again with its current.contentHash.`
								: result.current === null
									? "The file you named in 'expectedContentHash' was deleted on the server since you read it, so nothing was written. Call again without 'expectedContentHash' to recreate it, which answers 'duplicate' instead if that content already exists elsewhere in the project."
									: "This path holds a different version than the one you named in 'expectedContentHash' (or you named none), so nothing was written. Read it with fabric_get_project_context, merge your change into it, and push again with current.contentHash as 'expectedContentHash'.",
					}),
				},
			],
			isError: true,
		};
	}

	return jsonResult({
		...result,
		message: SYNCED_CONTEXT_OUTCOME_MESSAGES[result.status],
	});
}

// ─── Coding Instructions Handlers ───────────────────────────────────────────

const INSTRUCTION_BODY_DEFAULT_MAX_LENGTH = 50_000;
const INSTRUCTION_BODY_MAX_OFFSET = 2_147_483_646;

/**
 * Resolve the project's published (READY) instruction snapshot for a tool
 * call, or report why there isn't one to read.
 *
 * `getPublishedInstructionSnapshot` is UNSCOPED (it is a project-level
 * pointer, not a tenant-filtered query), so the org match below is
 * load-bearing rather than defense in depth: without it, the pointer of any
 * project id the caller can name would be readable.
 *
 * The comparison is against the PROJECT'S HOSTING organization —
 * `getProjectAccessContext`'s answer, which is the same single query
 * `hasProjectAccess` wraps — and NOT against `session.organizationId`. Spec
 * §6.5 requires exactly that, "so invited guests keep access and cross-org
 * IDs fail as 404", and the two are not the same value: a project-scoped
 * guest holds no membership in the host organization, so their MCP session
 * is scoped to their own. Comparing against the session org denied them what
 * the browser grants them on the same project, because the oRPC side
 * resolves the middleware's `effectiveWriteOrgId` — the hosting org — for
 * the same person (`packages/api/orpc/procedures.ts`
 * `resolveOrganizationId`, reached through
 * `requireProjectPermission`/`grantProjectAccess`).
 *
 * Cross-org ids still fail: `getProjectAccessContext` returns null when the
 * caller has no tie to the project at all, and a snapshot whose
 * `organizationId` is not the project's host org can never match. A mismatch
 * is reported identically to "nothing published" — never a separate error —
 * so a caller cannot use this to learn that a snapshot exists.
 */
type PublishedInstructionSnapshot = NonNullable<
	Awaited<ReturnType<typeof GetPublishedInstructionSnapshotFn>>
>;

// An explicit discriminated union, rather than relying on inference: with an
// inferred return type, TypeScript adds an implicit `error?: undefined` to
// the branches below that don't set `error` (and the converse on the branch
// that does), which defeats `"error" in resolved` narrowing at every call
// site and types `resolved.error` as `ToolCallResult | undefined`.
type ResolvedInstructionSnapshot =
	| { error: ToolCallResult }
	// `organizationId` is the already-authorized value `resolveInstructionProjectAccess`
	// resolved for this caller (Fizzy #2709 review) — carried here so a "nothing
	// published" response can still report the project's current repository-sync
	// configuration without a second, unscoped lookup. `null` for a personal
	// project, which `resolveCurrentInstructionRepository` cannot be scoped to.
	| { projectId: string; organizationId: string | null; snapshot: null }
	| { projectId: string; snapshot: PublishedInstructionSnapshot };

/** The one answer every coding-instructions refusal gives for a project this caller may not reach. */
const INSTRUCTION_PROJECT_DENIED = "Project not found or access denied";

/**
 * The caller's access to a project, or the refusal, for every
 * coding-instructions tool.
 *
 * It is {@link resolveGatewayProjectReadAccess} — the same read gate every
 * project-scoped read tool applies: project-authoritative access, so an
 * invited guest keeps what the app gives them, plus
 * {@link credentialMayReachHost}, so an `org_` key never reaches another
 * organization's project. That binding matters doubly here: without it, a key
 * issued for organization A whose creator is a guest on a project hosted by B
 * reached B — a read on the three read tools, and a WRITE once the proposal
 * tool landed.
 *
 * The refusal is identical either way, and generic: a caller must not learn
 * from it that a project id exists in someone else's tenant.
 *
 * `organizationId` comes back possibly `null` — a personal project — and is
 * passed on rather than refused here, because each caller already has its own
 * fail-closed arm for it: the snapshot's non-null `organizationId` column can
 * never equal `null`, and `requireHostingOrganizationId` inside
 * `submitInstructionChange` throws FORBIDDEN. An organization key is refused
 * for such a project by the credential binding, which is the stricter answer
 * and the right one.
 */
async function resolveInstructionProjectAccess(
	projectId: string,
	session: GatewaySession,
): Promise<{ organizationId: string | null } | { error: ToolCallResult }> {
	// Live access check first, unconditional (wildcard keys included).
	const access = await resolveGatewayProjectReadAccess(projectId, session);
	if (!access) {
		return { error: errorResult(INSTRUCTION_PROJECT_DENIED) };
	}
	return { organizationId: access.organizationId };
}

/**
 * Whether the caller LIVE holds `INSTRUCTION_READ` on the project, resolved
 * the way the v1 route does (`resolveEffectiveProjectPermissions`). Discovery
 * (`getProjectAccessContext`) is not the permission: every key surface checks
 * the creator's current permission unconditionally, so the read tools do not
 * rely on the two happening to coincide for today's roles.
 */
async function callerHoldsInstructionRead(
	projectId: string,
	session: GatewaySession,
): Promise<boolean> {
	const [
		{ resolveEffectiveProjectPermissions },
		{ hasPermission, Permissions },
	] = await Promise.all([
		import("@repo/api/lib/effective-project-permissions"),
		import("@repo/database"),
	]);
	const effective = await resolveEffectiveProjectPermissions(
		projectId,
		session.userId,
	);
	return (
		effective !== null &&
		hasPermission(effective.permissions, Permissions.INSTRUCTION_READ)
	);
}

/**
 * Direct repository reads do not pass through the legacy snapshot resolver,
 * so they must retain both halves of that resolver's read gate: a credential
 * may reach this project's host and its user currently holds instruction read.
 */
async function callerCanReadInstructions(
	projectId: string,
	session: GatewaySession,
): Promise<boolean> {
	return (
		(await hasGatewayProjectAccess(projectId, session)) &&
		(await callerHoldsInstructionRead(projectId, session))
	);
}

/**
 * `requireRead` is set by the read tools (list, file, bundle, checks) and not
 * by the lesson tool, which only looks at the published version before a
 * write whose own gate is unchanged. A refusal reads as an inaccessible
 * project does.
 */
async function resolvePublishedInstructionSnapshot(
	args: Record<string, unknown>,
	session: GatewaySession,
	options: { requireRead?: boolean } = {},
): Promise<ResolvedInstructionSnapshot> {
	const projectId = args.projectId as string;
	if (!projectId) {
		return { error: errorResult("projectId is required") };
	}
	const access = await resolveInstructionProjectAccess(projectId, session);
	if ("error" in access) {
		return { error: access.error };
	}
	if (
		options.requireRead === true &&
		!(await callerHoldsInstructionRead(projectId, session))
	) {
		return { error: errorResult(INSTRUCTION_PROJECT_DENIED) };
	}
	const { getPublishedInstructionSnapshot } = await import("@repo/database");
	const snapshot = await getPublishedInstructionSnapshot(projectId);
	if (
		!snapshot ||
		snapshot.status !== "READY" ||
		// READY is the transition that WRITES the digest, so a READY snapshot
		// without one is an invariant guard rather than a reachable state.
		// It is here so this resolver and the `codingInstructions` summary —
		// which needs a digest to advertise and so already requires one —
		// can never give two different answers about the same project.
		snapshot.digest === null ||
		snapshot.projectId !== projectId ||
		// A personal project resolves `organizationId: null`, which this
		// non-null column can never equal — the fail-closed arm, reached only
		// by a project this organization-only surface should not serve.
		snapshot.organizationId !== access.organizationId
	) {
		return {
			projectId,
			organizationId: access.organizationId,
			snapshot: null,
		};
	}
	return { projectId, snapshot };
}

/**
 * The project's current repository-sync configuration for a "nothing
 * published" result (Fizzy #2709 review) — `null` when the resolved access
 * carries no organization (a personal project), since
 * `resolveCurrentInstructionRepository` is organization-scoped and cannot
 * answer for one.
 */
async function nullSnapshotRepository(
	resolved: Extract<ResolvedInstructionSnapshot, { snapshot: null }>,
): Promise<PublishedInstructionRepositoryConfig | null> {
	if (!resolved.organizationId) {
		return null;
	}
	const { resolveCurrentInstructionRepository } = await import(
		"@repo/database"
	);
	return resolveCurrentInstructionRepository(
		resolved.projectId,
		resolved.organizationId,
	);
}

/**
 * The snapshot header both instruction tools put on every response, plus the
 * project's current repository-sync configuration (Fizzy #2709) — a SIBLING
 * of the snapshot header in the tool's result, not part of it, since it
 * describes the project's present configuration rather than this snapshot.
 */
async function instructionSnapshotSummary(
	snapshot: PublishedInstructionSnapshot,
): Promise<{
	summary: {
		id: string;
		version: number;
		digest: string;
		fileCount: number;
		source: PublishedInstructionSourceType;
	};
	repository: PublishedInstructionRepositoryConfig | null;
}> {
	const { resolveInstructionSnapshotSource } = await import("@repo/database");
	const { source, repository } = await resolveInstructionSnapshotSource(
		snapshot.projectId,
		snapshot.organizationId,
		snapshot,
	);
	return {
		summary: {
			id: snapshot.id,
			version: snapshot.version,
			digest: snapshot.digest ?? "",
			fileCount: snapshot.fileCount,
			source,
		},
		repository,
	};
}

/** The longest `sinceDigest` accepted, mirroring the tools' input schemas. */
const INSTRUCTION_DIGEST_MAX_LENGTH = 128;

type InstructionChanges = {
	added: string[];
	removed: string[];
	changed: string[];
};

/**
 * What a caller's `sinceDigest` turned out to mean for the snapshot published
 * now.
 *
 * `unchanged: true` is the whole point of the argument: the caller already has
 * this exact content, so the handler answers with the header and stops — no
 * file rows listed, and in the bundle tool no zip built and no URL minted.
 *
 * `changes: null` on the changed arm means the base digest is not one this
 * project has ever published, or is one the retention sweep has since pruned.
 * The caller cannot be told what changed, so it should take a full copy — the
 * rest of the response, which is the full answer, is still there.
 */
type InstructionDelta =
	| { unchanged: true; changes: InstructionChanges }
	| {
			unchanged: false;
			changes: InstructionChanges | null;
			since?: { id: string; version: number; digest: string };
	  };

const NO_INSTRUCTION_CHANGES: InstructionChanges = {
	added: [],
	removed: [],
	changed: [],
};

/**
 * Reads `sinceDigest` off the arguments, or reports why it is unusable.
 */
function readSinceDigest(
	args: Record<string, unknown>,
): { digest?: string } | { error: ToolCallResult } {
	const raw = args.sinceDigest;
	if (raw === undefined || raw === null) {
		return {};
	}
	if (
		typeof raw !== "string" ||
		raw.length === 0 ||
		raw.length > INSTRUCTION_DIGEST_MAX_LENGTH
	) {
		return {
			error: errorResult(
				`sinceDigest must be a string of 1 to ${INSTRUCTION_DIGEST_MAX_LENGTH} characters.`,
			),
		};
	}
	return { digest: raw };
}

async function resolveInstructionDelta(
	sinceDigest: string,
	projectId: string,
	snapshot: PublishedInstructionSnapshot,
): Promise<InstructionDelta> {
	if (sinceDigest === snapshot.digest) {
		return { unchanged: true, changes: NO_INSTRUCTION_CHANGES };
	}
	const { getInstructionManifestDiff } = await import("@repo/database");
	// Scoped by project AND by the hosting organization the resolver has
	// already compared to this caller's project access, so a digest belonging
	// to another project — or a row mis-tagged with another tenant — is simply
	// an unknown base rather than a window into it.
	const diff = await getInstructionManifestDiff({
		projectId,
		organizationId: snapshot.organizationId,
		baseDigest: sinceDigest,
		headSnapshotId: snapshot.id,
	});
	if (!diff) {
		return { unchanged: false, changes: null };
	}
	return {
		unchanged: false,
		changes: {
			added: diff.added,
			removed: diff.removed,
			changed: diff.changed,
		},
		since: diff.base,
	};
}

/**
 * The Coding Instructions set a list call narrows to (`set`, a slug from
 * `fabric_list_instruction_sets`): its folder's files, under their full
 * paths, so `fabric_get_project_instruction` reads them as listed. Asked only
 * after the caller is known to read the project's instructions, so a slug
 * says nothing to anyone else.
 */
async function instructionSetFilter(
	args: Record<string, unknown>,
	projectId: string,
	session: GatewaySession,
): Promise<
	{ filter: (body: unknown) => unknown } | { error: ToolCallResult } | null
> {
	const slug = args.set;
	if (slug === undefined) {
		return null;
	}
	if (typeof slug !== "string" || slug.length === 0) {
		return { error: errorResult("set must be a set's slug") };
	}
	if (!(await callerCanReadInstructions(projectId, session))) {
		return { error: errorResult("Project not found or access denied") };
	}
	const { findInstructionSet, listInstructionSets, pathInInstructionSet } =
		await import("@repo/database");
	const set = await findInstructionSet(projectId, { slug });
	if (!set) {
		const known = (await listInstructionSets(projectId)).map((s) => s.slug);
		return {
			error: errorResult(
				known.length > 0
					? `No set "${slug}". Sets: ${known.join(", ")}`
					: "This project has no Coding Instructions sets",
			),
		};
	}
	return {
		filter: (body) => {
			if (
				typeof body !== "object" ||
				body === null ||
				!("files" in body) ||
				!Array.isArray(body.files)
			) {
				return body;
			}
			return {
				...body,
				set: { slug: set.slug, folder: set.folder },
				files: body.files.filter(
					(file: { path?: unknown }) =>
						typeof file.path === "string" &&
						pathInInstructionSet(file.path, set) !== null,
				),
			};
		},
	};
}

async function handleListProjectInstructions(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const since = readSinceDigest(args);
	if ("error" in since) {
		return since.error;
	}
	const projectId = args.projectId;
	if (typeof projectId !== "string" || projectId.length === 0) {
		return errorResult("projectId is required");
	}
	const setFilter = await instructionSetFilter(args, projectId, session);
	if (setFilter && "error" in setFilter) {
		return setFilter.error;
	}
	const respond = (body: unknown) =>
		jsonResult(setFilter ? setFilter.filter(body) : body);
	const direct = await handleDirectInstructionList({
		args,
		projectId,
		session,
		access: {
			ensureInstructionRead: () =>
				callerCanReadInstructions(projectId, session),
			jsonResult: respond,
			errorResult,
		},
	});
	if (direct !== null) {
		return direct;
	}
	const resolved = await resolvePublishedInstructionSnapshot(args, session, {
		requireRead: true,
	});
	if ("error" in resolved) {
		return resolved.error;
	}
	if (!resolved.snapshot) {
		return jsonResult({
			snapshot: null,
			repository: await nullSnapshotRepository(resolved),
			files: [],
			message: "This project has no published coding instructions yet.",
		});
	}
	let delta: InstructionDelta | undefined;
	if (since.digest !== undefined) {
		delta = await resolveInstructionDelta(
			since.digest,
			resolved.projectId,
			resolved.snapshot,
		);
		if (delta.unchanged) {
			const unchangedHeader = await instructionSnapshotSummary(
				resolved.snapshot,
			);
			return jsonResult({
				snapshot: unchangedHeader.summary,
				repository: unchangedHeader.repository,
				...delta,
			});
		}
	}
	const { listInstructionFiles } = await import("@repo/database");
	// The oRPC twin uses this same list (`list-files.ts`).
	const kind = args.kind as string | undefined;
	if (
		kind !== undefined &&
		!INSTRUCTION_FILE_KINDS.includes(kind as InstructionFileKind)
	) {
		return errorResult(
			`Unknown kind. Valid kinds: ${INSTRUCTION_FILE_KINDS.join(", ")}`,
		);
	}
	const query = args.query as string | undefined;
	const files = await listInstructionFiles(
		resolved.snapshot.id,
		resolved.snapshot.organizationId,
		{ kind: kind as InstructionFileKind | undefined, query },
	);
	const header = await instructionSnapshotSummary(resolved.snapshot);
	return respond({
		snapshot: header.summary,
		repository: header.repository,
		files: files.map((f) => ({
			path: f.path,
			kind: f.kind,
			name: f.name,
			description: f.description,
			size: f.size,
			mimeType: f.mimeType,
			isText: f.isText,
			sha256: f.sha256,
		})),
		...(delta ?? {}),
	});
}

async function handleGetProjectInstruction(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = args.projectId;
	if (typeof projectId !== "string" || projectId.length === 0) {
		return errorResult("projectId is required");
	}
	const path = args.path;
	if (typeof path !== "string" || path.length === 0) {
		return errorResult("path is required");
	}
	const offset = (args.offset as number | undefined) ?? 0;
	const maxLength =
		(args.maxLength as number | undefined) ??
		INSTRUCTION_BODY_DEFAULT_MAX_LENGTH;
	if (
		!Number.isInteger(offset) ||
		offset < 0 ||
		offset > INSTRUCTION_BODY_MAX_OFFSET
	) {
		return errorResult(
			`offset must be an integer between 0 and ${INSTRUCTION_BODY_MAX_OFFSET}`,
		);
	}
	if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 200_000) {
		return errorResult("maxLength must be an integer between 1 and 200000");
	}
	const direct = await handleDirectInstructionFile({
		args,
		projectId,
		path,
		offset,
		maxLength,
		session,
		access: {
			ensureInstructionRead: () =>
				callerCanReadInstructions(projectId, session),
			jsonResult,
			errorResult,
		},
	});
	if (direct !== null) {
		return direct;
	}
	const resolved = await resolvePublishedInstructionSnapshot(args, session, {
		requireRead: true,
	});
	if ("error" in resolved) {
		return resolved.error;
	}
	if (!resolved.snapshot) {
		return errorResult(
			"This project has no published coding instructions yet.",
		);
	}
	const { getInstructionFileByPath } = await import("@repo/database");
	const { getStorageProvider } = await import("@repo/storage");
	const { config } = await import("@repo/config");
	const file = await getInstructionFileByPath(
		resolved.snapshot.id,
		resolved.snapshot.organizationId,
		path,
	);
	if (!file || file.projectId !== resolved.projectId) {
		return errorResult("File not found");
	}
	const storage = getStorageProvider();
	const bucket = config.storage.bucketNames.skills;
	const base = {
		path: file.path,
		kind: file.kind,
		name: file.name,
		description: file.description,
		size: file.size,
		mimeType: file.mimeType,
		isText: file.isText,
		mode: file.mode,
		snapshotVersion: resolved.snapshot.version,
	};
	if (!file.isText) {
		const url = await storage.getSignedUrl(file.storageKey, {
			bucket,
			expiresIn: 300,
		});
		return jsonResult({
			...base,
			body: null,
			truncated: false,
			nextOffset: null,
			url,
		});
	}
	const { data } = await storage.downloadFile(file.storageKey, { bucket });
	const chars = Array.from(data.toString("utf8"));
	const end = offset + maxLength;
	return jsonResult({
		...base,
		body: chars.slice(offset, end).join(""),
		offset,
		truncated: end < chars.length,
		nextOffset: end < chars.length ? end : null,
		url: null,
	});
}

async function handleGetProjectInstructionBundle(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const since = readSinceDigest(args);
	if ("error" in since) {
		return since.error;
	}
	const projectId = args.projectId;
	if (typeof projectId !== "string" || projectId.length === 0) {
		return errorResult("projectId is required");
	}
	const direct = await handleDirectInstructionBundle({
		projectId,
		session,
		access: {
			ensureInstructionRead: () =>
				callerCanReadInstructions(projectId, session),
			jsonResult,
			errorResult,
		},
	});
	if (direct !== null) {
		return direct;
	}
	const resolved = await resolvePublishedInstructionSnapshot(args, session, {
		requireRead: true,
	});
	if ("error" in resolved) {
		return resolved.error;
	}
	if (!resolved.snapshot) {
		return errorResultWithRepository(
			"This project has no published coding instructions yet.",
			await nullSnapshotRepository(resolved),
		);
	}
	let delta: InstructionDelta | undefined;
	if (since.digest !== undefined) {
		delta = await resolveInstructionDelta(
			since.digest,
			resolved.projectId,
			resolved.snapshot,
		);
		// Answered BEFORE the zip is built, deliberately: the caller already
		// holds this content, so nothing is archived and no signed URL exists
		// to leak or to pay for.
		if (delta.unchanged) {
			const unchangedHeader = await instructionSnapshotSummary(
				resolved.snapshot,
			);
			return jsonResult({
				snapshot: unchangedHeader.summary,
				repository: unchangedHeader.repository,
				...delta,
			});
		}
	}
	const { listInstructionFiles } = await import("@repo/database");
	const { buildInstructionSnapshotZip } = await import(
		"@repo/api/modules/projects/procedures/instructions/build-zip"
	);
	const files = await listInstructionFiles(
		resolved.snapshot.id,
		resolved.snapshot.organizationId,
	);
	const { url } = await buildInstructionSnapshotZip({
		projectId: resolved.projectId,
		organizationId: resolved.snapshot.organizationId,
		snapshot: resolved.snapshot,
		files,
	});
	const header = await instructionSnapshotSummary(resolved.snapshot);
	return jsonResult({
		snapshot: header.summary,
		repository: header.repository,
		manifest: files.map((f) => ({
			path: f.path,
			sha256: f.sha256,
			size: f.size,
			mode: f.mode,
			kind: f.kind,
		})),
		url,
		expiresInSeconds: 600,
		...(delta ?? {}),
	});
}

// ─── Instruction checks (`fabric_instruction_checks`) ───────────────────────

/** Bounds on instruction check arguments. */
const INSTRUCTION_CHECKS_PROJECT_ID_MAX_LENGTH = 128;
const INSTRUCTION_CHECKS_MAX_PRESENT_VARIABLES = 500;
/** Snapshot digests are lowercase SHA-256 hex (`computeSnapshotDigest`); case is folded on compare. */
const INSTRUCTION_LOCK_DIGEST = /^[A-Fa-f0-9]{1,128}$/;
/** At most this many names are spelled out in one fix description. */
const INSTRUCTION_CHECKS_MAX_NAMED_IN_FIX = 20;

type InstructionChecksInput = {
	projectId: string;
	lockDigest?: string;
	presentVariables?: string[];
	checkout?: CheckoutFacts;
};

/**
 * Reads and validates the tool's arguments, or reports why they are unusable.
 *
 * Every message is content-free: it names the argument and the position,
 * never the value. `presentVariables` exists to carry NAMES; a caller that
 * sends `NAME=value` by mistake must not get its value echoed back into a
 * transcript by the refusal.
 */
function readInstructionChecksArgs(
	args: Record<string, unknown>,
): InstructionChecksInput | { error: ToolCallResult } {
	const projectId = args.projectId;
	if (
		typeof projectId !== "string" ||
		projectId.length === 0 ||
		projectId.length > INSTRUCTION_CHECKS_PROJECT_ID_MAX_LENGTH
	) {
		return {
			error: errorResult(
				`projectId is required: a string of 1 to ${INSTRUCTION_CHECKS_PROJECT_ID_MAX_LENGTH} characters.`,
			),
		};
	}

	const input: InstructionChecksInput = { projectId };

	const lockDigest = args.lockDigest;
	if (lockDigest !== undefined) {
		if (
			typeof lockDigest !== "string" ||
			!INSTRUCTION_LOCK_DIGEST.test(lockDigest)
		) {
			return {
				error: errorResult(
					"lockDigest must be the hexadecimal `digest` from .fabric/instructions.lock (1 to 128 characters).",
				),
			};
		}
		input.lockDigest = lockDigest;
	}

	const presentVariables = args.presentVariables;
	if (presentVariables !== undefined) {
		if (!Array.isArray(presentVariables)) {
			return {
				error: errorResult(
					"presentVariables must be an array of environment variable names.",
				),
			};
		}
		if (
			presentVariables.length > INSTRUCTION_CHECKS_MAX_PRESENT_VARIABLES
		) {
			return {
				error: errorResult(
					`presentVariables has more than ${INSTRUCTION_CHECKS_MAX_PRESENT_VARIABLES} entries; send only the declared names that are set.`,
				),
			};
		}
		for (const [index, name] of presentVariables.entries()) {
			if (
				typeof name !== "string" ||
				!ENVIRONMENT_VARIABLE_NAME.test(name)
			) {
				return {
					error: errorResult(
						`presentVariables[${index}] is not a variable name. Send only the NAMES of variables that are set, never their values.`,
					),
				};
			}
		}
		input.presentVariables = presentVariables as string[];
	}

	if (args.checkout !== undefined) {
		const checkout = readCheckoutFacts(args.checkout);
		if ("error" in checkout) {
			return { error: errorResult(checkout.error) };
		}
		input.checkout = checkout.facts;
	}

	return input;
}

/** One check, with its title taken from the shared vocabulary. */
function instructionCheck(
	id: CheckId,
	status: CheckStatus,
	evidence: CheckEvidence,
	detail: string,
	extra: Pick<
		InstructionCheck,
		"items" | "fix" | "source" | "repository"
	> = {},
): InstructionCheck {
	return { id, title: CHECK_TITLES[id], status, evidence, detail, ...extra };
}

/** The fix for a check that could not run: nothing about the failure but its class. */
const INSTRUCTION_CHECK_RERUN_FIX = {
	description:
		"rerun the check; if it keeps failing, report the failure class shown",
} as const;

/**
 * A failed check for one whose own work threw. The detail carries the class
 * name only — an exception message can quote a storage key, a query, or
 * input — and the fix is equally content-free.
 */
function instructionCheckCouldNotRun(
	id: CheckId,
	error: unknown,
): InstructionCheck {
	const name =
		error instanceof Error && /^[A-Za-z_$][\w$]{0,63}$/.test(error.name)
			? error.name
			: "Error";
	return instructionCheck(
		id,
		"fail",
		"server",
		`check could not run (${name})`,
		{ fix: { ...INSTRUCTION_CHECK_RERUN_FIX } },
	);
}

/**
 * A CLI argument safe to paste into a POSIX shell: bare when it is plainly
 * an identifier, single-quoted otherwise.
 */
function shellQuoteInstructionArg(value: string): string {
	return /^[A-Za-z0-9_.:-]+$/.test(value)
		? value
		: `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Names spelled out in a fix description, bounded. */
function listNamesForFix(names: readonly string[]): string {
	const shown = names
		.slice(0, INSTRUCTION_CHECKS_MAX_NAMED_IN_FIX)
		.map((name) => sanitizeDisplayText(name, 128));
	const rest = names.length - shown.length;
	return rest > 0 ? `${shown.join(", ")} and ${rest} more` : shown.join(", ");
}

/**
 * The `auth` check. It only ever runs after the pre-dispatch scope gate has
 * passed, so it reports which granted scope satisfied that gate — narrowest
 * first — and what kind of credential opened the session.
 */
function instructionAuthCheck(session: GatewaySession): InstructionCheck {
	const credential =
		session.credential === "organization-key"
			? "organization API key"
			: session.credential === "personal-key"
				? "personal API key"
				: session.credential === "oauth"
					? "signed-in agent"
					: session.credential === "session"
						? "browser session"
						: session.credential === "service"
							? "agent runtime"
							: "credential";
	const granted = session.scopes;
	const satisfying = ["instructions:read", "mcp:read", "mcp:write", "*"].find(
		(scope) => granted.includes(scope),
	);
	return instructionCheck(
		"auth",
		"pass",
		"server",
		satisfying
			? `${credential} holding ${satisfying}`
			: `${credential} passed the instructions:read gate`,
	);
}

/** Every check after `access`, all skipped for one reason. */
function skipInstructionChecksAfterAccess(detail: string): InstructionCheck[] {
	return (
		[
			"published",
			"lock",
			"checkout",
			"drift",
			"hook",
			"environment",
			"tools",
			"mcp-servers",
		] as const
	).map((id) => instructionCheck(id, "skip", "server", detail));
}

/** `environment` and `tools`, when the published declaration could not be used. */
type DeclarationLoad =
	| { state: "absent" }
	| { state: "unusable"; environment: InstructionCheck }
	| { state: "loaded"; declaration: InstructionEnvironment };

/**
 * Reads `fabric.environment.json` from the published snapshot — metadata
 * first, so an oversized row is refused before a byte is downloaded, then the
 * body from storage the way `handleGetProjectInstruction` reads one.
 */
async function loadPublishedEnvironmentDeclaration(
	projectId: string,
	snapshot: PublishedInstructionSnapshot,
): Promise<DeclarationLoad> {
	const fail = (detail: string, fix?: InstructionCheck["fix"]) => ({
		state: "unusable" as const,
		environment: instructionCheck(
			"environment",
			"fail",
			"server",
			detail,
			fix ? { fix } : {},
		),
	});
	const republish = {
		description: `correct ${INSTRUCTION_ENVIRONMENT_FILE} in the project's coding instructions and publish a new version`,
	};
	const integrityFix = {
		description:
			"rerun the check; if it keeps failing, publish a new version of the project's coding instructions",
	};
	try {
		const { getInstructionFileByPath } = await import("@repo/database");
		const file = await getInstructionFileByPath(
			snapshot.id,
			snapshot.organizationId,
			INSTRUCTION_ENVIRONMENT_FILE,
		);
		if (!file || file.projectId !== projectId) {
			return { state: "absent" };
		}
		if (file.size > INSTRUCTION_ENVIRONMENT_MAX_BYTES) {
			return fail(
				`the published declaration is larger than ${INSTRUCTION_ENVIRONMENT_MAX_BYTES} bytes`,
				republish,
			);
		}
		const { getStorageProvider } = await import("@repo/storage");
		const { config } = await import("@repo/config");
		const { data } = await getStorageProvider().downloadFile(
			file.storageKey,
			{ bucket: config.storage.bucketNames.skills },
		);
		// The row is the immutable record of what was published; the bytes are
		// what is parsed. They must be the same bytes — size and digest — or
		// the report would describe content nobody published. Matching the
		// row's size also bounds the bytes, since the row was checked above.
		if (
			data.length !== file.size ||
			createHash("sha256").update(data).digest("hex") !==
				file.sha256.toLowerCase()
		) {
			return fail(
				"published declaration failed integrity check",
				integrityFix,
			);
		}
		// Decoded the way the CLI decodes its copy: strictly, so a byte
		// sequence that is not UTF-8 fails rather than parsing as U+FFFD.
		let text: string;
		try {
			text = new TextDecoder("utf-8", { fatal: true }).decode(data);
		} catch {
			return fail(
				"the published declaration is unreadable: file is not valid UTF-8",
				republish,
			);
		}
		const parsed = parseInstructionEnvironment(text);
		if (!parsed.ok) {
			// The parser's reasons name positions, never values.
			return fail(
				`the published declaration is unreadable: ${parsed.reason}`,
				republish,
			);
		}
		return { state: "loaded", declaration: parsed.declaration };
	} catch (error) {
		console.error(
			"[MCP Gateway] fabric_instruction_checks: environment declaration read failed",
			{
				error: error instanceof Error ? error.message : error,
				stack: error instanceof Error ? error.stack : undefined,
			},
		);
		return {
			state: "unusable",
			environment: instructionCheckCouldNotRun("environment", error),
		};
	}
}

/** The `environment` check for a declaration that parsed. */
function environmentCheckFor(
	declaration: InstructionEnvironment,
	presentVariables: readonly string[] | undefined,
): InstructionCheck {
	const declared = declaration.variables.length;
	if (declared === 0) {
		return instructionCheck(
			"environment",
			"skip",
			"server",
			"the published declaration names no variables",
		);
	}
	if (presentVariables === undefined) {
		return instructionCheck(
			"environment",
			"skip",
			"server",
			`the published declaration names ${declared} variable(s); pass presentVariables with the ones that are set to evaluate`,
			{
				items: declaration.variables.map(
					(variable): CheckItem => ({
						name: variable.name,
						status: "skip",
						detail: `${variable.required ? "required" : "optional"}; pass presentVariables to evaluate`,
					}),
				),
			},
		);
	}
	// Exact case: the caller normalises for its own platform.
	const evaluation = evaluateDeclaredVariables(declaration, presentVariables);
	const setThem = (names: readonly string[]) => ({
		description: `set ${listNamesForFix(names)} in the environment the coding agent runs in. Only names are compared; no value is read or sent.`,
	});
	if (evaluation.status === "fail") {
		return instructionCheck(
			"environment",
			"fail",
			"caller-reported",
			`${evaluation.missingRequired.length} required variable(s) not reported as set by the caller`,
			{
				items: evaluation.items,
				fix: setThem([
					...evaluation.missingRequired,
					...evaluation.missingOptional,
				]),
			},
		);
	}
	if (evaluation.status === "warn") {
		return instructionCheck(
			"environment",
			"warn",
			"caller-reported",
			`${evaluation.missingOptional.length} optional variable(s) not reported as set by the caller`,
			{
				items: evaluation.items,
				fix: setThem(evaluation.missingOptional),
			},
		);
	}
	return instructionCheck(
		"environment",
		evaluation.status,
		"caller-reported",
		`the caller reports all ${declared} declared variable(s) as set`,
		{ items: evaluation.items },
	);
}

/**
 * `fabric_instruction_checks`: the server-side half of `fabric instructions
 * doctor`, in the same report shape.
 *
 * Access is `resolvePublishedInstructionSnapshot`, the gate the other three
 * instruction reads use. What the server can establish (credential, access,
 * publication, the published declaration) is reported with `server`
 * evidence; what depends on the caller's word (its lock digest, the variable
 * names it says are set) is `caller-reported`, and compared, never verified.
 * Everything on the developer's machine is a `skip` naming the CLI command
 * that can see it.
 *
 * A failure inside one check fails that check and the report continues; an
 * exception never escapes with its message.
 */
async function handleGetInstructionChecks(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const input = readInstructionChecksArgs(args);
	if ("error" in input) {
		return input.error;
	}
	const { projectId, lockDigest, presentVariables, checkout } = input;
	const report = (checks: InstructionCheck[]) =>
		jsonResult(buildChecksReport(projectId, "mcp", checks));
	const authCheck = instructionAuthCheck(session);
	const checks: InstructionCheck[] = [authCheck];

	let resolved: ResolvedInstructionSnapshot;
	try {
		const direct = await handleDirectInstructionChecks({
			projectId,
			session,
			authCheck,
			checkout,
			access: {
				ensureInstructionRead: () =>
					callerCanReadInstructions(projectId, session),
				jsonResult,
				errorResult,
			},
		});
		if (direct !== null) {
			return direct;
		}
		resolved = await resolvePublishedInstructionSnapshot(
			{ projectId },
			session,
			{ requireRead: true },
		);
	} catch (error) {
		console.error(
			"[MCP Gateway] fabric_instruction_checks: access check failed",
			{
				error: error instanceof Error ? error.message : error,
				stack: error instanceof Error ? error.stack : undefined,
			},
		);
		return report([
			...checks,
			instructionCheckCouldNotRun("access", error),
			...skipInstructionChecksAfterAccess(
				"project access could not be checked",
			),
		]);
	}
	if ("error" in resolved) {
		// The same generic refusal every instruction tool gives: nothing here
		// says whether the project exists in someone else's tenant.
		return report([
			...checks,
			instructionCheck(
				"access",
				"fail",
				"server",
				INSTRUCTION_PROJECT_DENIED,
				{
					fix: {
						description:
							"check the project id and that this credential's organization hosts the project or that you were invited to it; otherwise ask a project maintainer for access",
					},
				},
			),
			...skipInstructionChecksAfterAccess(
				"the project is not reachable with this credential",
			),
		]);
	}
	checks.push(
		instructionCheck(
			"access",
			"pass",
			"server",
			"this credential can read the project",
		),
	);

	const localOnly = `local-only; run \`fabric instructions doctor --project ${shellQuoteInstructionArg(projectId)}\` on the machine`;
	checks.push(
		instructionCheck("drift", "skip", "server", localOnly),
		instructionCheck("hook", "skip", "server", localOnly),
		instructionCheck("mcp-servers", "skip", "server", localOnly),
	);

	const snapshot = resolved.snapshot;
	if (!snapshot) {
		const rawNullRepo = await nullSnapshotRepository(resolved);
		const nullRepo =
			rawNullRepo && rawNullRepo.provider !== "BITBUCKET"
				? { ...rawNullRepo, provider: rawNullRepo.provider }
				: null;
		checks.push(
			instructionCheck(
				"published",
				"warn",
				"server",
				"nothing is published for this project yet",
				{
					fix: {
						description:
							"publish a version from the project's Coding Instructions tab",
					},
					repository: nullRepo,
				},
			),
			instructionCheck(
				"lock",
				"skip",
				"server",
				"nothing published to compare against",
			),
			instructionCheck(
				"checkout",
				"skip",
				"server",
				"nothing published to compare against",
			),
			instructionCheck(
				"environment",
				"skip",
				"server",
				"nothing published",
			),
			instructionCheck("tools", "skip", "server", "nothing published"),
		);
		return report(checks);
	}

	const { resolveInstructionSnapshotSource } = await import("@repo/database");
	const {
		sourceOfTruth,
		source: publishedSource,
		repository,
	} = await resolveInstructionSnapshotSource(
		projectId,
		snapshot.organizationId,
		snapshot,
	);
	const checkRepository =
		repository && repository.provider !== "BITBUCKET"
			? { ...repository, provider: repository.provider }
			: null;
	const publishedSourceDetail =
		publishedSource.kind === "REPOSITORY"
			? `, from ${sanitizeDisplayText(publishedSource.commitSha.slice(0, 12), 12)}… on ${sanitizeDisplayText(publishedSource.ref, 200)}`
			: "";
	checks.push(
		instructionCheck(
			"published",
			"pass",
			"server",
			`version ${snapshot.version} (digest ${(snapshot.digest ?? "").slice(0, 12)}…, ${snapshot.fileCount} file(s))${publishedSourceDetail}`,
			{ source: publishedSource, repository: checkRepository },
		),
	);

	checks.push(
		instructionLockCheck(projectId, snapshot, lockDigest, sourceOfTruth),
		instructionCheckoutCheck({
			facts: checkout,
			sourceOfTruth,
			repository: checkRepository,
			source: publishedSource,
		}),
	);

	const load = await loadPublishedEnvironmentDeclaration(projectId, snapshot);
	if (load.state === "absent") {
		checks.push(
			instructionCheck(
				"environment",
				"skip",
				"server",
				`no environment declaration (add ${INSTRUCTION_ENVIRONMENT_FILE} to the instruction set)`,
			),
			instructionCheck(
				"tools",
				"skip",
				"server",
				"no environment declaration",
			),
		);
		return report(checks);
	}
	if (load.state === "unusable") {
		checks.push(
			load.environment,
			instructionCheck(
				"tools",
				"skip",
				"server",
				"declaration unreadable",
			),
		);
		return report(checks);
	}

	checks.push(environmentCheckFor(load.declaration, presentVariables));
	const tools = load.declaration.tools;
	checks.push(
		tools.length === 0
			? instructionCheck(
					"tools",
					"skip",
					"server",
					"the published declaration names no tools",
				)
			: instructionCheck("tools", "skip", "server", localOnly, {
					items: tools.map(
						(tool): CheckItem => ({
							name: sanitizeDisplayText(tool.name, 64),
							status: "skip",
							detail:
								tool.version === undefined
									? "declared; presence not checked from the server"
									: `declared ${sanitizeDisplayText(tool.version, 64)} (not verified)`,
						}),
					),
				}),
	);
	return report(checks);
}

/**
 * The `lock` check: the caller's lock digest against the published one.
 *
 * `sourceOfTruth` is the value `resolveInstructionSnapshotSource` read in the
 * SAME settings read that produced the `published` check's `repository`
 * (Fizzy #2708 review), so the two checks in one report can never disagree
 * about whether the project is repository-sourced. In a checkout of that
 * repository the files arrive with git and the CLI writes no lock, so there
 * is no synced lock to compare. The server cannot see which kind of
 * directory the caller is in, so it does not guess.
 */
function instructionLockCheck(
	projectId: string,
	snapshot: PublishedInstructionSnapshot,
	lockDigest: string | undefined,
	sourceOfTruth: "UPLOAD" | "REPOSITORY",
): InstructionCheck {
	if (sourceOfTruth === "REPOSITORY") {
		return instructionCheck(
			"lock",
			"skip",
			"server",
			"repository-sourced project: the lock is not used in a checkout of the repository",
		);
	}
	if (lockDigest === undefined) {
		return instructionCheck(
			"lock",
			"skip",
			"server",
			"pass lockDigest from .fabric/instructions.lock to compare",
		);
	}
	const published = snapshot.digest ?? "";
	if (lockDigest.toLowerCase() === published.toLowerCase()) {
		return instructionCheck(
			"lock",
			"pass",
			"caller-reported",
			`the caller's lock digest matches published version ${snapshot.version}`,
		);
	}
	return instructionCheck(
		"lock",
		"fail",
		"caller-reported",
		`the caller's lock digest does not match published version ${snapshot.version}`,
		{
			fix: {
				command: `fabric instructions sync --project ${shellQuoteInstructionArg(projectId)}`,
				description:
					"sync the published version on the machine; this replaces the synced instruction files there, so the developer decides whether to run it",
			},
		},
	);
}

/**
 * One change as the tool's caller states it, after the shape check below and
 * before the server's own path/size rules.
 */
type ProposedInstructionChange =
	| {
			op: "put";
			path: string;
			content: string;
			encoding?: "utf8" | "base64";
	  }
	| { op: "delete"; path: string };

/** The server's cap on one change set, mirrored so the refusal is a tool message. */
const MAX_PROPOSED_INSTRUCTION_CHANGES = 50;

/**
 * Read the `changes` argument, or say why it is not one.
 */
function readProposedChanges(
	args: Record<string, unknown>,
): { changes: ProposedInstructionChange[] } | { error: ToolCallResult } {
	const raw = args.changes;
	if (!Array.isArray(raw) || raw.length === 0) {
		return {
			error: errorResult(
				"changes must be a non-empty array of { op, path, content }.",
			),
		};
	}
	if (raw.length > MAX_PROPOSED_INSTRUCTION_CHANGES) {
		return {
			error: errorResult(
				`Too many changes (${raw.length} > ${MAX_PROPOSED_INSTRUCTION_CHANGES}). A change set this large is a replacement rather than an edit; upload the folder from the project's Coding Instructions tab.`,
			),
		};
	}
	const changes: ProposedInstructionChange[] = [];
	for (const entry of raw) {
		if (typeof entry !== "object" || entry === null) {
			return { error: errorResult("Each change must be an object.") };
		}
		const change = entry as Record<string, unknown>;
		if (typeof change.path !== "string" || change.path.length === 0) {
			return {
				error: errorResult("Each change needs a non-empty path."),
			};
		}
		if (change.op === "delete") {
			changes.push({ op: "delete", path: change.path });
			continue;
		}
		if (change.op !== "put") {
			return {
				error: errorResult('Each change needs op "put" or "delete".'),
			};
		}
		if (typeof change.content !== "string") {
			return {
				error: errorResult(
					`A put needs the file's whole new content as a string: ${change.path}`,
				),
			};
		}
		const encoding = change.encoding ?? "utf8";
		if (encoding !== "utf8" && encoding !== "base64") {
			return {
				error: errorResult(
					`encoding must be "utf8" or "base64": ${change.path}`,
				),
			};
		}
		changes.push({
			op: "put",
			path: change.path,
			content: change.content,
			encoding,
		});
	}
	return { changes };
}

/**
 * What the agent is told about the proposal it just submitted.
 *
 * A repeated call is answered with the proposal the first one opened, so this
 * has to read every state that proposal can be in. The rule each branch obeys:
 * NEVER tell the agent to send the change again when the server's content
 * dedup would match the same row — a proposal still PENDING is exactly what
 * the next call would match, so those branches describe the state or name the
 * one thing that clears it. The text goes in front of a person, so a verdict
 * reported as "waiting for their review" sends them looking for something that
 * is not there.
 *
 * The same table as `pushVerdict` in the CLI, written twice because this
 * module and the CLI share no code.
 */
function proposalOutcomeMessage(result: {
	version: number;
	baseVersion: number;
	proposalStatus: string | null;
	status: string;
	pullRequest?: {
		state: string;
		url: string | null;
		// Non-null only for a member proposal branch (Fizzy #2738 spec §10);
		// its own shape does not matter here, only whether there is one.
		branch: unknown;
		failure: { code: string } | null;
	} | null;
}): string {
	// A repository-backed project (Fizzy #2563 spec §12): the proposal is a
	// pull request in the repository, reviewed and merged there, and the
	// agent reports it as awaiting review exactly as it would a proposal.
	// Checked first because a pull request that could not be opened at all
	// (its admission blocked it) must not be announced as awaiting anyone.
	if (result.proposalStatus === "PENDING" && result.pullRequest) {
		if (result.pullRequest.state === "BLOCKED") {
			const code = result.pullRequest.failure?.code ?? "unknown";
			// A member proposal branch's BLOCKED (Fizzy #2738) is THIS
			// change's own append/revert failure — never "no pull request
			// was opened": the branch's one pull request can already be
			// open, carrying other members' changes, while only this one
			// change could not be added or confirmed on it. The legacy
			// #2563 wording below is true only without a branch, where
			// BLOCKED is that proposal's own, one-per-proposal pull request
			// failing to open at all.
			if (result.pullRequest.branch) {
				const prLine = result.pullRequest.url
					? ` Its pull request is ${result.pullRequest.url}.`
					: "";
				return (
					`Proposed version ${result.version}, but Fabric could not add or confirm this change on your branch (${code}).${prLine} ` +
					"Tell the user nothing has changed there yet and that the reason, and what to do about it, is shown in Fabric's Coding Instructions tab."
				);
			}
			return (
				`Proposed version ${result.version}, but Fabric could not open a pull request for it (${code}). ` +
				"Tell the user nothing has changed and that the reason, and what to do about it, is shown in Fabric's Coding Instructions tab."
			);
		}
		if (result.status !== "RECEIVING" && result.status !== "FAILED") {
			return (
				`Proposed version ${result.version} of this project's coding instructions, based on version ${result.baseVersion}. ` +
				"This project's coding instructions come from its repository, so Fabric adds the change to your own branch there once the files pass their checks, opening a pull request for it if you do not already have one open; it is reviewed and merged in the repository. " +
				"It is a pull request awaiting review: nothing has changed for anyone reading the instructions until it is merged and synced. " +
				"Tell the user you suggested the change as a pull request that is awaiting review; its link appears in Fabric's Coding Instructions tab."
			);
		}
	}
	// Still RECEIVING: an earlier attempt at this same change is mid-flight.
	// No call closes it out at any age — the browser tab opens proposals
	// through the same query and keeps its upload capabilities for an hour,
	// so a row that looks stalled from here may be one somebody is still
	// filling. What does move it: its proposer cancelling it in the tab, and
	// the reaper closing an abandoned one after six hours.
	if (result.proposalStatus === "PENDING" && result.status === "RECEIVING") {
		return (
			`An earlier attempt is still sending this change, so version ${result.version} is not finished yet. ` +
			"Tell the user it will appear in Fabric's Coding Instructions tab shortly, and that if it stays unfinished they can cancel it there or leave it to be closed out automatically after six hours."
		);
	}
	// Its checks failed, and it stays PENDING — so the next call dedups
	// straight back onto it. The tab's "Try again" is the only thing that
	// moves it. Both branches require PENDING: a row that vanished after the
	// finalizer reports `proposalStatus: null` beside the finalizer's last
	// status, and that case belongs to the closed-out branch below.
	if (result.proposalStatus === "PENDING" && result.status === "FAILED") {
		return (
			`Version ${result.version} did not pass its checks. ` +
			"Tell the user to retry it from Fabric's Coding Instructions tab."
		);
	}
	if (result.proposalStatus === "PENDING") {
		// Unreachable in practice — the gate closes a rejected proposal's
		// review state in the same transaction — but a PENDING row is one the
		// dedup matches, so the advice has to be the thing that clears it.
		if (result.status === "REJECTED") {
			return (
				`Version ${result.version} was rejected by its checks. ` +
				"Tell the user to cancel it in Fabric's Coding Instructions tab before this change is proposed again."
			);
		}
		return (
			`Proposed version ${result.version} of this project's coding instructions, based on version ${result.baseVersion}. ` +
			"It is PENDING REVIEW: nothing has changed for anyone reading the instructions, and nothing will until somebody who can edit them approves it in Fabric's Coding Instructions tab. " +
			"Tell the user you suggested the change and that it is waiting for their review."
		);
	}
	if (result.proposalStatus === "APPROVED") {
		return (
			`Version ${result.version} has already been approved and published. ` +
			"Tell the user this change is already in the project's coding instructions."
		);
	}
	return (
		`Version ${result.version} of this project's coding instructions is no longer open for review (${result.proposalStatus ?? result.status}): an earlier attempt at this same change was closed out. ` +
		"Tell the user the suggestion did not stick, and send it again."
	);
}

/**
 * Read the optional note. Shared admission checks its length, line and
 * credential rules.
 */
function readProposalNote(
	args: Record<string, unknown>,
): { note?: { title?: string; body?: string } } | { error: ToolCallResult } {
	const raw = args.note;
	if (raw === undefined || raw === null) {
		return {};
	}
	if (typeof raw !== "object" || Array.isArray(raw)) {
		return {
			error: errorResult(
				"note must be an object with an optional string title and body.",
			),
		};
	}
	const { title, body } = raw as { title?: unknown; body?: unknown };
	if (title !== undefined && typeof title !== "string") {
		return { error: errorResult("note.title must be a string.") };
	}
	if (body !== undefined && typeof body !== "string") {
		return { error: errorResult("note.body must be a string.") };
	}
	return {
		note: {
			...(typeof title === "string" ? { title } : {}),
			...(typeof body === "string" ? { body } : {}),
		},
	};
}

/**
 * `fabric_propose_project_instruction_change` — suggest an edit to a project's
 * coding instructions, for a person to approve.
 *
 * The tool always proposes and never publishes. That is not a permission
 * shortcut, it is the product rule: an agent editing the instructions the next
 * agent reads, with nobody in between, is the loop this feature exists to keep
 * a person inside. Nothing the `instructions:write` scope reaches has a
 * publish mode to ask for — which is what lets that scope be offered to
 * read-only roles and described as review-gated without the description
 * depending on who minted the key.
 *
 * Publishing from outside the browser exists, and deliberately not here: it is
 * a REST route behind `instructions:publish`, a scope no tool in `TOOL_SCOPES`
 * names and the Connect dialog never mints, reached by a person running
 * `fabric instructions push --publish`. This handler passes
 * `mode: "proposal"` as a constant for that reason — an agent that invents a
 * mode in its arguments is not consulted.
 *
 * Authorization is the shared function's, unchanged: `INSTRUCTION_READ` on the
 * project, resolved live for this caller, in the project's own hosting
 * organization. {@link resolveInstructionProjectAccess} — the shared read gate,
 * {@link resolveGatewayProjectReadAccess} — runs first only so a caller with no
 * access, or an organization key naming another organization's project, gets
 * this file's usual "not found or access denied" rather than a permission
 * message that confirms the project exists.
 */
async function handleProposeProjectInstructionChange(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}
	// REQUIRED. When it was optional the server fell back to whatever is
	// published NOW, which meant an agent that read v7, thought for a minute
	// and sent its edit while a teammate published v8 had that edit rebased
	// onto v8 in silence — reverting v8's changes to the files it touched. An
	// agent cannot notice that; the only defence is making it say which
	// version it read.
	const base = instructionChangeBaseSchema.safeParse(args);
	if (!base.success) {
		return errorResult(
			"Pass nativeBase for repository instructions, or baseSnapshotId for uploaded instructions, from the read tools. Both cannot be supplied together.",
		);
	}
	const parsed = readProposedChanges(args);
	if ("error" in parsed) {
		return parsed.error;
	}
	const noted = readProposalNote(args);
	if ("error" in noted) {
		return noted.error;
	}

	// Live access check first, unconditional (wildcard keys included), and the
	// organization-key binding with it — the same shared gate the read tools
	// run. An `org_` key must not WRITE into another organization's project
	// because its creator happens to be a guest there.
	const access = await resolveInstructionProjectAccess(projectId, session);
	if ("error" in access) {
		return access.error;
	}

	const { submitInstructionChange } = await import(
		"@repo/api/modules/projects/procedures/instructions/submit-change"
	);
	try {
		if (base.data.nativeBase !== undefined) {
			return jsonResult(
				await proposeNativeInstructionChange({
					projectId,
					session,
					nativeBase: base.data.nativeBase,
					changes: parsed.changes,
					note: noted.note ?? undefined,
					ensureInstructionRead: async () =>
						!(
							"error" in
							(await resolveInstructionProjectAccess(
								projectId,
								session,
							))
						),
				}),
			);
		}
		const result = await submitInstructionChange({
			userId: session.userId,
			projectId,
			baseSnapshotId: base.data.baseSnapshotId,
			changes: parsed.changes,
			...(noted.note ? { note: noted.note } : {}),
			// A CONSTANT, never `args.mode`. This tool sits behind
			// `instructions:write`, the review-gated scope, and publishing has
			// a scope of its own that no MCP tool asks for: an agent must not
			// be able to reach it by naming a mode in its arguments.
			mode: "proposal",
			audit: gatewayAuditRequest(session),
			via: "mcp-gateway",
		});
		return jsonResult({
			proposal: {
				snapshotId: result.snapshotId,
				version: result.version,
				baseVersion: result.baseVersion,
				status: result.proposalStatus,
				snapshotStatus: result.status,
				changedFiles: result.putCount,
				deletedFiles: result.deleteCount,
				fileCount: result.fileCount,
			},
			// A repository-backed project's pull request; null otherwise.
			pullRequest: result.pullRequest ?? null,
			message: proposalOutcomeMessage(result),
		});
	} catch (error) {
		// Only the shared function's OWN refusals are quoted back. Those are
		// `ORPCError`s with a known code and a message written for a person —
		// "this project's instructions come from its repository", "you already
		// have five active proposals", and so on — and an agent can act on
		// them.
		//
		// Everything else is repeated verbatim at its peril: a Prisma error
		// names columns and constraints, an S3 error names the bucket and the
		// object key, a Temporal error names the task queue and the cluster.
		// None of that is the caller's to see, and this handler hands its
		// string straight to a model that will put it in a transcript. So an
		// unrecognised failure gets one generic sentence and the detail goes
		// to the server log, the way the neighbouring handlers log theirs.
		const refusal = instructionRefusalMessage(error);
		if (refusal !== null) {
			return errorResult(refusal);
		}
		console.error(
			"[MCP Gateway] fabric_propose_project_instruction_change failed:",
			{
				error: error instanceof Error ? error.message : error,
				stack: error instanceof Error ? error.stack : undefined,
			},
		);
		return errorResult(
			"The proposal could not be created because of an internal error. Nothing was changed. Try again, or use the project's Coding Instructions tab.",
		);
	}
}

/**
 * `fabric_change_instructions` — the plugin's "change a rule" flow
 * (specs/2026-10-21-ai-artifacts-hub §5.3). Under `instructions:write` it
 * proposes, like `fabric_propose_project_instruction_change`: that scope
 * never publishes (see that tool's handler). Only a sign-in that also carries
 * `instructions:publish`, the scope of the REST publish route, whose owner
 * LIVE holds INSTRUCTION_CREATE, commits to a repository-backed project's
 * branch through the same `submitInstructionChange` "commit" path as the
 * tab's "Commit to <branch>" (scan first, protected or busy branch: pull
 * request). Everyone else, an uploaded project, or intent "propose" goes
 * through the proposal tool unchanged.
 */
/**
 * Whether a sign-in may commit instructions rather than propose them: it
 * names `instructions:publish`, the REST publish route's scope. Neither
 * `mcp:write` nor `*` stands in for it: a browser session carries `*`, and
 * an agent publishing with nobody in between needs a key a person minted
 * for exactly that.
 */
export function mayPublishInstructions(scopes: readonly string[]): boolean {
	return scopes.includes("instructions:publish");
}

async function handleChangeInstructions(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const summary = typeof args.summary === "string" ? args.summary.trim() : "";
	if (!summary || summary.length > 300 || /[\r\n]/.test(summary)) {
		return errorResult(
			"summary is required: one line of at most 300 characters saying what changes and why",
		);
	}
	const proposeInstead = async (reason: string | null) => {
		const result = await handleProposeProjectInstructionChange(
			{ ...args, note: { title: summary.slice(0, 120), body: summary } },
			session,
		);
		if (reason === null || result.isError) {
			return result;
		}
		const first = result.content[0] as { type: string; text?: string };
		return jsonResult({
			...(first.text ? JSON.parse(first.text) : {}),
			committed: false,
			why: reason,
		});
	};
	if (args.intent === "propose") {
		return proposeInstead(null);
	}
	if (!mayPublishInstructions(session.scopes)) {
		return proposeInstead(
			"This sign-in may propose changes to these instructions but not commit them, so this opened a pull request for review.",
		);
	}

	const base = instructionChangeBaseSchema.safeParse(args);
	if (!base.success) {
		return errorResult(
			"Pass nativeBase for repository instructions, or baseSnapshotId for uploaded instructions, from the read tools. Both cannot be supplied together.",
		);
	}
	if (base.data.nativeBase === undefined) {
		return proposeInstead(
			"This project's instructions are uploaded, not read from a repository, so a change is a proposal a person approves in the Coding Instructions tab.",
		);
	}
	const parsed = readProposedChanges(args);
	if ("error" in parsed) {
		return parsed.error;
	}
	const access = await resolveGatewayProjectWriteAccessWithHost(
		projectId,
		session,
		"INSTRUCTION_CREATE",
	);
	if (access.status === "not-found") {
		return errorResult(INSTRUCTION_PROJECT_DENIED);
	}
	if (access.status === "forbidden") {
		return proposeInstead(
			"You may propose changes to these instructions but not commit them, so this opened a pull request for review.",
		);
	}

	const [{ submitInstructionChange }, { assertRepositoryWritable }] =
		await Promise.all([
			import(
				"@repo/api/modules/projects/procedures/instructions/submit-change"
			),
			import(
				"@repo/api/modules/projects/procedures/instructions/read-only-guard"
			),
		]);
	try {
		await assertRepositoryWritable(projectId);
		const result = await submitInstructionChange({
			userId: session.userId,
			projectId,
			nativeBase: base.data.nativeBase,
			changes: parsed.changes,
			mode: "commit",
			message: summary,
			audit: gatewayAuditRequest(session),
			via: "mcp-gateway",
		});
		return jsonResult({
			committed: true,
			operationId: result.snapshotId,
			status: result.status,
			changedFiles: result.putCount,
			deletedFiles: result.deleteCount,
			message:
				"Sent to the instructions repository: it is scanned, then committed to the branch (a protected or busy branch gets a pull request instead). Teammates receive it as a plugin update at their next session; restart yours to load it.",
		});
	} catch (error) {
		const refusal = instructionRefusalMessage(error);
		if (refusal !== null) {
			return errorResult(refusal);
		}
		console.error("[MCP Gateway] fabric_change_instructions failed:", {
			error: error instanceof Error ? error.message : error,
		});
		return errorResult(
			"The change could not be sent because of an internal error. Nothing was changed. Try again.",
		);
	}
}

const MAX_LESSON_TITLE_LENGTH = 120;
const MAX_LESSON_BODY_LENGTH = 20000;
const MAX_LESSON_RELATED_PATHS = 20;
const MAX_LESSON_RELATED_PATH_LENGTH = 512;
/**
 * What a single-line lesson title may not hold: any control character (C0
 * with its newlines, DEL, and C1 with NEL) and the Unicode line and paragraph
 * separators U+2028 and U+2029. The title is logged inside the error
 * `lessonPath` throws and written into the lesson's front matter and heading,
 * so it must hold nothing a log viewer or YAML reader can take as a line
 * break.
 */
const LESSON_TITLE_CONTROL_CHAR = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/**
 * Check the lesson content before recording it.
 */
function readAddInstructionLessonArgs(
	args: Record<string, unknown>,
):
	| { title: string; body: string; relatedPaths: string[] }
	| { error: ToolCallResult } {
	const rawTitle = args.title;
	if (typeof rawTitle !== "string" || rawTitle.trim().length === 0) {
		return { error: errorResult("title is required") };
	}
	const title = rawTitle.trim();
	if (title.length > MAX_LESSON_TITLE_LENGTH) {
		return {
			error: errorResult(
				`title must be ${MAX_LESSON_TITLE_LENGTH} characters or fewer after trimming (got ${title.length}).`,
			),
		};
	}
	// Also catches an embedded newline or carriage return, which is what
	// keeps a multi-line "title" from silently becoming one.
	if (LESSON_TITLE_CONTROL_CHAR.test(title)) {
		return {
			error: errorResult(
				"title must be a single line with no control characters.",
			),
		};
	}

	const rawBody = args.body;
	if (typeof rawBody !== "string" || rawBody.trim().length === 0) {
		return { error: errorResult("body is required") };
	}
	const body = rawBody.trim();
	if (body.length > MAX_LESSON_BODY_LENGTH) {
		return {
			error: errorResult(
				`body must be ${MAX_LESSON_BODY_LENGTH} characters or fewer after trimming (got ${body.length}).`,
			),
		};
	}

	const relatedPaths: string[] = [];
	const rawRelated = args.relatedPaths;
	if (rawRelated !== undefined) {
		if (!Array.isArray(rawRelated)) {
			return {
				error: errorResult("relatedPaths must be an array of strings."),
			};
		}
		if (rawRelated.length > MAX_LESSON_RELATED_PATHS) {
			return {
				error: errorResult(
					`relatedPaths accepts at most ${MAX_LESSON_RELATED_PATHS} paths (got ${rawRelated.length}).`,
				),
			};
		}
		for (const entry of rawRelated) {
			if (
				typeof entry !== "string" ||
				entry.length === 0 ||
				entry.length > MAX_LESSON_RELATED_PATH_LENGTH
			) {
				return {
					error: errorResult(
						`Each relatedPaths entry must be a string of 1-${MAX_LESSON_RELATED_PATH_LENGTH} characters.`,
					),
				};
			}
			// The same leaf validator the instruction tree's own path rules
			// come from — no absolute path, no ".." segment, no control
			// character — rather than a second hand-written copy of it here.
			const validated = validateRelativePath(entry);
			if (!validated.ok) {
				return {
					error: errorResult(
						`relatedPaths entry is not a valid instruction-tree path (${validated.reason}): ${entry}`,
					),
				};
			}
			relatedPaths.push(validated.path);
		}
	}

	return { title, body, relatedPaths };
}

/**
 * `fabric_add_instruction_lesson` — record a lesson (a mistake the team
 * should not repeat) as a new `Lessons/<date>-<slug>.md` file, submitted
 * through the same `submitInstructionChange` proposal path as
 * {@link handleProposeProjectInstructionChange}, whose structure this
 * mirrors: the same live access gate, the same synthetic audit context, the
 * same `mode: "proposal"` constant, and the same refusal handling.
 *
 * The one thing the sibling leaves to its caller that this handler does not:
 * `baseSnapshotId`. The proposal tool requires it because the caller might
 * be proposing a change against a version it read minutes ago, and the
 * published version silently moving under it would rebase the edit onto
 * content the caller never saw. A lesson carries no such risk — it always
 * adds one new file under `Lessons/` and touches nothing an agent has read —
 * so this handler resolves the current published snapshot itself, the
 * instant before the write, through {@link resolvePublishedInstructionSnapshot}
 * — the SAME scoped resolver the read tools use (see
 * {@link handleListProjectInstructions}) — rather than calling
 * `getPublishedInstructionSnapshot` directly. That pointer read is UNSCOPED (a
 * project-level pointer, not a tenant-filtered query): calling it directly
 * here, as this handler once did, skipped the resolver's own
 * `snapshot.organizationId !== access.organizationId` check, so a project
 * whose published snapshot happens to belong to a different organization than
 * the one this caller was granted access against would still resolve to that
 * snapshot instead of `null`. Going through the shared resolver keeps this
 * write path and the three read tools answering the identical question the
 * identical way.
 * `submitInstructionChange` still re-resolves and re-checks everything
 * server-side; nothing here is trusted past that point.
 *
 * A project with no published snapshot yet gets a clear refusal here rather
 * than reaching `submitInstructionChange`, which needs a snapshot id to
 * accept: there is nothing to resolve, and the resolver's `snapshot: null`
 * answer is the cheapest way to know that before doing any of the path or
 * file-listing work below. Both that resolution and the file listing run
 * inside this handler's try/catch alongside the submission itself, so a
 * Prisma or storage failure in either read is reported through the same
 * `instructionRefusalMessage` → generic-message path as a submission failure,
 * rather than surfacing a raw driver error to the caller.
 */
async function handleAddInstructionLesson(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const projectId = args.projectId as string;
	if (!projectId) {
		return errorResult("projectId is required");
	}
	const parsed = readAddInstructionLessonArgs(args);
	if ("error" in parsed) {
		return parsed.error;
	}
	const noted = readProposalNote(args);
	if ("error" in noted) {
		return noted.error;
	}

	try {
		// Live access check plus the org-scoped snapshot match, unconditional
		// (wildcard keys included) — the same shared, scoped resolver the read
		// tools use, rather than the unscoped pointer read directly.
		const native = await proposeNativeInstructionLesson({
			projectId,
			session,
			...parsed,
			note: noted.note ?? undefined,
			ensureInstructionRead: async () =>
				!(
					"error" in
					(await resolveInstructionProjectAccess(projectId, session))
				),
		});
		if (native !== null) {
			return jsonResult(native);
		}
		const resolved = await resolvePublishedInstructionSnapshot(
			args,
			session,
		);
		if ("error" in resolved) {
			return resolved.error;
		}
		if (!resolved.snapshot) {
			return errorResult(
				"This project has no published coding instructions yet; publish a set before adding a lesson.",
			);
		}
		const base = resolved.snapshot;

		const { listInstructionFiles } = await import("@repo/database");
		const files = await listInstructionFiles(base.id, base.organizationId);
		const taken = new Set(files.map((f) => f.path));
		const date = new Date();
		let path: string;
		try {
			path = lessonPath(parsed.title, date, taken);
		} catch (error) {
			console.error(
				"[MCP Gateway] fabric_add_instruction_lesson could not place the file:",
				{
					error: error instanceof Error ? error.message : error,
					stack: error instanceof Error ? error.stack : undefined,
				},
			);
			return errorResult(
				"Could not find an unused file name for this lesson today. Try a more specific title.",
			);
		}
		const content = renderLesson({
			title: parsed.title,
			body: parsed.body,
			date,
			relatedPaths: parsed.relatedPaths,
		});

		const { submitInstructionChange } = await import(
			"@repo/api/modules/projects/procedures/instructions/submit-change"
		);
		const result = await submitInstructionChange({
			userId: session.userId,
			projectId,
			baseSnapshotId: base.id,
			changes: [{ op: "put", path, content, encoding: "utf8" }],
			...(noted.note ? { note: noted.note } : {}),
			// A CONSTANT, never `args.mode` — there is no `mode` argument on
			// this tool at all, the same as the proposal tool: this surface
			// proposes, full stop.
			mode: "proposal",
			audit: gatewayAuditRequest(session),
			via: "mcp-gateway",
		});
		return jsonResult({
			lesson: { path },
			proposal: {
				snapshotId: result.snapshotId,
				version: result.version,
				baseVersion: result.baseVersion,
				status: result.proposalStatus,
				snapshotStatus: result.status,
				changedFiles: result.putCount,
				deletedFiles: result.deleteCount,
				fileCount: result.fileCount,
			},
			pullRequest: result.pullRequest ?? null,
			message: `Lesson drafted as ${path}. ${proposalOutcomeMessage(result)}`,
		});
	} catch (error) {
		// Same disclosure rule as the proposal tool above: only the shared
		// function's OWN refusals — `ORPCError`s with a known code and a
		// message written for a person — are quoted back to the agent. This
		// now also covers a Prisma/storage failure in the snapshot resolution
		// or file listing above, not just a `submitInstructionChange` failure.
		const refusal = instructionRefusalMessage(error);
		if (refusal !== null) {
			return errorResult(refusal);
		}
		console.error("[MCP Gateway] fabric_add_instruction_lesson failed:", {
			error: error instanceof Error ? error.message : error,
			stack: error instanceof Error ? error.stack : undefined,
		});
		return errorResult(
			"The lesson could not be recorded because of an internal error. Nothing was changed. Try again, or use the project's Coding Instructions tab.",
		);
	}
}

/**
 * The message for a refusal `submitInstructionChange` raised deliberately, or
 * `null` when the failure is something else entirely.
 *
 * Matched on the `ORPCError` shape rather than on `instanceof`: this module is
 * loaded in the Next.js app and `@orpc/client` is reached through a dynamic
 * import of `@repo/api`, so an identity check across that boundary is a
 * fragile thing to make a disclosure decision on. The codes listed are exactly
 * the ones the shared function and `change-set.ts` raise.
 */
function instructionRefusalMessage(error: unknown): string | null {
	const APPLICATION_CODES = new Set([
		"BAD_REQUEST",
		"CONFLICT",
		"FORBIDDEN",
		"NOT_FOUND",
		"PRECONDITION_FAILED",
		// A note the admission refused (Fizzy #2563 spec §5.3); its message
		// names the field, never the note's content.
		"UNPROCESSABLE_CONTENT",
	]);
	if (typeof error !== "object" || error === null) {
		return null;
	}
	const candidate = error as { code?: unknown; message?: unknown };
	if (
		typeof candidate.code !== "string" ||
		!APPLICATION_CODES.has(candidate.code) ||
		typeof candidate.message !== "string" ||
		candidate.message.length === 0
	) {
		return null;
	}
	return candidate.message;
}

/**
 * Presign the original upload behind a context, when there is one. Returned
 * alongside the extracted text rather than instead of it — an image or a
 * diagram-heavy PDF extracts to little or nothing, and the caller needs a way
 * to reach the bytes. A presign failure is not fatal: the text still ships.
 */
async function resolveOriginalFileLink(ctx: {
	s3Path?: string | null;
	s3Bucket?: string | null;
	originalFilename?: string | null;
	mimeType?: string | null;
	fileSize?: number | null;
}): Promise<{
	filename: string | null;
	mimeType: string | null;
	sizeBytes: number | null;
	url: string;
	expiresAt: string;
} | null> {
	if (!ctx.s3Path) {
		return null;
	}

	try {
		const { config } = await import("@repo/config");
		const { getSignedUrl } = await import("@repo/storage");
		const { buildContentDisposition } = await import(
			"@repo/utils/attachment"
		);

		const filename = ctx.originalFilename || "context-file";
		const url = await getSignedUrl(ctx.s3Path, {
			bucket: ctx.s3Bucket ?? config.storage.bucketNames.projectContexts,
			expiresIn: CONTEXT_FILE_URL_EXPIRY_SECONDS,
			responseContentDisposition: buildContentDisposition(filename),
			responseContentType: ctx.mimeType ?? undefined,
		});

		return {
			filename: ctx.originalFilename ?? null,
			mimeType: ctx.mimeType ?? null,
			sizeBytes: ctx.fileSize ?? null,
			url,
			expiresAt: new Date(
				Date.now() + CONTEXT_FILE_URL_EXPIRY_SECONDS * 1000,
			).toISOString(),
		};
	} catch (error) {
		console.error(
			"[MCP Gateway] Failed to presign original context file:",
			{
				error: error instanceof Error ? error.message : error,
				stack: error instanceof Error ? error.stack : undefined,
			},
		);
		return null;
	}
}

async function handleListWorkspaces(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listWorkspaces } = await import("@repo/database");

	const result = await listWorkspaces({
		userId: session.userId,
		organizationId: session.organizationId || undefined,
		search: args.search as string | undefined,
		limit: Math.min((args.limit as number) ?? 20, 50),
		offset: (args.offset as number) ?? 0,
	});

	return jsonResult({
		workspaces: result.workspaces.map((w) => ({
			id: w.id,
			name: w.name,
			description: w.description,
			status: w.status,
			createdAt: w.createdAt,
			updatedAt: w.updatedAt,
		})),
		total: result.total,
		hasMore: result.hasMore,
	});
}

async function handleGetWorkspace(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const workspaceId =
		typeof args.workspaceId === "string" ? args.workspaceId : "";
	const access = workspaceId
		? await resolveGatewayWorkspaceReadAccess(workspaceId, session)
		: null;
	if (!access?.organizationId)
		return errorResult("Workspace document not found or access denied.", {
			code: "NOT_FOUND",
		});
	const { getWorkspaceDocumentCatalog, WorkspaceDocumentContentError } =
		await import(
			"@repo/database/prisma/queries/workspaces/document-content"
		);
	try {
		return jsonResult(
			await getWorkspaceDocumentCatalog(
				{
					userId: session.userId,
					organizationId: access.organizationId,
				},
				{ workspaceId, limit: args.limit, offset: args.offset },
			),
		);
	} catch (error) {
		if (error instanceof WorkspaceDocumentContentError)
			return errorResult(error.message, { code: error.code });
		return errorResult("Workspace documents could not be listed.");
	}
}

async function handleGetWorkspaceDocument(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const workspaceId =
		typeof args.workspaceId === "string" ? args.workspaceId : "";
	const access = workspaceId
		? await resolveGatewayWorkspaceReadAccess(workspaceId, session)
		: null;
	if (!access?.organizationId)
		return errorResult("Workspace document not found or access denied.", {
			code: "NOT_FOUND",
		});
	const { readWorkspaceDocumentContent, WorkspaceDocumentContentError } =
		await import(
			"@repo/database/prisma/queries/workspaces/document-content"
		);
	try {
		return jsonResult(
			await readWorkspaceDocumentContent(
				{
					userId: session.userId,
					organizationId: access.organizationId,
				},
				{
					workspaceId,
					documentId: args.documentId,
					offset: args.offset,
					limit: args.limit,
					expectedRevision: args.expectedRevision,
				},
			),
		);
	} catch (error) {
		if (error instanceof WorkspaceDocumentContentError)
			return errorResult(error.message, { code: error.code });
		return errorResult("Workspace document content could not be read.");
	}
}

async function handleQueryWorkspace(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const workspaceId = args.workspaceId as string;
	const query = args.query as string;
	if (!workspaceId || !query) {
		return errorResult("workspaceId and query are required");
	}

	// The shared workspace read gate, before anything is embedded or searched.
	// The search below is scoped to the session organization's collection, so
	// an org key naming another organization's workspace would find nothing —
	// but the refusal must not depend on that.
	if (!(await resolveGatewayWorkspaceReadAccess(workspaceId, session))) {
		return errorResult("Workspace not found or access denied");
	}

	// Use RAG: embed query then search workspace chunks
	try {
		const {
			boundQueryForEmbedding,
			generateQueryEmbedding,
			generateSparseVector,
			searchWorkspaceChunks,
		} = await import("@repo/rag");

		// Embed the query through the RAG package's single entry point
		// (generateQueryEmbedding → getAIEmbeddingModelWithMetadata →
		// resolveModelWithProvider("EMBEDDING") → getEmbeddingModel) — the SAME
		// resolver the workspace chunks were embedded with at ingest. This is the
		// one source of truth for the embedding provider+model, so the query and
		// the stored vectors always come from the same provider/model — and, for
		// Databricks/Azure BYOK, the correct inference URL (Databricks catalog
		// models → Unity Gateway, custom names → classic serving; Azure →
		// /openai/deployments/.../embeddings +
		// api-version). The old hand-rolled createOpenAI bound its baseURL/key to
		// the tenant's DEFAULT provider (getRAGProviderConfig, no task type) while
		// ingest uses the dedicated embedding provider, so for a BYOK Databricks/
		// Azure tenant — or any tenant whose embedding provider ≠ default — it hit
		// the wrong host or a wrong vector space. Mirrors the other workspace-
		// search paths (workspaces/chat, api/v1/workspaces).
		const { embedding } = await generateQueryEmbedding(query, {
			userId: session.userId,
			organizationId: session.organizationId || undefined,
			featureKey: "knowledge-search",
		});

		const results = await searchWorkspaceChunks({
			workspaceId,
			userId: session.userId,
			organizationId: session.organizationId || undefined,
			queryEmbedding: embedding,
			querySparseVector: generateSparseVector(
				boundQueryForEmbedding(query),
			),
			topK: Math.min((args.limit as number) ?? 10, 50),
			minSimilarity: 0.4,
		});

		return jsonResult({
			query,
			results: results.map((r) => ({
				documentId: r.documentId,
				filename: r.filename,
				score: r.score,
				chunkIndex: r.chunkIndex,
				pageNumber: r.pageNumber,
				headings: r.headings,
			})),
			totalResults: results.length,
		});
	} catch (error) {
		// Reflect the real cause in the primary message. generateQueryEmbedding can
		// fail for reasons other than "RAG not set up": an AI usage limit was
		// hit, or no embedding provider is configured. Branch on the error name
		// (each class sets a distinctive `name`) so we don't misattribute a
		// quota block to missing config; the raw reason is always kept in `error`.
		const reason =
			error instanceof Error ? error.message : "RAG query failed";
		const name = error instanceof Error ? error.name : "";
		const message =
			name === "AiUsageLimitExceededError"
				? `Semantic search is unavailable: ${reason}`
				: name === "AIProviderNotConfiguredError" ||
						name === "UnsupportedEmbeddingModelError"
					? reason
					: "Semantic search is not configured for this workspace. RAG provider may not be set up.";
		return jsonResult({
			message,
			error: reason,
		});
	}
}

// ─── AI Chat Handlers ───────────────────────────────────────────────────────

async function handleListChats(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { canUseOrganizationAiChat, db } = await import("@repo/database");

	if (
		!session.organizationId ||
		!(await canUseOrganizationAiChat(
			session.userId,
			session.organizationId,
		))
	) {
		return errorResult("No permission to read chats in this organization");
	}

	const filter = tenantFilter(session);
	const limit = Math.min((args.limit as number) ?? 20, 50);

	const chats = await db.aiChat.findMany({
		where: filter,
		select: {
			id: true,
			title: true,
			createdAt: true,
			updatedAt: true,
		},
		orderBy: { updatedAt: "desc" },
		take: limit,
	});

	return jsonResult({ chats, count: chats.length });
}

// ─── Connected Servers Handler ──────────────────────────────────────────────

async function handleListConnectedServers(
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listMcpConfigsForTenant } = await import("@repo/database");

	const configs = await listMcpConfigsForTenant({
		userId: session.userId,
		organizationId: session.organizationId,
	});

	const servers = configs
		.filter((c) => c.enabled)
		.map((c) => ({
			configId: c.id,
			displayName: c.displayName || c.mcpServer?.name || "Unknown",
			serverKey: c.mcpServer?.key,
			status: c.status,
			authType: c.authType,
			transport: c.transport || c.mcpServer?.transport,
			toolCount: c.toolCount,
			lastHealthCheck: c.lastHealthCheckAt,
		}));

	return jsonResult({ servers, count: servers.length });
}

// ─── Authority Handlers ─────────────────────────────────────────────────────

async function handleRequestAuthority(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { createAuthorityRequest } = await import("@repo/database");

	const providers = args.providers as
		| Array<{
				providerKey: string;
				accessLevel: "READ" | "WRITE";
				reason?: string;
		  }>
		| undefined;

	if (!providers || !Array.isArray(providers) || providers.length === 0) {
		return errorResult(
			"providers is required: array of { providerKey, accessLevel }",
		);
	}

	const ttlMinutes = Math.min(
		Math.max((args.ttlMinutes as number) ?? 30, 1),
		480,
	);

	const result = await createAuthorityRequest({
		userId: session.userId,
		organizationId: session.organizationId || undefined,
		runType: "MCP_GATEWAY",
		runId: session.sessionId, // Bind authority to this specific gateway session
		ttlMinutes,
		grants: providers.map((p) => ({
			providerType:
				p.providerKey === "fabric"
					? ("FABRIC_NATIVE" as const)
					: ("MCP" as const),
			providerKey: p.providerKey,
			providerDisplayName:
				p.providerKey === "fabric" ? "Fabric Platform" : p.providerKey,
			accessLevel: p.accessLevel,
			metadata: p.reason ? { reason: p.reason } : undefined,
		})),
	});

	return jsonResult({
		authoritySessionId: result.session.id,
		status: result.session.status,
		expiresAt: result.session.expiresAt,
		ttlMinutes,
		grants: result.grants.map((g) => ({
			id: g.id,
			providerKey: g.providerKey,
			accessLevel: g.accessLevel,
			status: g.status,
		})),
		message:
			`Authority requested for ${providers.length} provider(s). ` +
			"Approve via the Fabric dashboard or API, then use fabric_check_authority to see status.",
	});
}

async function _handleApproveAuthority(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const {
		getAuthoritySession,
		approveAuthoritySession,
		AuthoritySessionConflictError,
	} = await import("@repo/database");

	const sessionId = args.sessionId as string;
	if (!sessionId) {
		return errorResult("sessionId is required");
	}

	const authSession = await getAuthoritySession(
		sessionId,
		session.userId,
		session.organizationId || undefined,
	);

	if (!authSession) {
		return errorResult("Authority session not found or access denied");
	}
	if (authSession.status !== "PENDING") {
		return errorResult(
			`Authority session is ${authSession.status}, can only approve PENDING sessions`,
		);
	}

	let approved: Awaited<ReturnType<typeof approveAuthoritySession>>;
	try {
		approved = await approveAuthoritySession(
			sessionId,
			session.userId,
			(args.instructions as string) ?? undefined,
			{ organizationId: session.organizationId || null },
		);
	} catch (error) {
		if (error instanceof AuthoritySessionConflictError) {
			return errorResult(error.message);
		}
		throw error;
	}

	return jsonResult({
		authoritySessionId: sessionId,
		status: "ACTIVE",
		expiresAt: approved?.expiresAt,
		grants:
			approved?.grants.map((g) => ({
				id: g.id,
				providerKey: g.providerKey,
				accessLevel: g.accessLevel,
				status: g.status,
			})) ?? [],
		message:
			"Authority approved. Connected tools for the granted providers are now available.",
	});
}

async function handleRevokeAuthority(
	args: Record<string, unknown>,
	session: GatewaySession,
): Promise<ToolCallResult> {
	const {
		AuthoritySessionConflictError,
		getAuthoritySession,
		revokeAuthoritySession,
	} = await import("@repo/database");

	const sessionId = args.sessionId as string;
	if (!sessionId) {
		return errorResult("sessionId is required");
	}

	const authSession = await getAuthoritySession(
		sessionId,
		session.userId,
		session.organizationId || undefined,
	);

	if (!authSession) {
		return errorResult("Authority session not found or access denied");
	}
	if (
		session.credential === "oauth" &&
		!session.scopes.includes("mcp:write") &&
		!session.scopes.includes("*") &&
		(authSession.runType !== "MCP_GATEWAY" ||
			authSession.runId !== session.sessionId)
	) {
		return errorResult(
			"OAuth clients without mcp:write scope may only revoke authority sessions bound to their own MCP gateway session",
		);
	}
	if (authSession.status !== "ACTIVE") {
		return errorResult(
			`Authority session is ${authSession.status}, can only revoke ACTIVE sessions`,
		);
	}

	// The read above only shapes the message; the transition is conditional
	// on PENDING|ACTIVE for this user in this tenant, so a status that changed
	// since is reported rather than overwritten.
	try {
		const outcome = await revokeAuthoritySession(
			sessionId,
			session.userId,
			{ organizationId: session.organizationId || null },
		);
		if (!outcome.transitioned) {
			return errorResult(
				`Authority session is ${outcome.previousStatus}; nothing to revoke`,
			);
		}
	} catch (error) {
		if (error instanceof AuthoritySessionConflictError) {
			return errorResult(error.message);
		}
		throw error;
	}

	return jsonResult({
		authoritySessionId: sessionId,
		status: "REVOKED",
		message: "Authority revoked. All grants have been terminated.",
	});
}

async function handleCheckAuthority(
	session: GatewaySession,
): Promise<ToolCallResult> {
	const { listAuthoritySessions } = await import("@repo/database");

	const result = await listAuthoritySessions({
		userId: session.userId,
		organizationId: session.organizationId || undefined,
		status: "ACTIVE",
		limit: 10,
	});

	// Also check for pending sessions
	const pending = await listAuthoritySessions({
		userId: session.userId,
		organizationId: session.organizationId || undefined,
		status: "PENDING",
		limit: 5,
	});

	return jsonResult({
		activeSessions: result.sessions.map((s) => ({
			id: s.id,
			runType: s.runType,
			status: s.status,
			expiresAt: s.expiresAt,
			grants: s.grants.map((g) => ({
				id: g.id,
				providerKey: g.providerKey,
				providerDisplayName: g.providerDisplayName,
				accessLevel: g.accessLevel,
				status: g.status,
				kind: g.kind,
			})),
		})),
		pendingSessions: pending.sessions.map((s) => ({
			id: s.id,
			runType: s.runType,
			status: s.status,
			expiresAt: s.expiresAt,
			grants: s.grants.map((g) => ({
				providerKey: g.providerKey,
				accessLevel: g.accessLevel,
				status: g.status,
			})),
		})),
		totalActive: result.total,
		totalPending: pending.total,
	});
}
