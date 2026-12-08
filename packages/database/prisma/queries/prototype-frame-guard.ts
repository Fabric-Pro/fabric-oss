import {
	frameContentDeclaresRuntimeTools,
	isPrototypeFrame,
	PROTOTYPE_RUNTIME_TOOLS_REFUSAL,
} from "@repo/utils/frame-surfaces";

/** A prototype page was asked to declare Fabric tools; see `isPrototypeFrame`. */
export class PrototypeFrameToolsRefusedError extends Error {
	constructor() {
		super(PROTOTYPE_RUNTIME_TOOLS_REFUSAL);
		this.name = "PrototypeFrameToolsRefusedError";
	}
}

export function assertPrototypeDeclaresNoTools(
	frame: { sourceRunType?: string | null },
	runtimeTools: readonly string[] | undefined,
): void {
	if (isPrototypeFrame(frame) && runtimeTools && runtimeTools.length > 0) {
		throw new PrototypeFrameToolsRefusedError();
	}
}

/** Whether writing `content` to this frame row would give a prototype Fabric tools. */
export function prototypeContentDeclaresTools(
	frame: { sourceRunType?: string | null },
	content: string,
): boolean {
	return isPrototypeFrame(frame) && frameContentDeclaresRuntimeTools(content);
}
