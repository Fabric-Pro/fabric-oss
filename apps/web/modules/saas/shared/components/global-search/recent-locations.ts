import { READINESS_ACTION_PARAMS } from "@saas/projects/lib/readiness-actions";
import { ROADMAP_AI_SEARCH_PARAM } from "@saas/projects/lib/stories/routes";

const MAX_STORED = 20;

function storageKey(userId: string) {
	return `fabric.globalSearch.recent.${userId}`;
}

/** Most recent first; hrefs only, so titles and access come from live data. */
export function readRecentLocations(userId: string): string[] {
	try {
		const stored = JSON.parse(
			window.localStorage.getItem(storageKey(userId)) ?? "[]",
		);
		return Array.isArray(stored)
			? stored.filter((href) => typeof href === "string")
			: [];
	} catch {
		return [];
	}
}

/** Instructions a link carries once, to the page it opens. */
const ONE_TIME_PARAMS = [ROADMAP_AI_SEARCH_PARAM, ...READINESS_ACTION_PARAMS];

/**
 * A visit, without the one-time instruction it may carry: reopening a recent
 * page must not ask its AI search the same question again, or open the
 * editor a checklist action opened.
 */
function visitedLocation(href: string) {
	const [path, query] = href.split("?");
	const params = new URLSearchParams(query);
	if (!ONE_TIME_PARAMS.some((param) => params.has(param))) {
		return href;
	}
	for (const param of ONE_TIME_PARAMS) {
		params.delete(param);
	}
	const rest = params.toString();
	return rest ? `${path}?${rest}` : (path ?? href);
}

export function recordRecentLocation(userId: string, visitedHref: string) {
	const href = visitedLocation(visitedHref);
	const recent = [
		href,
		...readRecentLocations(userId).filter((stored) => stored !== href),
	].slice(0, MAX_STORED);
	try {
		window.localStorage.setItem(storageKey(userId), JSON.stringify(recent));
	} catch {
		// Storage can be full or disabled; recents are a convenience.
	}
}
