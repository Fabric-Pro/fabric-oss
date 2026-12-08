/**
 * Shared types for @fabricorg/sdk
 */

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

/** Explicit personal context — queries organizationId: null */
export interface PersonalContext {
	type: "personal";
}

/** Explicit org context — queries by org slug or ID */
export interface OrgContext {
	type: "org";
	/** Organization slug (e.g. "acme") or ID */
	slug: string;
}

export type FabricContext = PersonalContext | OrgContext;

// ---------------------------------------------------------------------------
// API response envelope
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

export interface FabricUser {
	id: string;
	name: string | null;
	email: string;
	role: string;
	createdAt: string;
}

export interface FabricOrg {
	id: string;
	name: string;
	slug: string;
	logo: string | null;
	role: string;
	joinedAt: string;
}

export interface FabricApiKey {
	id: string;
	name: string;
	keyPrefix: string;
	scopes: string[];
	expiresAt: string | null;
	lastUsedAt: string | null;
	usageCount: number;
	isActive: boolean;
	createdAt: string;
}

export interface FabricApiKeyCreated extends FabricApiKey {
	/** Raw key — only present on creation, never retrievable again */
	rawKey: string;
}

export interface WhoamiResult {
	user: FabricUser;
	keyType: "personal" | "organization" | "oauth";
	keyPrefix: string;
	scopes: string[];
	organizationContext?: string;
	/** Set for a sign-in that reaches one project: that project's id. */
	projectContext?: string;
	orgs: FabricOrg[];
}

// ---- Projects ----
export interface FabricProject {
	id: string;
	name: string;
	description: string | null;
	status: "DRAFT" | "ACTIVE" | "COMPLETED" | "ARCHIVED";
	color: string | null;
	icon: string | null;
	userId: string;
	organizationId: string | null;
	repositoryUrl: string | null;
	/** Pre-investigation runs automatically from this need score. Set by update. */
	preInvestigateThreshold?: number;
	/** Pre-investigation runs automatically (false: only on request). Set by update. */
	preInvestigateAuto?: boolean;
	createdAt: string;
	updatedAt: string;
}

// ---- Documents ----
export type FabricDocumentStatus =
	| "DRAFT"
	| "QUEUED"
	| "GENERATING"
	| "IN_PROGRESS"
	| "REVIEW"
	| "COMPLETE"
	| "FAILED";

/**
 * The statuses a caller may set on create or update. QUEUED and GENERATING
 * belong to generation runs: the server refuses either with 400
 * `DOCUMENT_STATUS_GENERATION_OWNED`. Both still work as a list filter and
 * still come back on reads.
 */
export type FabricDocumentWriteStatus = Exclude<
	FabricDocumentStatus,
	"QUEUED" | "GENERATING"
>;

export interface FabricDocumentSummary {
	id: string;
	projectId: string;
	type:
		| "GENERAL"
		| "PRD"
		| "PROPOSAL"
		| "BUSINESS_CASE"
		| "ARCHITECTURE"
		| "TECHNICAL_SPEC"
		| "USER_STORY"
		| "API_SPEC";
	title: string;
	status: FabricDocumentStatus;
	version: number;
	wordCount: number | null;
	createdAt: string;
	updatedAt: string;
}

export interface FabricDocument extends FabricDocumentSummary {
	content: string;
	/**
	 * The identity of `content`: with `version`, the base this read saw.
	 * Send both back as `expectedContentHash` and `expectedVersion` on
	 * `updateDocument` so a save made since this read is not overwritten.
	 */
	contentHash: string;
}

// ---- Features ----
export type FabricWorkItemKind = "FEATURE" | "BUG" | "INITIATIVE";

/** One value of a work item category, such as the "Payments" area. */
export interface FabricCategoryValue {
	id: string;
	slug: string;
	name: string;
	/** Other spellings that resolve to this value. */
	aliases: string[];
	/** What belongs to this value; the AI classifier chooses by it. */
	description?: string | null;
	/** Open work items that carry the value (present on list results). */
	usageCount?: number;
	/** Of those, items whose value the AI classifier set. */
	aiUsageCount?: number;
}

