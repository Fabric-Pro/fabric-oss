/**
 * Search coverage drift guard: everything a person can navigate to must be
 * findable from Search Fabric. Pages and settings come from the Get Started
 * registry (kept in step with the product by its own drift test), project
 * pages from the server's list, settings sections from their config. A new
 * tab, page or section that one of those misses fails here, not in a demo.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	PROJECT_SETTINGS_CARD_ANCHORS,
	PROJECT_SETTINGS_KEYWORD_ANCHORS,
	PROJECT_SETTINGS_SECTIONS,
} from "@repo/config/project-settings";
import {
	GET_STARTED_GROUPS,
	type GsRuntimeGates,
} from "@saas/get-started/lib/get-started-registry";
import { tabs as PROJECT_TABS } from "@saas/projects/lib/project-tabs";
import { describe, expect, it } from "vitest";
import { registrySearchDestinations } from "../registry-search";
import {
	findSearchDestinations,
	projectSearchDestinations,
} from "../search-destination";

const ALL_ON: GsRuntimeGates = {
	publishingSuite: true,
	todoList: true,
	glossyEdition: true,
	proposalArtifact: true,
	parlumeMeetings: true,
	credentialManager: true,
	reportSuite: false,
	cloudDriveFolders: true,
};

function registryFor(isOrgContext: boolean, gates = ALL_ON) {
	return registrySearchDestinations({
		basePath: "/app/example",
		gates,
		isAdmin: true,
		isOrgContext,
	});
}

/** Project pages the server lists for search, read from its source. */
function serverSearchableTabs(): string[] {
	const source = readFileSync(
		resolve(
			__dirname,
			"../../../../../../../../packages/api/modules/projects/procedures/search-destinations.ts",
		),
		"utf8",
	);
	const list = /const SEARCHABLE_TABS = \[([\s\S]*?)\] as const;/.exec(
		source,
	)?.[1];
	if (!list) {
		throw new Error("SEARCHABLE_TABS not found in search-destinations.ts");
	}
	return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

/** Tabs search leaves out on purpose, each with its reason. */
const UNSEARCHABLE_TABS: Record<string, string> = {
	outcomes: "exists only for some engagement profiles, not resolved there",
};

describe("search coverage", () => {
	it("lists every project tab on the server, or names why not", () => {
		const searchable = serverSearchableTabs();
		for (const { id } of PROJECT_TABS) {
			if (!(id in UNSEARCHABLE_TABS)) {
				expect(searchable, `project tab "${id}"`).toContain(id);
			}
		}
	});

	it("describes every searchable project tab from the registry", () => {
		const { projectTabs } = registryFor(true);
		for (const id of serverSearchableTabs()) {
			// Flag-gated tabs (Atlas, Testing) are off in this build's env;
			// the registry gates them the same way the tab bar does.
			const words = projectTabs.get(id);
			if (id === "atlas" || id === "test-cases") {
				continue;
			}
			expect(words?.description, `project tab "${id}"`).toBeTruthy();
		}
	});

	// Unscoped search lists every project's pages and settings, and the
	// recent projects' own groups, from this one function: a page or
	// section it drops is missing in both.
	it("finds every project page and settings section by its own name", () => {
		const searchable = serverSearchableTabs();
		const labels = new Map<string, string>(
			PROJECT_TABS.map(({ id, label }) => [id, label]),
		);
		const { pages, settings } = projectSearchDestinations(
			[
				{
					id: "example",
					name: "Example project",
					tabs: searchable,
					settingsSections: PROJECT_SETTINGS_SECTIONS,
				},
			],
			{
				basePath: "/app/example",
				tabLabel: (tabId) => {
					const label = labels.get(tabId);
					return label ? { title: label } : null;
				},
			},
		);
		for (const tabId of searchable) {
			const label = labels.get(tabId);
			expect(label, `project tab "${tabId}"`).toBeTruthy();
			expect(
				findSearchDestinations(pages, label as string).map(
					({ href }) => href,
				),
				`project tab "${tabId}"`,
			).toContain(`/app/example/projects/example?tab=${tabId}`);
		}
		for (const section of PROJECT_SETTINGS_SECTIONS) {
			expect(
				findSearchDestinations(settings, section.label).map(
					({ href }) => href,
				),
				`settings section "${section.id}"`,
			).toContain(
				`/app/example/projects/example?tab=settings&settingsTab=${section.id}`,
			);
		}
	});

	it("gives every project settings section keywords for what it holds", () => {
		for (const section of PROJECT_SETTINGS_SECTIONS) {
			expect(section.keywords.length, section.id).toBeGreaterThan(0);
		}
	});

	it("turns every registry page and settings page into a destination", () => {
		const titles = new Set(
			[registryFor(true), registryFor(false)].flatMap(
				({ navigation, settings }) =>
					[...navigation, ...settings].map(({ title }) => title),
			),
		);
		for (const group of GET_STARTED_GROUPS) {
			if (group.context === "project") {
				continue;
			}
			for (const item of group.items) {
				if (item.href && item.enabled !== false && !item.hiddenWhen) {
					expect(titles, `${group.id}/${item.id}`).toContain(
						item.label,
					);
				}
			}
		}
	});

	it("sends every card keyword to a keyword of its own section", () => {
		for (const [sectionId, anchors] of Object.entries(
			PROJECT_SETTINGS_KEYWORD_ANCHORS,
		)) {
			const section = PROJECT_SETTINGS_SECTIONS.find(
				({ id }) => id === sectionId,
			);
			const keywords = section?.keywords
				.split(",")
				.map((keyword) => keyword.trim());
			for (const keyword of Object.keys(anchors ?? {})) {
				expect(keywords, `${sectionId}: "${keyword}"`).toContain(
					keyword,
				);
			}
		}
	});

	it("renders every card anchor on a settings card", () => {
		const dir = resolve(__dirname, "../../../../projects/components");
		const source = readdirSync(dir)
			.filter((name) => name.endsWith(".tsx"))
			.map((name) => readFileSync(join(dir, name), "utf8"))
			.join("\n");
		for (const name of Object.keys(PROJECT_SETTINGS_CARD_ANCHORS)) {
			const used =
				source.includes(`id={PROJECT_SETTINGS_CARD_ANCHORS.${name}}`) ||
				(name === "pmTool" &&
					source.includes("id={PM_SETTINGS_ANCHOR_ID}"));
			expect(used, name).toBe(true);
		}
	});

	it.each([
		["credentials", "/app/example/connections?tab=credentials"],
		["mcp", "/app/example/connections?tab=mcp"],
	])('finds "%s" among the workspace pages', (query, href) => {
		const { navigation } = registryFor(true);
		expect(
			findSearchDestinations(navigation, query).map(
				(entry) => entry.href,
			),
		).toContain(href);
	});

	it("hides a page its organization's flag turns off", () => {
		const { navigation } = registryFor(true, {
			...ALL_ON,
			credentialManager: false,
		});
		expect(navigation.map(({ href }) => href)).not.toContain(
			"/app/example/connections?tab=credentials",
		);
	});
});
