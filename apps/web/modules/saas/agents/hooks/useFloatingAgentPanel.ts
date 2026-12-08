"use client";

import {
	type AgentPanelLayout,
	defaultFloatingRect,
	fitRect,
	moveRect,
	type PanelRect,
	parseStoredRect,
	type ResizeEdge,
	resizeRect,
	type Viewport,
} from "@saas/agents/lib/floating-panel";
import {
	type PointerEvent as ReactPointerEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";

const AGENT_PANEL_LAYOUT_KEY = "fabric-agent-panel-layout";
const AGENT_PANEL_RECT_KEY = "fabric-agent-panel-rect";

function viewport(): Viewport {
	return { width: window.innerWidth, height: window.innerHeight };
}

function readLayout(): AgentPanelLayout {
	if (typeof window === "undefined") {
		return "docked";
	}
	try {
		return window.localStorage.getItem(AGENT_PANEL_LAYOUT_KEY) ===
			"floating"
			? "floating"
			: "docked";
	} catch {
		return "docked";
	}
}

function readRect(): PanelRect | null {
	if (typeof window === "undefined") {
		return null;
	}
	try {
		const stored = parseStoredRect(
			window.localStorage.getItem(AGENT_PANEL_RECT_KEY),
		);
		return stored ? fitRect(stored, viewport()) : null;
	} catch {
		return null;
	}
}

function store(key: string, value: string) {
	try {
		window.localStorage.setItem(key, value);
	} catch {
		// Storage can be full or blocked; the layout then lasts for this visit.
	}
}

/** Controls a press on the header starts no drag from. */
const NO_DRAG_SELECTOR =
	"button, a, input, textarea, select, label, [role='button'], [role='switch'], [role='tab'], [contenteditable='true'], [data-no-drag]";

/**
 * The Fabric Agent panel's layout: docked to the right edge, or floating over
 * the page where the person moves it by its header and resizes it by its
 * edges. The choice, position and size are remembered on this device.
 */
export function useFloatingAgentPanel() {
	const [layout, setLayoutState] = useState<AgentPanelLayout>(readLayout);
	const [rect, setRect] = useState<PanelRect | null>(readRect);
	const [interacting, setInteracting] = useState(false);
	const rectRef = useRef(rect);
	rectRef.current = rect;

	const setLayout = useCallback((next: AgentPanelLayout) => {
		setLayoutState(next);
		store(AGENT_PANEL_LAYOUT_KEY, next);
		if (next === "floating" && !rectRef.current) {
			setRect(defaultFloatingRect(viewport()));
		}
	}, []);

	// A floating panel opened before any rect was stored starts at the default.
	useEffect(() => {
		if (layout === "floating" && !rect) {
			setRect(defaultFloatingRect(viewport()));
		}
	}, [layout, rect]);

	// The window shrinking must not leave the panel out of reach.
	useEffect(() => {
		if (layout !== "floating") {
			return;
		}
		const onResize = () =>
			setRect((current) =>
				current ? fitRect(current, viewport()) : current,
			);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, [layout]);

	const track = useCallback(
		(
			event: ReactPointerEvent<HTMLElement>,
			next: (start: PanelRect, dx: number, dy: number) => PanelRect,
		) => {
			const start = rectRef.current;
			if (!start || event.button !== 0) {
				return;
			}
			event.preventDefault();
			const originX = event.clientX;
			const originY = event.clientY;
			setInteracting(true);
			// The last rect is kept here, not read from state: the release can
			// come before React renders the last move.
			let latest = start;
			const onMove = (move: PointerEvent) => {
				latest = next(
					start,
					move.clientX - originX,
					move.clientY - originY,
				);
				setRect(latest);
			};
			const onUp = () => {
				window.removeEventListener("pointermove", onMove);
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onUp);
				setInteracting(false);
				store(AGENT_PANEL_RECT_KEY, JSON.stringify(latest));
			};
			window.addEventListener("pointermove", onMove);
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onUp);
		},
		[],
	);

	/** Pointer-down on the header: drag the panel, unless a control was pressed. */
	const startDrag = useCallback(
		(event: ReactPointerEvent<HTMLElement>) => {
			if (
				event.target instanceof Element &&
				event.target.closest(NO_DRAG_SELECTOR)
			) {
				return;
			}
			track(event, (start, dx, dy) =>
				moveRect(start, dx, dy, viewport()),
			);
		},
		[track],
	);

	const startResize = useCallback(
		(edge: ResizeEdge) => (event: ReactPointerEvent<HTMLElement>) => {
			event.stopPropagation();
			track(event, (start, dx, dy) =>
				resizeRect(start, edge, dx, dy, viewport()),
			);
		},
		[track],
	);

	return { layout, setLayout, rect, interacting, startDrag, startResize };
}
