/**
 * Names a place in Fabric in Fabric's own words, for the Fabric Agent: the
 * label and purpose the Get Started registry gives each page and project tab,
 * and the settings sections' own descriptions. The registry is the list CI
 * keeps in step with the product, so a new page is named here without a
 * change in this file.
 */
import { PROJECT_SETTINGS_SECTIONS } from "@repo/config/project-settings";
import { GET_STARTED_GROUPS } from "@saas/get-started/lib/get-started-registry";

/** "Tab: Roadmap — Track features and tasks …", or null for an unknown tab. */
export function projectTabPlace(tabId: string): string | null {
	for (const group of GET_STARTED_GROUPS) {
		if (group.context !== "project") {
			continue;
		}
		const item = group.items.find((entry) => entry.projectTab === tabId);
		if (item) {
			return `Tab: ${item.label} — ${item.description}`;
		}
	}
	return null;
}

/** "Settings section: Project Management — … Holds: …", or null. */
export function settingsSectionPlace(sectionId: string): string | null {
	const section = PROJECT_SETTINGS_SECTIONS.find(
		({ id }) => id === sectionId,
	);
	return section
		? `Settings section: ${section.label} — ${section.description}. Holds: ${section.keywords}.`
		: null;
}

/**
 * The workspace or settings page at this address, for pages that register
 * no place of their own. The page whose link matches the most of the address
 * wins: `/connections?tab=credentials` is Credentials, not Connections.
 */
export function placeFromAddress(
	pathname: string,
	search: string,
	basePath: string,
): string | null {
	const query = new URLSearchParams(search);
	let best: { score: number; text: string } | null = null;
	for (const group of GET_STARTED_GROUPS) {
		if (group.context === "project") {
			continue;
		}
		for (const item of group.items) {
			if (!item.href) {
				continue;
			}
			const href = new URL(
				item.href({ basePath }),
				"http://fabric.local",
			);
			if (href.pathname !== pathname) {
				continue;
			}
			const params = [...href.searchParams.entries()];
			if (params.some(([key, value]) => query.get(key) !== value)) {
				continue;
			}
			const score = params.length;
			if (!best || score > best.score) {
				best = {
					score,
					text: `Fabric page: ${item.label} — ${item.description}`,
				};
			}
		}
	}
	return best?.text ?? null;
}
