import {
	PROJECT_SETTINGS_SECTIONS,
	type SettingsTab,
} from "@repo/config/project-settings";
import { Permissions } from "@repo/permissions";

const searchDescriptions: Partial<Record<SettingsTab, string>> = {
	general:
		"Set the project name, project phase, retention period for removed attachments, or recipient branding.",
	members: "Project members",
	"agent-runtime": "Project execution defaults",
};

/**
 * What the AI assistant section adds while the Overview refresh is on for the
 * project's organization: the card that sets the default refresh mode is
 * mounted there only then (Fizzy #2188).
 */
const OVERVIEW_REFRESH_MODE_DESCRIPTION = "Overview refresh mode";
const OVERVIEW_REFRESH_MODE_KEYWORDS =
	"Overview refresh mode, default refresh mode, Determine from Context, Recommend To Be, Do Both";

/**
 * The settings sections a caller with these project permissions can open,
 * with what each holds. Shared by the settings search and global search.
 */
export function searchableSettingsSections(
	permissions: readonly string[],
	gates: {
		publishingEnabled: boolean;
		qaEnabled: boolean;
		overviewRefreshEnabled: boolean;
	},
) {
	const { publishingEnabled, qaEnabled, overviewRefreshEnabled } = gates;
	return PROJECT_SETTINGS_SECTIONS.filter((section) => {
		switch (section.id) {
			case "danger":
				return false;
			case "environments":
			case "testing":
				return qaEnabled;
			case "publishing":
				return publishingEnabled;
			case "time-tracking":
				return true;
			case "members":
				return permissions.includes(Permissions.PROJECT_MEMBERS_READ);
			case "general":
			case "engagement":
			case "ai-assistant":
			case "navigation":
			case "knowledge":
			case "development":
			case "project-management":
			case "connections":
			case "agent-runtime":
			case "retrieval":
			case "newsletter":
				return true;
			default:
				return section satisfies never;
		}
	}).map((section) => {
		const description =
			searchDescriptions[section.id] ?? section.description;
		const namesRefreshMode =
			section.id === "ai-assistant" && overviewRefreshEnabled;
		return {
			id: section.id,
			label: section.label,
			description: namesRefreshMode
				? `${description}, ${OVERVIEW_REFRESH_MODE_DESCRIPTION}`
				: description,
			keywords: namesRefreshMode
				? `${section.keywords}, ${OVERVIEW_REFRESH_MODE_KEYWORDS}`
				: section.keywords,
		};
	});
}

/** Whether Testing and Environments are offered on this deployment. */
export function qaSettingsEnabled(): boolean {
	return process.env.NEXT_PUBLIC_FABRIC_FEATURE_TEST_CASES === "true";
}
