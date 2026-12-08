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
 * The settings sections a caller with these project permissions can open,
 * with what each holds. Shared by the settings search and global search.
 */
export function searchableSettingsSections(
	permissions: readonly string[],
	gates: { publishingEnabled: boolean; qaEnabled: boolean },
) {
	const { publishingEnabled, qaEnabled } = gates;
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
	}).map((section) => ({
		id: section.id,
		label: section.label,
		description: searchDescriptions[section.id] ?? section.description,
		keywords: section.keywords,
	}));
}

/** Whether Testing and Environments are offered on this deployment. */
export function qaSettingsEnabled(): boolean {
	return process.env.NEXT_PUBLIC_FABRIC_FEATURE_TEST_CASES === "true";
}