/** A project's work item category; `area` is built in. */
export interface FabricCategory {
	id: string;
	key: string;
	name: string;
	isSystem: boolean;
	/** How the AI classifier chooses this category's values. */
	instruction?: string | null;
	/** Fabric fills the category on items nobody has set (after a PM pull). */
	autoFill?: boolean;
	/** The classifier may add a value the catalog lacks. */
	allowNewValues?: boolean;
	values: FabricCategoryValue[];
}

/** A category value given by id, or by a name that resolves against the catalog. */
export type FabricCategoryValueRef = { id: string } | { name: string };

/** Changes to how a category is filled. Omitted fields stay as they are. */
export interface FabricCategorySettingsUpdate {
	instruction?: string | null;
	autoFill?: boolean;
	allowNewValues?: boolean;
	/** Describe values by name; a name the catalog lacks is added. */
	valueDescriptions?: { name: string; description: string | null }[];
}

/** One work item category the AI classifier looked at. */
export interface FabricCategoryFillResult {
	storyId: string;
	categoryKey: string;
	values: string[];
	/** A person set this category on the item, so it was left alone. */
	skipped: boolean;
}

/** A project's latest AI refill of its work items' categories. */
export interface FabricCategoryRefillJob {
	status: "RUNNING" | "COMPLETED" | "FAILED";
	/** Items the refill covers; null until it has listed them. */
	itemsTotal: number | null;
	itemsProcessed: number;
	/** Category values the AI set or replaced. */
	valuesAssigned: number;
	/** Why it stopped, when it failed. */
	error: string | null;
	startedAt: string;
	completedAt: string | null;
}

/** A place in the code or the project an investigation cites. */
export interface FabricInvestigationEvidence {
	/** "code", "living_memory", "work_item", "decision" or "document". */
	source: string;
	/** Repository path, work item identifier or document title. */
	ref: string;
	/** Line range such as "120-134", for code. */
	lines?: string;
	/** What the place is, in words, so it can be found after lines move. */
	describes?: string;
	quote?: string;
}

/** The investigation of one item of a pending proposal. */
export interface FabricChangeInvestigation {
	ref: { index: number; title?: string };
	summary: string;
	/** For a reported bug. */
	verdict?:
		| "confirmed_bug"
		| "works_as_designed"
		| "rule_conflict"
		| "already_fixed"
		| "duplicate"
		| "cannot_tell";
	answers: {
		question: string;
		answer: string;
		evidence: FabricInvestigationEvidence[];
	}[];
	affected: {
		ref: string;
		lines?: string;
		describes?: string;
		problem: string;
		current?: string;
		proposed?: string;
	}[];
	conflicts: { first: string; second: string }[];
	blockers: string[];
	openQuestions: { question: string; askWhom?: string }[];
	/** What the work item should ask for, given the findings. */
	proposedAction?: string;
}

/**
 * The investigation of a pending proposal against the project's code and
 * context. File and line references are valid for the commits in
 * `snapshots`.
 */
export interface FabricProposalInvestigation {
	status: "running" | "done" | "failed";
	checkedAt: string;
	snapshots: { repository: string; branch?: string; commitSha: string }[];
	changes: FabricChangeInvestigation[];
	/** How much each item needs a pre-investigation (0-100), with the reason. */
	assessments?: {
		ref: { index: number; title?: string };
		score: number;
		reason: string;
		questions: string[];
	}[];
	/** The project's automatic-run threshold when the run happened. */
	threshold?: number;
	error?: string;
}

/** A suggested category instruction; nothing is saved until you update. */
export interface FabricCategoryInstructionSuggestion {
	instruction: string;
	values: { name: string; description: string; isNew: boolean }[];
}

