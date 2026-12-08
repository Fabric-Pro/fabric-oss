import type { FabricHttpClient } from "../client.js";
import type {
	FabricCategory,
	FabricCategoryFillResult,
	FabricCategoryInstructionSuggestion,
	FabricCategoryRefillJob,
	FabricCategorySettingsUpdate,
	FabricCategoryValue,
	FabricCategoryValueRef,
	FabricDocument,
	FabricDocumentStatus,
	FabricDocumentSummary,
	FabricDocumentWriteStatus,
	FabricFeature,
	FabricProject,
	FabricProposalInvestigation,
	FabricTask,
	FabricWorkItemKind,
	ListOptions,
} from "../types.js";

export type { FabricDocumentStatus, FabricDocumentWriteStatus };

/**
 * `FabricError.code` values the document routes answer with. A hand-kept
 * mirror of the server's codes: the strings are the public contract.
 */
export const DOCUMENT_ERROR_CODES = {
	/**
	 * 409 from `updateDocument`: the document changed since the read that
	 * `expectedVersion` and `expectedContentHash` came from. Read it again
	 * and retry on top of the newer body.
	 */
	DOCUMENT_VERSION_CONFLICT: "DOCUMENT_VERSION_CONFLICT",
	/**
	 * 409 from `updateDocument`: a generation run is queued for or writing a
	 * Proposal, so its content and status are refused until the run ends.
	 * A title-only update is still accepted.
	 */
	DOCUMENT_GENERATION_IN_PROGRESS: "DOCUMENT_GENERATION_IN_PROGRESS",
	/**
	 * 400 from `createDocument` or `updateDocument`: QUEUED and GENERATING
	 * are set by generation runs only.
	 */
	DOCUMENT_STATUS_GENERATION_OWNED: "DOCUMENT_STATUS_GENERATION_OWNED",
	/**
	 * 409 from `updateDocument`: an integration contract's status belongs to
	 * its discovery run, so a changed status is refused. Its content and
	 * title can still be updated.
	 */
	INTEGRATION_CONTRACT_STATUS_MANAGED: "INTEGRATION_CONTRACT_STATUS_MANAGED",
} as const;

export type FabricDocumentErrorCode =
	(typeof DOCUMENT_ERROR_CODES)[keyof typeof DOCUMENT_ERROR_CODES];

export type FabricDocumentType =
	| "GENERAL"
	| "PRD"
	| "PROPOSAL"
	| "BUSINESS_CASE"
	| "ARCHITECTURE"
	| "TECHNICAL_SPEC"
	| "USER_STORY"
	| "API_SPEC";

export interface ListDocumentsOptions extends ListOptions {
	type?: FabricDocumentType;
	status?: FabricDocumentStatus;
}

export interface CreateDocumentOptions {
	type: FabricDocumentType;
	title: string;
	content: string;
	status?: FabricDocumentWriteStatus;
	org?: string;
	personal?: boolean;
}

export interface UpdateDocumentOptions {
	title?: string;
	content?: string;
	status?: FabricDocumentWriteStatus;
	changeDescription?: string;
	/**
	 * The `version` of the document this update is based on. Send it with
	 * `expectedContentHash`, or send neither (the server answers 400 to
	 * one alone). With both, an update made after a newer save is refused
	 * with 409 `DOCUMENT_VERSION_CONFLICT` instead of overwriting it.
	 *
	 * Take both from `getDocument`, or from the document the previous
	 * `updateDocument` returned.
	 */
	expectedVersion?: number;
	/**
	 * The `contentHash` of the document this update is based on; see
	 * `expectedVersion`. Use the value the server returned rather than
	 * hashing the body you sent: the saved body can differ from it, for
	 * example when the document holds a visual slot Fabric manages.
	 */
	expectedContentHash?: string;
	org?: string;
	personal?: boolean;
}

export interface ListProjectsOptions extends ListOptions {
	status?: "DRAFT" | "ACTIVE" | "COMPLETED" | "ARCHIVED";
}

