import { isFeatureEnabled } from "@repo/database";
import { listSearchableProjects } from "@repo/database/prisma/queries/projects/searchable-projects";
import {
	isProjectTabAllowedByPreferences,
	normalizeProjectTabConfig,
	normalizeProjectTabPrefs,
} from "@repo/database/src/project-tabs";
import {
	hasAllPermissions,
	type Permission,
	Permissions,
} from "@repo/permissions";
import { z } from "zod";
import { INPUT_BOUNDS } from "../../../lib/zod-bounds";
import {
	resolveOrganizationIdForCaller,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { isOverviewRefreshEnabledForOrganization } from "../lib/overview/feature";
import {
	qaSettingsEnabled,
	searchableSettingsSections,
} from "../lib/searchable-settings-sections";

/**
 * Project pages global search offers. "Outcomes" is left out: it exists only
 * for some engagement profiles, which this list does not resolve. Feature
 * flags the browser resolves (Atlas, Testing, Publishing Suite) are applied
 * there, as on the tab bar.
 */
const SEARCHABLE_TABS = [
	"overview",
	"daily-brief",
	"meeting-digest",
	"release-notes",
	"documents",
	"decisions",
	"context",
	"stories",
	"test-cases",
	"publishing-suite",
	"weave",
	"kanban",
	"coding-instructions",
	"agent-activity",
	"diagrams",
	"reports",
	"usage",
	"artifacts",
	"problem-log",
	"atlas",
	"security",
	"settings",
] as const;

/** The roadmap needs work item reads besides the project read. */
const TAB_PERMISSIONS: Partial<
	Record<(typeof SEARCHABLE_TABS)[number], readonly Permission[]>
> = {
	stories: [Permissions.STORY_READ],
	settings: [Permissions.PROJECT_SETTINGS_READ],
};

/**
 * AUTHORIZATION: Verify the caller's organization tie, then list only the
 * projects the caller's active grant opens, and in each only the pages and
 * settings sections that grant reaches.
 */
export const listSearchDestinationsProcedure = tenantProtectedProcedure
	.meta({ auditActivity: "never" })
	.route({
		method: "GET",
		path: "/projects/search-destinations",
		tags: ["Projects"],
		summary: "List the project pages and settings global search can open",
	})
	.input(
		z.object({
			organizationId: z.string().min(1).max(INPUT_BOUNDS.name).nullable(),
		}),
	)
	.handler(async ({ input, context }) => {
		if (input.organizationId === null) {
			return { projects: [] };
		}
		const organizationId = await resolveOrganizationIdForCaller(
			input.organizationId,
			context.session,
			context.user.id,
		);
		if (!organizationId) {
			return { projects: [] };
		}
		// Every listed project belongs to this organization, so its flags are
		// the projects' own.
		const [projects, publishingEnabled, overviewRefreshEnabled] =
			await Promise.all([
				listSearchableProjects({
					organizationId,
					userId: context.user.id,
				}),
				isFeatureEnabled("PUBLISHING_SUITE", organizationId),
				isOverviewRefreshEnabledForOrganization(organizationId),
			]);
		const qaEnabled = qaSettingsEnabled();
		return {
			projects: projects.map((project) => {
				const config = normalizeProjectTabConfig(
					project.projectTabConfig,
				);
				const prefs = normalizeProjectTabPrefs(project.projectTabPrefs);
				const tabs = SEARCHABLE_TABS.filter(
					(tab) =>
						hasAllPermissions(
							project.permissions,
							TAB_PERMISSIONS[tab] ?? [],
						) &&
						isProjectTabAllowedByPreferences(tab, config, prefs),
				);
				const settingsSections = tabs.includes("settings")
					? searchableSettingsSections(project.permissions, {
							publishingEnabled,
							qaEnabled,
							overviewRefreshEnabled,
						})
					: [];
				return {
					id: project.id,
					name: project.name,
					tabs,
					settingsSections,
				};
			}),
		};
	});
