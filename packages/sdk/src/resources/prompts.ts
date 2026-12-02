import type { FabricHttpClient } from "../client.js";
import type { FabricPrompt, ListOptions } from "../types.js";

export interface ListPromptsOptions extends ListOptions {
	category?: string;
}

export interface CreatePromptOptions {
	key: string;
	name: string;
	description?: string;
	content?: string;
	category?: string;
	tags?: string[];
	org?: string;
	personal?: boolean;
}

export interface UpdatePromptOptions {
	name?: string;
	description?: string | null;
	category?: string | null;
	tags?: string[];
	org?: string;
	personal?: boolean;
}

export interface ClearPromptOverridesOptions {
	/** Organization slug. A client configured with an organization can supply it. */
	org?: string;
	/** True confirms the selected organization and the caller's own defaults. */
	confirmOrganization: boolean;
}

export interface ClearPromptOverridesResult {
	personalCleared: number;
	organizationCleared: number;
}

export interface SystemPromptEnforcementBinding {
	id: string;
	targetType: "AGENT";
	targetKey: string;
	documentType: string;
	storyKind: "FEATURE" | "BUG" | "INITIATIVE" | null;
	promptVersionId: string;
	promptVersion: { promptId: string };
	systemEnforced: boolean;
	updatedAt: string;
}

export interface SetSystemPromptEnforcementOptions {
	bindingId: string;
	expectedPromptVersionId: string;
	expectedUpdatedAt: string;
	enabled: boolean;
	confirm: true;
	expectedClearedOrganizationBindings?: number;
}

export interface SystemPromptEnforcementResult {
	enabled: boolean;
	changed: boolean;
	clearedOrganizationBindings: number;
	updatedAt: string;
}

export class PromptsResource {
	constructor(private readonly http: FabricHttpClient) {}

	listSystemEnforcement(): Promise<SystemPromptEnforcementBinding[]> {
		return this.http.get<SystemPromptEnforcementBinding[]>(
			"/prompts/bind/system-enforcement",
		);
	}

	setSystemEnforcement(
		input: SetSystemPromptEnforcementOptions,
	): Promise<SystemPromptEnforcementResult> {
		return this.http.post<SystemPromptEnforcementResult>(
			"/prompts/bind/system-enforcement",
			input,
			{ retry: { maxRetries: 0 } },
		);
	}

	clearAllOverrides({
		org,
		confirmOrganization,
	}: ClearPromptOverridesOptions): Promise<ClearPromptOverridesResult> {
		return this.http.post<ClearPromptOverridesResult>(
			`/prompts/bind/clear-all${buildQuery({ org })}`,
			{ confirmOrganization },
			// A retry could clear a default set after the first request committed.
			{ retry: { maxRetries: 0 } },
		);
	}

	list(options: ListPromptsOptions = {}): Promise<FabricPrompt[]> {
		const q = buildQuery(options);
		return this.http.get<FabricPrompt[]>(`/prompts${q}`);
	}

	get(
		id: string,
		options: { org?: string; personal?: boolean } = {},
	): Promise<FabricPrompt> {
		const params = new URLSearchParams();
		if (options.org) {
			params.set("org", options.org);
		}
		if (options.personal) {
			params.set("personal", "1");
		}
		const q = params.toString() ? `?${params.toString()}` : "";
		return this.http.get<FabricPrompt>(`/prompts/${id}${q}`);
	}

	async create(options: CreatePromptOptions): Promise<FabricPrompt> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.post<FabricPrompt>(
			`/prompts${qs ? `?${qs}` : ""}`,
			body,
		);
	}

	async update(
		id: string,
		options: UpdatePromptOptions,
	): Promise<FabricPrompt> {
		const { org, personal, ...body } = options;
		const params = new URLSearchParams();
		if (org) {
			params.set("org", org);
		}
		if (personal) {
			params.set("personal", "1");
		}
		const qs = params.toString();
		return this.http.patch<FabricPrompt>(
			`/prompts/${id}${qs ? `?${qs}` : ""}`,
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
