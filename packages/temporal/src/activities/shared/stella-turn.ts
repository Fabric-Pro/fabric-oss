import { isInlineDiagramRequest } from "../../workflows/orchestrator/diagram-rendering";
import {
	researchOpening,
	stellaGrounding,
	stellaVisuals,
} from "./stella-grounding";

// One decision for the planner, intent detector and both chat transports.
// A description of a dashboard, a deck of cards or presentation skills
// should not create a separate artifact.
export function requestedArtifact(message: string) {
	if (isInlineDiagramRequest(message)) {
		return null;
	}
	const request = message.trim().toLowerCase();
	if (
		/^(?:what|how|why|when|where|explain|describe|compare|define)\b|\b(?:do not|don't|don’t|never|avoid)\b|\bwithout (?:a |an |any )?(?:creating|making|building|frame|dashboard|slides?|presentation|deck)\b/.test(
			request,
		)
	) {
		return null;
	}
	// Match the object being requested. "Draft a PRD for a dashboard"
	// asks for a document, even though it names an artifact.
	const action =
		/^(?:(?:can|could|would|will) you )?(?:please )?(?:(?:create|generate|build|design|produce|draft|make|prepare|put together|give)(?: me)?|turn .{1,100} into)\s+/.exec(
			request,
		);
	const target = request
		.slice(action?.[0].length ?? 0)
		.replace(/^(?:an?|the|our|my)\s+/, "");
	if (
		/^(?:slideshow|slide[ -]deck|slides about|deck about|\d+[ -]slide)\b/.test(
			target,
		) ||
		(action &&
			/^(?:(?:new|short|brief|executive|project|sales|pitch) ){0,2}(?:slides|presentation|deck|slide[ -]deck)\b(?! (?:of cards|skills))/.test(
				target,
			))
	) {
		return "slideshow";
	}
	if (
		/^(?:interactive (?:frame|dashboard|graph|chart|visualization)|fabric frame|wireframe|dashboard frame)\b/.test(
			target,
		) ||
		(action &&
			/^(?:(?:new|simple|interactive|project|team|sales|metrics|status|html) ){0,3}(?:frame|dashboard|visualization)\b/.test(
				target,
			))
	) {
		return "frame";
	}
	return null;
}

export const artifactTools = {
	frame: "fabric_create_frame",
	slideshow: "fabric_create_slideshow",
} as const;

export function planStellaTurn(input: {
	question: string;
	// The host supplies only actual internal readers. A connector with a
	// matching name must never be promoted into an automatic opening call.
	readers: Record<string, unknown>;
	tools: Record<string, unknown>;
	hasHistory: boolean;
	hasEvidence: boolean;
	visuals: "inline" | "interactive" | "off";
}) {
	const artifact = requestedArtifact(input.question);
	const frameTool = artifact ? artifactTools[artifact] : undefined;
	const reader = researchOpening(input.question, input.readers);
	const openingReader =
		reader &&
		Object.hasOwn(input.tools, reader) &&
		input.tools[reader] === input.readers[reader]
			? reader
			: undefined;
	const grounding = stellaGrounding(
		input.tools,
		input.hasHistory,
		input.hasEvidence,
	);
	const visual =
		!artifact && input.visuals !== "off"
			? stellaVisuals(input.question, input.visuals === "interactive")
			: "";
	return {
		artifact,
		frameTool,
		openingTool: frameTool ?? openingReader,
		guidance: grounding + (visual ? `\n${visual}` : ""),
	};
}
