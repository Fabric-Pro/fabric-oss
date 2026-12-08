import { isPrototypeFrame } from "@repo/utils/frame-surfaces";

/** What the viewer needs to know about a prototype page; absent for any other page. */
export interface PrototypeView {
	styleSource?: string | null;
}

export function prototypeViewOf(frame: {
	sourceRunType?: string | null;
	styleSource?: string | null;
}): PrototypeView | undefined {
	return isPrototypeFrame(frame)
		? { styleSource: frame.styleSource ?? null }
		: undefined;
}

/**
 * The line every viewer of a prototype sees, by where its look came from. A
 * copy of a prototype carries no style source, so it gets the generic line.
 */
export function prototypeDisclaimer(view: PrototypeView): string {
	switch (view.styleSource) {
		case "fabric-kit":
			return "Prototype · sample data";
		case "design-system":
			return "Prototype · sample data · style from the project's design system";
		case "default":
			return "Prototype · sample data · default style, not your product's look";
		default:
			return "Prototype · sample data · style may not match your product";
	}
}
