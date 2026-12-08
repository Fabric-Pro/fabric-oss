import {
	GET_STARTED_GROUPS,
	type GsItem,
	type GsRuntimeGates,
	isGsEntryEnabled,
	pageComponentsFor,
	pageForTab,
} from "@saas/get-started/lib/get-started-registry";
import type { SearchDestination } from "./search-destination";

/**
 * Global search reads its pages and settings from the Get Started registry,
 * the one list CI already keeps in step with the sidebar, the project tabs
 * and the settings pages. A destination added there is searchable without
 * touching search: by its label, its description, and the titles of the
 * components its page tour walks through.
 */

export type RegistryViewer = {
	basePath: string;
	gates: GsRuntimeGates;
	isAdmin: boolean;
	isOrgContext: boolean;
};

/** Same visibility rules as the Get Started drawer. */
function isOffered(item: GsItem, viewer: RegistryViewer): boolean {
	if (!isGsEntryEnabled(item, viewer.gates)) {
		return false;
	}
	if (item.requiresRole === "admin" && !viewer.isAdmin) {
		return false;
	}
	if (item.scope === "personal" && viewer.isOrgContext) {
		return false;
	}
	if (item.scope === "org" && !viewer.isOrgContext) {
		return false;
	}
	return true;
}

/** The titles of the components a page's tour walks through, as keywords. */
function pageKeywords(pageId: string, gates: GsRuntimeGates) {
	const page = pageForTab(pageId, gates);
	if (!page) {
		return undefined;
	}
	const titles = pageComponentsFor(page, gates).map(({ title }) => title);
	return titles.length > 0 ? titles.join(", ") : undefined;
}

export type ProjectTabSearchText = { description: string; keywords?: string };

/**
 * Workspace pages and settings pages to search, and the words that describe
 * each project tab, keyed by tab id, for the per-project destinations.
 */
export function registrySearchDestinations(viewer: RegistryViewer): {
	navigation: SearchDestination[];
	settings: SearchDestination[];
	projectTabs: Map<string, ProjectTabSearchText>;
} {
	const navigation: SearchDestination[] = [];
	const settings: SearchDestination[] = [];
	const projectTabs = new Map<string, ProjectTabSearchText>();
	for (const group of GET_STARTED_GROUPS) {
		for (const item of group.items) {
			if (!isOffered(item, viewer)) {
				continue;
			}
			if (group.context === "project") {
				if (item.projectTab) {
					projectTabs.set(item.projectTab, {
						description: item.description,
						keywords: pageKeywords(item.projectTab, viewer.gates),
					});
				}
				continue;
			}
			if (!item.href) {
				continue;
			}
			const destination: SearchDestination = {
				title: item.label,
				href: item.href({ basePath: viewer.basePath }),
				description: item.description,
				keywords: pageKeywords(item.id, viewer.gates),
			};
			if (group.context === "settings") {
				settings.push({
					...destination,
					scope:
						item.scope === "org"
							? "organization"
							: item.scope === "personal"
								? "account"
								: undefined,
				});
			} else {
				navigation.push(destination);
			}
		}
	}
	return { navigation, settings, projectTabs };
}

/**
 * Adds registry destinations to the ones the shell supplies. One the shell
 * already lists (same href) keeps its title and scope and gains the registry's
 * words, so a page is never listed twice.
 */
export function mergeDestinations(
	supplied: readonly SearchDestination[],
	registry: readonly SearchDestination[],
): SearchDestination[] {
	const byHref = new Map(registry.map((entry) => [entry.href, entry]));
	const merged = supplied.map((entry) => {
		const extra = byHref.get(entry.href);
		if (!extra) {
			return entry;
		}
		byHref.delete(entry.href);
		return {
			...entry,
			description: [entry.description, extra.description]
				.filter(Boolean)
				.join(" "),
			keywords: entry.keywords ?? extra.keywords,
		};
	});
	return [...merged, ...byHref.values()];
}