export interface ProjectSettingsSearchResult {
	results: Array<{ id: string; label: string }>;
}

export interface ImplementationCandidate {
	id: string;
	storyId: string;
	repositoryOwner: string;
	repositoryName: string;
	integrationBranch: string;
	pullRequestNumber: number;
	pullRequestUrl: string;
	mergeCommitSha: string;
	mergedAt: string;
	story: {
		id: string;
		identifier: string;
		title: string;
		kind: FabricWorkItemKind;
	};
}

export interface DismissImplementationCandidateOptions {
	mergeCommitSha: string;
	/** Exact ISO timestamp returned with the reviewed candidate. */
	mergedAt: string;
	org?: string;
}

export interface ListFeaturesOptions extends ListOptions {
	priority?: "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW";
	kind?: FabricWorkItemKind;
	statusId?: string;
	assigneeId?: string;
}

export interface CreateProjectOptions {
	name: string;
	description?: string;
	repositoryUrl?: string;
	color?: string;
	icon?: string;
	status?: "DRAFT" | "ACTIVE";
	org?: string;
	personal?: boolean;
}

export interface CreateFeatureOptions {
	title: string;
	description?: string;
	acceptanceCriteria?: string;
	priority?: "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW";
	/** Defaults to FEATURE. INITIATIVE is refused when the project has Initiatives off. */
	kind?: "FEATURE" | "INITIATIVE";
	org?: string;
	personal?: boolean;
}

export interface UpdateProjectOptions {
	name?: string;
	description?: string;
	repositoryUrl?: string;
	color?: string;
	icon?: string;
	status?: "DRAFT" | "ACTIVE" | "COMPLETED" | "ARCHIVED";
	/**
	 * Pre-investigation: an item whose AI-assessed need (0-100) reaches this
	 * is investigated automatically.
	 */
	preInvestigateThreshold?: number;
	/** Pre-investigation: false turns the automatic run off; the threshold is kept. */
	preInvestigateAuto?: boolean;
	org?: string;
	personal?: boolean;
}

export interface UpdateFeatureOptions {
	title?: string;
	description?: string | null;
	acceptanceCriteria?: string | null;
	priority?: "P0_CRITICAL" | "P1_HIGH" | "P2_MEDIUM" | "P3_LOW";
	/** Set or clear the human assignee. Pass `null` to unassign. */
	assigneeId?: string | null;
	org?: string;
	personal?: boolean;
}

/**
 * A named Coding Instructions set: its own instructions, applying to the code
 * repositories chosen for it. Every project has one default set.
 */
export interface InstructionSet {
	id: string;
	name: string;
	/** Stable; names the set's folders and plugin. */
	slug: string;
	isDefault: boolean;
	/** The code repositories it applies to (ids of `listCodeRepositories`). */
	repositoryIntegrationIds: string[];
	/**
	 * The set's folder in the project's instructions: `instructions/<slug>/`,
	 * or `""` for the default set (the root). A set's files are the ones
	 * under it, relative to it.
	 */
	folder: string;
	/** Folders under `folder` that are other sets' (the default set's only). */
	excludedFolders: string[];
}

/** A repository connected to a project that holds the software being built. */
export interface ProjectCodeRepository {
	id: string;
	provider: "GITHUB" | "GITLAB" | "AZURE_DEVOPS";
	/** `owner/name`. */
	name: string;
	/** Credential-free HTTPS address; the clone uses the developer's own git sign-in. */
	cloneUrl: string;
	defaultBranch: string;
	roleTag: string | null;
	/** Its folder in the agent workspace: `repos/<folder>`. */
	folder: string;
}

export class ProjectsResource {
	constructor(private readonly http: FabricHttpClient) {}

