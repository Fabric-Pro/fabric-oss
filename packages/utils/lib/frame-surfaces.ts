/**
 * The surfaces a frame can belong to. Pure and free of `zod`, so the database
 * queries, the workflow-builder preset and workflow-bundle code all read the
 * same list.
 */
export const FRAME_SURFACES = ["artifact", "workspace"] as const;
export type FrameSurface = (typeof FRAME_SURFACES)[number];

/**
 * The `sourceRunType` the Publish Frame workflow step stamps on the frames it
 * writes. Those runs write a page with nobody watching: they read private data
 * beside data nobody vetted, and a script one was talked into writing would run
 * in front of whoever opens the page next. So such a page is drawn with every
 * script removed, and so is any copy of it, whoever makes the copy.
 */
export const UNATTENDED_FRAME_SOURCE_RUN_TYPE = "workflow";

export function isUnattendedFrame(frame: {
	sourceRunType?: string | null;
}): boolean {
	return frame.sourceRunType === UNATTENDED_FRAME_SOURCE_RUN_TYPE;
}

/**
 * The `sourceRunType` the prototype workflow stamps on the pages it writes
 * (Fizzy #2611). A prototype runs on sample data only: it is drawn with scripts
 * on but no Fabric runtime, and it may never declare tools that would let its
 * script read or write real data as whoever opens it.
 */
export const PROTOTYPE_FRAME_SOURCE_RUN_TYPE = "prototype";

/** Where a prototype's look came from, recorded on the page as `metadata.styleSource`. */
export const PROTOTYPE_STYLE_SOURCES = [
	"fabric-kit",
	"design-system",
	"default",
] as const;
export type PrototypeStyleSource = (typeof PROTOTYPE_STYLE_SOURCES)[number];

export const PROTOTYPE_RUNTIME_TOOLS_REFUSAL =
	"A prototype page runs on sample data only and cannot call Fabric tools; runtimeTools must stay empty.";

export function isPrototypeFrame(frame: {
	sourceRunType?: string | null;
}): boolean {
	return frame.sourceRunType === PROTOTYPE_FRAME_SOURCE_RUN_TYPE;
}

/** Whether a serialized frame document declares any `metadata.runtime.tools`. Unparseable content declares none. */
export function frameContentDeclaresRuntimeTools(content: string): boolean {
	try {
		const tools = JSON.parse(content)?.metadata?.runtime?.tools;
		return Array.isArray(tools) && tools.length > 0;
	} catch {
		return false;
	}
}