export interface FabricFeature {
	id: string;
	identifier: string; // "F-001"
	kind: FabricWorkItemKind;
	title: string;
	description: string | null;
	acceptanceCriteria: string | null;
	priority: "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW";
	projectId: string;
	assigneeId: string | null;
	version: number;
	order: number;
	createdAt: string;
	updatedAt: string;
}

// ---- Workflows ----
export interface FabricWorkflow {
	id: string;
	name: string;
	description: string | null;
	status: "DRAFT" | "ACTIVE" | "PAUSED" | "ARCHIVED";
	triggerType: "MANUAL" | "SCHEDULED" | "WEBHOOK" | "EVENT";
	version: number;
	userId: string;
	organizationId: string | null;
	projectId: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface FabricExecution {
	id: string;
	workflowId: string;
	status: string;
	triggerType: string;
	startedAt: string | null;
	completedAt: string | null;
	error: string | null;
	output: unknown;
	createdAt: string;
}

// ---- Prompts ----
export interface FabricPrompt {
	id: string;
	key: string;
	name: string;
	description: string | null;
	scope: "SYSTEM" | "ORG" | "USER";
	category: string | null;
	tags: string[];
	format: string;
	usageCount: number;
	createdAt: string;
	updatedAt: string;
	versions?: Array<{ id: string; version: number; content: string }>;
}

// ---- Agents ----
export interface FabricAgent {
	id: string;
	agentId: string;
	name: string;
	displayName: string;
	description: string | null;
	framework: string;
	status: "ACTIVE" | "INACTIVE" | "DEPRECATED";
	deploymentUrl: string | null;
	userId: string;
	organizationId: string | null;
	createdAt: string;
	updatedAt: string;
}

// ---- Skills ----
export interface FabricSkill {
	id: string;
	slug: string;
	name: string;
	description: string;
	content: string;
	category: string | null;
	tags: string[];
	scope: string;
	isPublished: boolean;
	useCount: number;
	version: number;
	createdAt: string;
	updatedAt: string;
}

// ---- List options ----
export interface ListOptions {
	org?: string;
	personal?: boolean;
	limit?: number;
	offset?: number;
	search?: string;
}

// ---------------------------------------------------------------------------
// Client options
// ---------------------------------------------------------------------------

export interface FabricRetryOptions {
	/** Max retries on transient failures (network errors, 429, 5xx). Default 2 (= 3 total attempts). 0 disables retries. */
	maxRetries?: number;
	/** Initial backoff in ms. Default 250 */
	initialDelayMs?: number;
	/** Backoff multiplier between attempts. Default 2 */
	multiplier?: number;
	/** Cap on any single backoff delay in ms. Default 5000 */
	maxDelayMs?: number;
}

/**
 * Telemetry event emitted by the SDK for every request lifecycle stage.
 * Bodies, headers, and the API key are never included for safety.
 */
export interface FabricTelemetryEvent {
	kind: "request" | "response" | "error" | "retry";
	method: string;
	path: string;
	attempt: number;
	status?: number;
	durationMs?: number;
	error?: { message: string; code?: string };
}

export interface FabricClientOptions {
	/** API key (fab_* or org_*). Falls back to FABRIC_API_KEY env var. */
	apiKey?: string;
	/** Base URL of the Fabric instance. Defaults to https://fabric.pro (override via FABRIC_BASE_URL). */
	baseUrl?: string;
	/** Default org slug applied to every request unless overridden per-call. Falls back to FABRIC_ORG. Mutually exclusive with `personal`. */
	org?: string;
	/** Default personal-context flag applied to every request unless overridden per-call. Falls back to FABRIC_PERSONAL=1. Mutually exclusive with `org`. */
	personal?: boolean;
	/** Default project ID applied where the resource accepts one. Falls back to FABRIC_PROJECT. */
	project?: string;
	/** Custom fetch implementation (testing, proxies, polyfills). Defaults to global fetch. */
	fetch?: typeof fetch;
	/** Per-request timeout in ms. Default 60_000. */
	timeoutMs?: number;
	/** Retry policy for transient failures (network errors, HTTP 408/425/429/5xx). */
	retry?: FabricRetryOptions;
	/** Telemetry hook invoked on every request, response, retry, and error. */
	onEvent?: (event: FabricTelemetryEvent) => void;
	/**
	 * Sent as the `User-Agent` request header when set. Servers read it to
	 * tell which client build is calling, for instance to ask an old CLI to
	 * upgrade. Not set by default; browsers ignore it.
	 */
	userAgent?: string;
	/**
	 * Called with the exact value of the `X-Fabric-Cli-Upgrade` response
	 * header every time a response carries one, on success and on error
	 * alike. The SDK never acts on it: the caller decides whether and how
	 * often to show it.
	 */
	onUpgradeNotice?: (line: string) => void;
}

// ---- MCP ----
export interface FabricMcpServer {
	id: string;
	key: string;
	name: string;
	description: string | null;
	transport: string;
	defaultUrl: string | null;
	docsUrl: string | null;
	author: string | null;
	category: string | null;
	tags: string[];
	isSystemProvided: boolean;
	createdAt: string;
}

export interface FabricMcpConfig {
	id: string;
	mcpServerId: string;
	serverKey: string | null;
	serverName: string | null;
	displayName: string | null;
	transport: string | null;
	authType: string;
	enabled: boolean;
	status: string;
	lastHealthCheckAt: string | null;
	createdAt: string;
}

export interface FabricMcpConfigDetail extends FabricMcpConfig {
	baseUrl: string | null;
}

// ---- Tasks (sub-items under features) ----
export interface FabricTask {
	id: string;
	identifier: string;
	title: string;
	description: string | null;
	isCompleted: boolean;
	estimatedHours: number | null;
	agentCompletedAt: string | null;
	order: number;
	storyId: string;
	createdAt: string;
}

// ---- Frames ----
export interface FabricFrame {
	id: string;
	title: string;
	description: string | null;
	kind: string | null;
	fileType: string;
	status: string;
	isPublic: boolean;
	shareToken: string | null;
	userId: string;
	organizationId: string | null;
	createdAt: string;
	updatedAt: string;
}

// ---- Prototypes ----
export type FabricPrototypeRunStatus =
	| "PENDING"
	| "RUNNING"
	| "SUCCEEDED"
	| "FAILED"
	| "CANCELLED";

export interface FabricPrototypeRunStart {
	runId: string;
	status: "PENDING" | "RUNNING";
}

export interface FabricPrototypeRun {
	id: string;
	storyId: string;
	status: FabricPrototypeRunStatus;
	error: string | null;
	/** The generated page, once the run succeeded and the caller may open it. */
	frameId: string | null;
	styleSource: string | null;
	styleReason: string | null;
	startedAt: string;
	completedAt: string | null;
}

// ---- Workspaces ----
export interface FabricWorkspace {
	id: string;
	name: string;
	description: string | null;
	type: string;
	status: "ACTIVE" | "ARCHIVED";
	documentCount: number;
	userId: string;
	organizationId: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface FabricWorkspaceDetail extends FabricWorkspace {
	conversationCount: number;
}

// ---- Chats ----
export interface FabricChat {
	id: string;
	title: string | null;
	userId: string;
	organizationId: string | null;
	createdAt: string;
	updatedAt: string;
}

// ---- Reports ----
export interface FabricReportTemplate {
	id: string;
	name: string;
	description: string | null;
	scope: string;
	templateType: string;
	category: string | null;
	tags: string[];
	isPublic: boolean;
	usageCount: number;
	createdAt: string;
	updatedAt: string;
}

export interface FabricReportExecution {
	id: string;
	templateId: string | null;
	status: string;
	userId: string;
	organizationId: string | null;
	startedAt: string | null;
	completedAt: string | null;
	error: string | null;
	createdAt: string;
}

// ---- Agent execution ----
export interface FabricAgentExecution {
	taskId: string;
	workflowId: string;
	runId: string | null;
	status: string;
	warning?: string;
}

/** Durable receipt for a saved agent instance invocation; completed replays may include output. */
export interface FabricAgentInstanceInvocation {
	executionId: string;
	deploymentId: string;
	workflowId: string;
	runId: string | null;
	status: string;
	admissionStatus: "CONFIRMED" | "UNRESOLVED";
	idempotent: boolean;
	output?: unknown;
}

export interface FabricAgentInstanceExecution
	extends Omit<FabricAgentInstanceInvocation, "idempotent"> {
	/** Original admitted project; absent/null for legacy runs with no retained binding. */
	projectId?: string | null;
	/** Temporal is authoritative when available; database is an archival projection. */
	executionStateSource?: "temporal" | "database";
	nativeStateAvailable?: boolean;
	nativeReadStatus?:
		| "AVAILABLE"
		| "UNAVAILABLE"
		| "NOT_FOUND"
		| "IDENTITY_UNVERIFIED"
		| "RESULT_UNAVAILABLE";
	/** Last archived status; a nonterminal projection alone does not prove liveness. */
	lastRecordedStatus?: string;
	progress?: unknown;
	/** Complete verified native result, including goal-oriented response/verification. */
	result?: unknown;
	priority: number;
	input: unknown;
	error: string | null;
	queuedAt: string;
	startedAt: string | null;
	completedAt: string | null;
	durationMs: number | null;
	tokenUsage: {
		inputTokens: number | null;
		outputTokens: number | null;
		totalCost: number | null;
	};
	steps: unknown;
	artifacts?: Array<{
		id: string;
		name: string;
		mimeType: string;
		url: string;
	}>;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class FabricError extends Error {
	constructor(
		message: string,
		public readonly status: number,
		public readonly code?: string,
		/**
		 * The error body's `data`, when the route sent one — the structured
		 * half of a refusal. A route that explains WHY it refused (a synced
		 * context file's 409 names the stored version it lost to) puts that
		 * here, and dropping it left the caller with a sentence and nothing
		 * to act on. `undefined` when the body carried none.
		 */
		public readonly data?: unknown,
	) {
		super(message);
		this.name = "FabricError";
	}
}

export class FabricAuthError extends FabricError {
	constructor(message = "Authentication failed") {
		super(message, 401, "AUTH_FAILED");
		this.name = "FabricAuthError";
	}
}

export class FabricNotFoundError extends FabricError {
	/**
	 * `resource` is a NOUN that gets " not found" appended — the shape every
	 * caller but one wants.
	 *
	 * The exception is a 404 whose body carries its own `code`. A route that
	 * bothers to name the reason has written the sentence too, and the pair is
	 * what a client branches on: the coding-instructions change route answers
	 * `NOTHING_PUBLISHED` with "This project has no published coding
	 * instructions to change yet…", and formatting that as a resource name
	 * produced "…to change yet. not found" under the generic `NOT_FOUND` code,
	 * which made the CLI's branch for it unreachable. Pass `options` in that
	 * case and both survive.
	 *
	 * A 404 with no code keeps the old behaviour exactly, so nothing that
	 * already relies on the suffix changes.
	 */
	constructor(
		resource = "Resource",
		options: { message?: string; code?: string } = {},
	) {
		super(
			options.message ?? `${resource} not found`,
			404,
			options.code ?? "NOT_FOUND",
		);
		this.name = "FabricNotFoundError";
	}
}

export class FabricForbiddenError extends FabricError {
	/**
	 * Takes the server's MESSAGE, not a scope name.
	 *
	 * The parameter used to be a scope and the message was built as
	 * `Missing required scope: ${scope}`, while the only construction site —
	 * `FabricHttpClient` — passed the server's already-complete message. Every
	 * 403 therefore arrived double-prefixed, so an object-level permission
	 * refusal read as a missing scope. The two are genuinely different
	 * answers (the v1 middleware distinguishes them on the wire) and `code`
	 * is what tells them apart now.
	 */
	constructor(message = "Forbidden", code = "FORBIDDEN") {
		super(message, 403, code);
		this.name = "FabricForbiddenError";
	}
}