	/** The project's Coding Instructions sets, the default set first. */
	listInstructionSets(
		projectId: string,
		options: { org?: string } = {},
	): Promise<{ sets: InstructionSet[] }> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.get<{ sets: InstructionSet[] }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/sets${q}`,
		);
	}

	/**
	 * Create a Coding Instructions set for chosen code repositories. Needs a
	 * key with `projects:write` whose owner may edit the project's Coding
	 * Instructions. The slug comes from the name unless given, and never
	 * changes. A refusal carries `code` (`SLUG_TAKEN`, `REPOSITORY_NOT_FOUND`,
	 * `REPOSITORY_IS_INSTRUCTIONS_SOURCE`, `INVALID_SET_NAME`).
	 */
	createInstructionSet(
		projectId: string,
		input: {
			name: string;
			slug?: string;
			repositoryIntegrationIds?: string[];
		},
		options: { org?: string } = {},
	): Promise<{ set: InstructionSet }> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.post<{ set: InstructionSet }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/sets${q}`,
			input,
		);
	}

	/**
	 * Rename a set and/or replace its code repositories (the full list).
	 * Absent fields stay as they are; the slug never changes.
	 */
	updateInstructionSet(
		projectId: string,
		setId: string,
		input: { name?: string; repositoryIntegrationIds?: string[] },
		options: { org?: string } = {},
	): Promise<{ set: InstructionSet }> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.patch<{ set: InstructionSet }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/sets/${encodeURIComponent(setId)}${q}`,
			input,
		);
	}

	/**
	 * Delete a set from Fabric. Its files stay in the instructions
	 * repository; the default set cannot be deleted (`DEFAULT_SET_UNDELETABLE`).
	 */
	deleteInstructionSet(
		projectId: string,
		setId: string,
		options: { org?: string } = {},
	): Promise<{ id: string; deleted: true }> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.delete<{ id: string; deleted: true }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/sets/${encodeURIComponent(setId)}${q}`,
		);
	}

	/** The Coding Instructions plugin's name in coding tools (`/<name>:<skill>`). */
	getPluginName(
		projectId: string,
		options: { org?: string } = {},
	): Promise<{ name: string }> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.get<{ name: string }>(
			`/projects/${encodeURIComponent(projectId)}/instructions/plugin-name${q}`,
		);
	}

	/**
	 * The project's code repositories: every connected repository except the
	 * one its Coding Instructions read from.
	 */
	listCodeRepositories(
		projectId: string,
		options: { org?: string } = {},
	): Promise<{ repositories: ProjectCodeRepository[] }> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.get<{ repositories: ProjectCodeRepository[] }>(
			`/projects/${encodeURIComponent(projectId)}/code-repositories${q}`,
		);
	}

	list(options: ListProjectsOptions = {}): Promise<FabricProject[]> {
		const q = buildQuery(options);
		return this.http.get<FabricProject[]>(`/projects${q}`);
	}

	/** Find accessible settings sections with AI. Requires projects:read. */
	searchSettings(
		projectId: string,
		query: string,
		options: { org?: string; signal?: AbortSignal } = {},
	): Promise<ProjectSettingsSearchResult> {
		const q = options.org ? `?org=${encodeURIComponent(options.org)}` : "";
		return this.http.request<ProjectSettingsSearchResult>(
			"POST",
			`/projects/${encodeURIComponent(projectId)}/settings/search${q}`,
			{
				body: { query },
				signal: options.signal,
				retry: { maxRetries: 0 },
			},
		);
	}

	get(
		id: string,
		options: { org?: string; personal?: boolean } = {},
	): Promise<FabricProject> {
		const params = new URLSearchParams();
		if (options.org) {
			params.set("org", options.org);
		}
		if (options.personal) {
			params.set("personal", "1");
		}
		const q = params.toString() ? `?${params.toString()}` : "";
		return this.http.get<FabricProject>(`/projects/${id}${q}`);
	}

	listFeatures(
		projectId: string,
		options: ListFeaturesOptions = {},
	): Promise<FabricFeature[]> {
		const q = buildQuery(options);
		return this.http.get<FabricFeature[]>(
			`/projects/${projectId}/features${q}`,
		);
	}

	listImplementationCandidates(
		projectId: string,
		options: { org?: string } = {},
	): Promise<{ candidates: ImplementationCandidate[] }> {
		const q = buildQuery(options);
		return this.http.get<{ candidates: ImplementationCandidate[] }>(
			`/projects/${encodeURIComponent(projectId)}/implementation-candidates${q}`,
		);
	}

	dismissImplementationCandidate(
		projectId: string,
		candidateId: string,
		options: DismissImplementationCandidateOptions,
	): Promise<{ dismissed: boolean }> {
		const { org, ...evidence } = options;
		const q = buildQuery({ org });
		return this.http.post<{ dismissed: boolean }>(
			`/projects/${encodeURIComponent(projectId)}/implementation-candidates/${encodeURIComponent(candidateId)}/dismiss${q}`,
			evidence,
		);
	}

	getFeature(
		projectId: string,
		featureId: string,
		options: { org?: string; personal?: boolean } = {},
	): Promise<FabricFeature> {
		const params = new URLSearchParams();
		if (options.org) {
			params.set("org", options.org);
		}
		if (options.personal) {
			params.set("personal", "1");
		}
		const q = params.toString() ? `?${params.toString()}` : "";
		return this.http.get<FabricFeature>(
			`/projects/${projectId}/features/${featureId}${q}`,
		);
	}

	async create(options: CreateProjectOptions): Promise<FabricProject> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.post<FabricProject>(
			`/projects${qs ? `?${qs}` : ""}`,
			body,
		);
	}

	listTasks(
		projectId: string,
		featureId: string,
		options: { org?: string; personal?: boolean } = {},
	): Promise<FabricTask[]> {
		const params = new URLSearchParams();
		if (options.org) {
			params.set("org", options.org);
		}
		if (options.personal) {
			params.set("personal", "1");
		}
		const q = params.toString() ? `?${params.toString()}` : "";
		return this.http.get<FabricTask[]>(
			`/projects/${projectId}/features/${featureId}/tasks${q}`,
		);
	}

	async createFeature(
		projectId: string,
		options: CreateFeatureOptions,
	): Promise<FabricFeature> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.post<FabricFeature>(
			`/projects/${projectId}/features${qs ? `?${qs}` : ""}`,
			body,
		);
	}

	async update(
		id: string,
		options: UpdateProjectOptions,
	): Promise<FabricProject> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.patch<FabricProject>(
			`/projects/${id}${qs ? `?${qs}` : ""}`,
			body,
		);
	}

	async updateFeature(
		projectId: string,
		featureId: string,
		options: UpdateFeatureOptions,
	): Promise<FabricFeature> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.patch<FabricFeature>(
			`/projects/${projectId}/features/${featureId}${qs ? `?${qs}` : ""}`,
			body,
		);
	}

	/** List the project's work item categories (Area first) and their values. */
	async listCategories(
		projectId: string,
		options: { org?: string } = {},
	): Promise<FabricCategory[]> {
		const res = await this.http.get<{ categories: FabricCategory[] }>(
			`/projects/${projectId}/categories${orgQuery(options.org)}`,
		);
		return res.categories;
	}

	/**
	 * Find the category value a name refers to (case, plural and known
	 * spellings ignored). Returns null when nothing matches; never creates.
	 */
	async resolveCategoryValue(
		projectId: string,
		categoryKey: string,
		name: string,
		options: { org?: string } = {},
	): Promise<FabricCategoryValue | null> {
		const res = await this.http.post<{ value: FabricCategoryValue | null }>(
			`/projects/${projectId}/categories/${encodeURIComponent(categoryKey)}/resolve${orgQuery(options.org)}`,
			{ name },
		);
		return res.value;
	}

	/** Add a category value, or get the existing one the name matches. */
	addCategoryValue(
		projectId: string,
		categoryKey: string,
		name: string,
		options: { org?: string } = {},
	): Promise<{ value: FabricCategoryValue; created: boolean }> {
		return this.http.post(
			`/projects/${projectId}/categories/${encodeURIComponent(categoryKey)}/values${orgQuery(options.org)}`,
			{ name },
		);
	}

	/**
	 * Replace a feature's values for one category. Names resolve against the
	 * catalog; an unmatched name is added unless `allowCreate` is false.
	 */
	setFeatureCategories(
		projectId: string,
		featureId: string,
		categoryKey: string,
		values: FabricCategoryValueRef[],
		options: { org?: string; allowCreate?: boolean } = {},
	): Promise<{ categoryKey: string; values: FabricCategoryValue[] }> {
		return this.http.put(
			`/projects/${projectId}/features/${featureId}/categories/${encodeURIComponent(categoryKey)}${orgQuery(options.org)}`,
			{ values, allowCreate: options.allowCreate },
		);
	}

	/**
	 * Fill a feature's categories with AI, by each category's instruction and
	 * the project's context. Values a person set are kept.
	 */
	fillFeatureCategories(
		projectId: string,
		featureId: string,
		options: { org?: string; categoryKeys?: string[] } = {},
	): Promise<{ results: FabricCategoryFillResult[] }> {
		return this.http.post(
			`/projects/${projectId}/features/${featureId}/categories/fill${orgQuery(options.org)}`,
			{ categoryKeys: options.categoryKeys },
		);
	}

	/**
	 * Fill the categories of the project's existing features again with AI, in
	 * the background: open items by default, every category with an
	 * instruction unless `categoryKeys` names some. Replaces the AI's earlier
	 * values and keeps a person's. Follow it with `getCategoryRefill`.
	 */
	refillCategories(
		projectId: string,
		options: {
			org?: string;
			categoryKeys?: string[];
			includeClosed?: boolean;
		} = {},
	): Promise<{ workflowId: string; job: FabricCategoryRefillJob | null }> {
		return this.http.post(
			`/projects/${projectId}/categories/refill${orgQuery(options.org)}`,
			{
				categoryKeys: options.categoryKeys,
				includeClosed: options.includeClosed,
			},
		);
	}

	/**
	 * Investigate a pending proposal in the background: Fabric reads the
	 * project's code, Living Memory, decisions, documents and backlog and
	 * stores its findings on the proposal. Follow it with
	 * `getProposalInvestigation`.
	 */
	investigateProposal(
		projectId: string,
		proposalId: string,
		options: {
			org?: string;
			/** Investigate exactly these items (change indexes), whatever their score. */
			changeIndexes?: number[];
		} = {},
	): Promise<{
		workflowId: string;
		investigation: FabricProposalInvestigation;
	}> {
		return this.http.post(
			`/projects/${projectId}/proposals/${proposalId}/investigation${orgQuery(options.org)}`,
			options.changeIndexes
				? { changeIndexes: options.changeIndexes }
				: {},
		);
	}

	/**
	 * Pre-investigate a feature or bug in the background: Fabric scores how
	 * much a look into the project's sources would settle and investigates it
	 * (always, unless `force: false`, which follows the project's threshold).
	 * Follow it with `getFeaturePreInvestigation`.
	 */
	preInvestigateFeature(
		projectId: string,
		featureId: string,
		options: { org?: string; force?: boolean } = {},
	): Promise<{
		workflowId: string;
		investigation: FabricProposalInvestigation;
	}> {
		return this.http.post(
			`/projects/${projectId}/features/${featureId}/pre-investigation${orgQuery(options.org)}`,
			options.force === false ? { force: false } : {},
		);
	}

	/** A feature's or bug's stored pre-investigation, or null when none ran. */
	getFeaturePreInvestigation(
		projectId: string,
		featureId: string,
		options: { org?: string } = {},
	): Promise<{ investigation: FabricProposalInvestigation | null }> {
		return this.http.get(
			`/projects/${projectId}/features/${featureId}/pre-investigation${orgQuery(options.org)}`,
		);
	}

	/** A pending proposal's stored investigation, or null when none ran. */
	getProposalInvestigation(
		projectId: string,
		proposalId: string,
		options: { org?: string } = {},
	): Promise<{ investigation: FabricProposalInvestigation | null }> {
		return this.http.get(
			`/projects/${projectId}/proposals/${proposalId}/investigation${orgQuery(options.org)}`,
		);
	}

	/** The project's latest category refill, or null when none ran. */
	getCategoryRefill(
		projectId: string,
		options: { org?: string } = {},
	): Promise<{ job: FabricCategoryRefillJob | null }> {
		return this.http.get(
			`/projects/${projectId}/categories/refill${orgQuery(options.org)}`,
		);
	}

	/**
	 * Change how a category is filled: its instruction, auto-fill, whether AI
	 * may add values, and value descriptions. Needs project-settings rights.
	 */
	updateCategory(
		projectId: string,
		categoryKey: string,
		update: FabricCategorySettingsUpdate,
		options: { org?: string } = {},
	): Promise<{
		category: FabricCategory;
		values: FabricCategoryValue[];
	}> {
		return this.http.patch(
			`/projects/${projectId}/categories/${encodeURIComponent(categoryKey)}${orgQuery(options.org)}`,
			update,
		);
	}

	/**
	 * Suggest an instruction and value descriptions for a category from a
	 * goal. Saves nothing; pass what you keep to `updateCategory`.
	 */
	suggestCategoryInstruction(
		projectId: string,
		categoryKey: string,
		goal: string,
		options: { org?: string } = {},
	): Promise<FabricCategoryInstructionSuggestion> {
		return this.http.post(
			`/projects/${projectId}/categories/${encodeURIComponent(categoryKey)}/instruction/suggest${orgQuery(options.org)}`,
			{ goal },
		);
	}

	/**
	 * Assign a feature to a human (by assigneeId) or clear the assignment.
	 * Sugar over `updateFeature` — same backend route, narrower surface.
	 */
	assignFeature(
		projectId: string,
		featureId: string,
		assigneeId: string | null,
		options: { org?: string; personal?: boolean } = {},
	): Promise<FabricFeature> {
		return this.updateFeature(projectId, featureId, {
			assigneeId,
			...options,
		});
	}

	/**
	 * List documents attached to a project (PRDs, technical specs,
	 * architecture notes, etc.). Returns summary records — call
	 * `getDocument` for the full markdown content.
	 */
	listDocuments(
		projectId: string,
		options: ListDocumentsOptions = {},
	): Promise<FabricDocumentSummary[]> {
		const q = buildQuery(options);
		return this.http.get<FabricDocumentSummary[]>(
			`/projects/${projectId}/documents${q}`,
		);
	}

	/**
	 * Get the full document including its markdown content. Document IDs
	 * are globally unique — the v1 route is /documents/:id, not project-
	 * nested, since each document already pins its parent project.
	 */
	getDocument(
		documentId: string,
		options: { org?: string; personal?: boolean } = {},
	): Promise<FabricDocument> {
		const params = new URLSearchParams();
		if (options.org) {
			params.set("org", options.org);
		}
		if (options.personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.get<FabricDocument>(
			`/documents/${documentId}${qs ? `?${qs}` : ""}`,
		);
	}

	async createDocument(
		projectId: string,
		options: CreateDocumentOptions,
	): Promise<FabricDocument> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.post<FabricDocument>(
			`/projects/${projectId}/documents${qs ? `?${qs}` : ""}`,
			body,
		);
	}

	async updateDocument(
		documentId: string,
		options: UpdateDocumentOptions,
	): Promise<FabricDocument> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.patch<FabricDocument>(
			`/documents/${documentId}${qs ? `?${qs}` : ""}`,
			body,
		);
	}
}

function buildQuery(opts: object): string {
	const params = new URLSearchParams();
	for (const [k, v] of Object.entries(opts)) {
		if (v !== undefined && v !== null) {
			params.set(k, k === "personal" ? (v ? "1" : "") : String(v));
		}
	}
	const s = params.toString();
	return s ? `?${s}` : "";
}

function orgQuery(org: string | undefined): string {
	return org ? `?org=${encodeURIComponent(org)}` : "";
}
