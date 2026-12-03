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

export function recordRecentLocation(userId: string, href: string) {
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
