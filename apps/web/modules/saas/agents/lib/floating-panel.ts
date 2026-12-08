/**
 * Geometry of the Fabric Agent panel's floating layout: a window over the page
 * that the person moves by its header and resizes by its edges, instead of the
 * drawer docked to the right edge behind a dimmed page.
 */

export type AgentPanelLayout = "docked" | "floating";

export type PanelRect = { x: number; y: number; width: number; height: number };

export type Viewport = { width: number; height: number };

/** An edge or corner a resize starts from. */
export type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const MIN_PANEL_WIDTH = 360;
export const MIN_PANEL_HEIGHT = 320;
/** How much of the panel stays on screen, so it can always be dragged back. */
const VISIBLE_MARGIN = 48;
const EDGE_GAP = 16;

/** Where the panel first floats: the right side of the window, most of its height. */
export function defaultFloatingRect(viewport: Viewport): PanelRect {
	const width = Math.min(
		560,
		Math.max(MIN_PANEL_WIDTH, viewport.width - 2 * EDGE_GAP),
	);
	const height = Math.max(
		MIN_PANEL_HEIGHT,
		Math.min(760, viewport.height - 2 * EDGE_GAP),
	);
	return {
		x: Math.max(0, viewport.width - width - EDGE_GAP),
		y: Math.max(0, Math.round((viewport.height - height) / 2)),
		width,
		height,
	};
}

/**
 * Keeps a rect usable in the viewport: never smaller than the minimum or
 * larger than the window, the header never above the top edge, and enough of
 * the panel on screen to grab it again.
 */
export function clampRect(rect: PanelRect, viewport: Viewport): PanelRect {
	const width = Math.min(
		Math.max(rect.width, MIN_PANEL_WIDTH),
		Math.max(MIN_PANEL_WIDTH, viewport.width),
	);
	const height = Math.min(
		Math.max(rect.height, MIN_PANEL_HEIGHT),
		Math.max(MIN_PANEL_HEIGHT, viewport.height),
	);
	const x = Math.min(
		Math.max(rect.x, VISIBLE_MARGIN - width),
		viewport.width - VISIBLE_MARGIN,
	);
	const y = Math.min(Math.max(rect.y, 0), viewport.height - VISIBLE_MARGIN);
	return { x, y, width, height };
}

/**
 * Puts the whole panel inside the viewport, shrinking it only when the window
 * is smaller than the panel. Used where the panel appears (a stored rect from
 * a larger window, the window shrinking), unlike a drag, which may leave part
 * of it off screen.
 */
export function fitRect(rect: PanelRect, viewport: Viewport): PanelRect {
	const { width, height } = clampRect(rect, viewport);
	return {
		x: Math.max(0, Math.min(rect.x, viewport.width - width)),
		y: Math.max(0, Math.min(rect.y, viewport.height - height)),
		width,
		height,
	};
}

export function moveRect(
	start: PanelRect,
	dx: number,
	dy: number,
	viewport: Viewport,
): PanelRect {
	return clampRect({ ...start, x: start.x + dx, y: start.y + dy }, viewport);
}

/**
 * Resizes from an edge or corner. The opposite edge stays where it was, also
 * when the minimum size stops the drag.
 */
export function resizeRect(
	start: PanelRect,
	edge: ResizeEdge,
	dx: number,
	dy: number,
	viewport: Viewport,
): PanelRect {
	// Sizes are fitted before the moved edge is placed, so the clamp below
	// never shifts the edge that should stay put.
	const fitWidth = (w: number) =>
		Math.min(
			Math.max(MIN_PANEL_WIDTH, w),
			Math.max(MIN_PANEL_WIDTH, viewport.width),
		);
	const fitHeight = (h: number) =>
		Math.min(
			Math.max(MIN_PANEL_HEIGHT, h),
			Math.max(MIN_PANEL_HEIGHT, viewport.height),
		);
	let { x, y, width, height } = start;
	if (edge.includes("e")) {
		width = fitWidth(start.width + dx);
	}
	if (edge.includes("s")) {
		height = fitHeight(start.height + dy);
	}
	if (edge.includes("w")) {
		width = fitWidth(start.width - dx);
		x = start.x + start.width - width;
	}
	if (edge.includes("n")) {
		const top = Math.max(0, start.y + dy);
		height = fitHeight(start.y + start.height - top);
		y = start.y + start.height - height;
	}
	return clampRect({ x, y, width, height }, viewport);
}

/** A stored rect, or null when what is stored is not one. */
export function parseStoredRect(raw: string | null): PanelRect | null {
	if (!raw) {
		return null;
	}
	try {
		const value = JSON.parse(raw) as Partial<PanelRect> | null;
		const fields = [value?.x, value?.y, value?.width, value?.height];
		return fields.every((n) => typeof n === "number" && Number.isFinite(n))
			? (value as PanelRect)
			: null;
	} catch {
		return null;
	}
}
