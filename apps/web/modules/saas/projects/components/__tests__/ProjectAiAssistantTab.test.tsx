/**
 * Settings ▸ AI assistant shows the default Overview refresh mode only while
 * the stateful Overview is on for the project's organization (Fizzy #2188):
 * `projects.get` reports it as `overviewRefreshEnabled`, and a project with
 * the flag off sees the tab as before.
 *
 * Every card is stubbed: this pins the gate, not what the cards do.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		basePath: "/app/example-org",
	}),
}));

vi.mock("../ProjectOverviewRefreshModeSettings", () => ({
	ProjectOverviewRefreshModeSettings: ({
		projectId,
	}: {
		projectId: string;
	}) => <div data-testid="overview-refresh-mode-setting">{projectId}</div>,
}));

// Everything else on the tab, rendered as nothing.
vi.mock("../ProjectReadOnlyModeSettings", () => ({
	ProjectReadOnlyModeSettings: () => null,
}));
vi.mock("../ProjectAiAssistantSettings", () => ({
	ProjectAiAssistantSettings: () => null,
}));
vi.mock("../ProjectPromptDefaultsSettings", () => ({
	ProjectPromptDefaultsSettings: () => null,
}));

import { ProjectAiAssistantTab } from "../ProjectAiAssistantTab";

const PROJECT_ID = "project-example-1";

function renderTab(overviewRefreshEnabled: boolean | undefined) {
	return render(
		<ProjectAiAssistantTab
			project={{
				id: PROJECT_ID,
				organizationId: "org_1",
				...(overviewRefreshEnabled === undefined
					? {}
					: { overviewRefreshEnabled }),
			}}
			canEdit
		/>,
	);
}

describe("ProjectAiAssistantTab — Overview refresh mode gate (Fizzy #2188)", () => {
	it("shows the refresh mode setting while the Overview refresh is on", () => {
		renderTab(true);

		expect(
			screen.getByTestId("overview-refresh-mode-setting"),
		).toHaveTextContent(PROJECT_ID);
	});

	it.each([
		["off", false],
		["not reported", undefined],
	] as const)(
		"shows no refresh mode setting while the Overview refresh is %s",
		(_, enabled) => {
			renderTab(enabled);

			expect(
				screen.queryByTestId("overview-refresh-mode-setting"),
			).not.toBeInTheDocument();
		},
	);
});
