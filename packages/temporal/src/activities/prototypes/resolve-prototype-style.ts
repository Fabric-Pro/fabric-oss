import {
	getPrototypeStyleSignals,
	recordPrototypeRunStyle,
} from "@repo/database";
import {
	type ResolvedPrototypeStyle,
	resolvePrototypeStyleFromSignals,
} from "../../lib/prototype/style-resolver";
import { loadPrototypeRunAccess } from "./run-access";

export interface ResolvePrototypeStyleInput {
	runId: string;
	/** Set after the run tried to generate its design document and could not. */
	designDocumentFailed?: boolean;
}

const DESIGN_DOCUMENT_FAILED_REASON =
	"The design document could not be generated, so the default style is used";

/**
 * Resolves the style for a run's project and records the verdict on the run
 * (Fizzy #2611). Placement is re-checked from the run row before anything of
 * the project is read.
 */
export async function resolvePrototypeStyle(
	input: ResolvePrototypeStyleInput,
): Promise<ResolvedPrototypeStyle> {
	const access = await loadPrototypeRunAccess(input.runId);
	const signals = await getPrototypeStyleSignals(access.projectId);
	const resolved = resolvePrototypeStyleFromSignals(signals);
	const style =
		input.designDocumentFailed && resolved.source === "default"
			? {
					...resolved,
					reason: DESIGN_DOCUMENT_FAILED_REASON,
					designDocumentNeeded: false,
				}
			: resolved;

	await recordPrototypeRunStyle({
		runId: input.runId,
		styleSource: style.source,
		styleReason: style.reason,
		defaultedFields: style.defaultedFields,
		designDocumentId:
			style.source === "design-system" && signals.designDoc
				? signals.designDoc.id
				: null,
	});

	return style;
}
