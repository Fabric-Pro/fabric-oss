import { getPrototypeStyleSignals } from "@repo/database";
import {
	type ResolvedPrototypeStyle,
	resolvePrototypeStyleFromSignals,
} from "@repo/temporal/prototype-style";

export interface ProjectPrototypeStyle {
	source: ResolvedPrototypeStyle["source"];
	reason: string;
	defaultedFields: string[];
	/**
	 * Whether starting a run needs the requester to acknowledge that the
	 * project's own style material goes to the organization's AI model: a style
	 * taken from the design document, or a run that will generate the design
	 * document from the project's code first.
	 */
	disclosureRequired: boolean;
	/** A run will generate the project's design document before the page. */
	designDocumentNeeded: boolean;
}

/**
 * The style a prototype of this project would use right now (Fizzy #2611),
 * resolved by the same function the worker runs. Callers check project access
 * first.
 */
export async function resolveProjectPrototypeStyle(
	projectId: string,
): Promise<ProjectPrototypeStyle> {
	const signals = await getPrototypeStyleSignals(projectId);
	const style = resolvePrototypeStyleFromSignals(signals);
	return {
		source: style.source,
		reason: style.reason,
		defaultedFields: style.defaultedFields,
		disclosureRequired:
			style.source === "design-system" || style.designDocumentNeeded,
		designDocumentNeeded: style.designDocumentNeeded,
	};
}
