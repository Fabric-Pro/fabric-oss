// Browser-only test entry. Real components and project styles.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { createRoot } from "react-dom/client";
import { LoopStoryWorkbench } from "../modules/saas/projects/components/coding-runs/LoopStoryWorkbench";
import { ProjectImplementationDefaultsSettings } from "../modules/saas/projects/components/ProjectImplementationDefaultsSettings";

const project = {
	id: "project",
	organizationId: "org",
	repositoryOwner: "example",
	repositoryName: "stock",
	defaultBranch: "main",
};
if (location.hash === "#settings") {
	localStorage.setItem(
		"fabric-project-delegation-prefs-project",
		JSON.stringify({ preferredServerId: "runner" }),
	);
}
createRoot(document.getElementById("app")).render(
	<QueryClientProvider client={new QueryClient()}>
		{location.hash === "#settings" ? (
			<ProjectImplementationDefaultsSettings project={project} />
		) : (
			<LoopStoryWorkbench
				stories={[
					{
						identifier: "#1",
						id: "story",
						title: new URLSearchParams(location.search).has(
							"longTitle",
						)
							? "Show the stock shortfall before promising an order for branch pickup"
							: "Show stock shortfalls before promising a pickup",
					},
				]}
				projectId="project"
				organizationId="org"
				loopStory="story"
				loopRun="first"
				onSession={() => {}}
				onSelect={() => {}}
			/>
		)}
	</QueryClientProvider>,
);
