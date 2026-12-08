"use client";

/**
 * What the page under the Fabric Agent shows right now, as text the agent
 * reads with every message ("these items", "the ones without an area").
 *
 * Kept apart from the launch context on purpose: the launch context is taken
 * when the panel opens and stays for the conversation, while a page's view
 * changes with every filter and scroll. A page registers its view here and
 * keeps it current; the panel reads the latest one at send time. A module
 * store rather than the launcher's React context, so a page can register
 * without the provider (tests, surfaces without the panel) and the launcher's
 * own consumers are untouched.
 */
import { useEffect, useState, useSyncExternalStore } from "react";

export interface FabricAgentPageView {
	/** The project the view belongs to; the panel skips it for another one. */
	projectId?: string | null;
	/** Bounded, pre-formatted description of what the user sees. */
	text: string;
}

/** The longest view the panel passes on; pages keep theirs well below. */
const PAGE_VIEW_MAX_CHARS = 6000;

let entries: Array<{ id: string; view: FabricAgentPageView }> = [];
const listeners = new Set<() => void>();

function emit() {
	for (const listener of listeners) {
		listener();
	}
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function current(): FabricAgentPageView | null {
	return entries[entries.length - 1]?.view ?? null;
}

function setView(id: string, view: FabricAgentPageView | null) {
	const others = entries.filter((entry) => entry.id !== id);
	entries = view?.text.trim()
		? [
				...others,
				{
					id,
					view: {
						...view,
						text: view.text.slice(0, PAGE_VIEW_MAX_CHARS),
					},
				},
			]
		: others;
	emit();
}

/** The latest registered page view, or null when the page registered none. */
export function useFabricAgentPageView(): FabricAgentPageView | null {
	return useSyncExternalStore(subscribe, current, () => null);
}

/** Register what this page shows; updates with `view`, removed on unmount. */
export function useRegisterFabricAgentPageView(
	view: FabricAgentPageView | null,
) {
	const [id] = useState(
		() => `fabric-agent-page-view-${Math.random().toString(36).slice(2)}`,
	);
	const projectId = view?.projectId ?? null;
	const text = view?.text ?? "";
	useEffect(() => {
		setView(id, text ? { projectId, text } : null);
	}, [id, projectId, text]);
	useEffect(() => () => setView(id, null), [id]);
}

/** Query parameters that may carry a secret; left out of the page address. */
const SECRET_PARAM = /token|secret|code|key|password|signature|state/i;
/** How long the page must be quiet before the snapshot is taken again. */
const SNAPSHOT_SETTLE_MS = 800;
/** The page text the panel passes on; the rest is counted. */
const PAGE_TEXT_MAX_CHARS = 5000;

/** The address of the page without values that could be secrets. */
function safeAddress(location: Location): string {
	const params = new URLSearchParams(location.search);
	for (const name of [...params.keys()]) {
		if (SECRET_PARAM.test(name)) {
			params.delete(name);
		}
	}
	const query = params.toString();
	return `${location.pathname}${query ? `?${query}` : ""}`;
}

/**
 * Any page, as the user sees it: its title, address and the visible text of
 * its main region. The fallback for every page that registers no view of its
 * own, so the agent knows what is on screen wherever it is opened. Text the
 * user typed into a field is not part of `innerText` and is not sent.
 */
export function snapshotPage(doc: Document = document): string {
	const main =
		doc.querySelector<HTMLElement>("main") ?? doc.body ?? undefined;
	const lines = (main?.innerText ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	let text = "";
	let cut = 0;
	for (const [i, line] of lines.entries()) {
		if (text.length + line.length + 1 > PAGE_TEXT_MAX_CHARS) {
			cut = lines.length - i;
			break;
		}
		text += `${line}\n`;
	}
	return [
		`Page: ${doc.title || "untitled"} (${safeAddress(doc.location)})`,
		"Visible text of the page:",
		text.trimEnd() || "(nothing yet)",
		cut > 0 ? `… and ${cut} more lines not shown` : null,
	]
		.filter(Boolean)
		.join("\n");
}

/**
 * The live snapshot of the page while `active`: taken now, and again once
 * the page has been quiet for a moment after it changes, so the next message
 * carries the page as it is then. Null while inactive.
 */
export function useLivePageSnapshot(active: boolean): string | null {
	const [snapshot, setSnapshot] = useState<string | null>(null);
	useEffect(() => {
		if (!active || typeof document === "undefined") {
			setSnapshot(null);
			return;
		}
		let timer: ReturnType<typeof setTimeout> | undefined;
		const take = () => {
			const next = snapshotPage();
			setSnapshot((previous) => (previous === next ? previous : next));
		};
		take();
		const target = document.querySelector("main") ?? document.body;
		const observer = new MutationObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(take, SNAPSHOT_SETTLE_MS);
		});
		observer.observe(target, {
			childList: true,
			subtree: true,
			characterData: true,
		});
		return () => {
			clearTimeout(timer);
			observer.disconnect();
		};
	}, [active]);
	return snapshot;
}

/**
 * Where the user is in Fabric, named in Fabric's own terms, one line per
 * level: the project, its tab, then the section or item open in it. Each
 * level is registered by the component that knows it, so the address bar
 * (which can lag the tab actually shown) is never the source.
 */
export interface FabricAgentPlace {
	/** 1: project or workspace page, 2: tab, 3: section or item. */
	level: 1 | 2 | 3;
	text: string;
}

let places: Array<{ id: string; place: FabricAgentPlace }> = [];
let locationText: string | null = null;

function updatePlaces(id: string, place: FabricAgentPlace | null): void {
	const others = places.filter((entry) => entry.id !== id);
	places = place?.text.trim() ? [...others, { id, place }] : others;
	const lines = [...places]
		.sort((a, b) => a.place.level - b.place.level)
		.map(({ place: p }) => p.text.trim());
	locationText = lines.length > 0 ? lines.join("\n") : null;
	emit();
}

/** Where the user is, as the open page's components registered it. */
export function useFabricAgentLocation(): string | null {
	return useSyncExternalStore(
		subscribe,
		() => locationText,
		() => null,
	);
}

/** Register this component's level of where the user is; removed on unmount. */
export function useRegisterFabricAgentPlace(place: FabricAgentPlace | null) {
	const [id] = useState(
		() => `fabric-agent-place-${Math.random().toString(36).slice(2)}`,
	);
	const level = place?.level ?? 1;
	const text = place?.text ?? "";
	useEffect(() => {
		updatePlaces(id, text ? { level, text } : null);
	}, [id, level, text]);
	useEffect(() => () => updatePlaces(id, null), [id]);
}

/** Test seam: forget every registered view and place. */
export function resetFabricAgentPageViews() {
	entries = [];
	places = [];
	locationText = null;
	emit();
}
