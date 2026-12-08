import type { FabricHttpClient } from "../client.js";
import type { FabricPrototypeRun, FabricPrototypeRunStart } from "../types.js";

export interface GeneratePrototypeInput {
	/** The feature to prototype. */
	storyId: string;
	/** Optional direction for the page, up to 2,000 characters. */
	idea?: string;
	/**
	 * Whether the project's own style material (its design document, or code
	 * excerpts the design document is generated from) may be sent to the
	 * organization's AI model. Required: when the project's style needs it,
	 * `false` is refused.
	 */
	acknowledgeStyleDisclosure: boolean;
}

export class PrototypesResource {
	constructor(private readonly http: FabricHttpClient) {}

	/** Starts a background run; poll {@link getRun} until it finishes. */
	generate(
		projectId: string,
		input: GeneratePrototypeInput,
	): Promise<FabricPrototypeRunStart> {
		return this.http.post<FabricPrototypeRunStart>(
			`/projects/${encodeURIComponent(projectId)}/prototypes`,
			input,
		);
	}

	getRun(projectId: string, runId: string): Promise<FabricPrototypeRun> {
		return this.http.get<FabricPrototypeRun>(
			`/projects/${encodeURIComponent(projectId)}/prototypes/runs/${encodeURIComponent(runId)}`,
		);
	}
}
