import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { UserStory } from "../../../lib/stories/types";
import { StartWorkButton } from "../StartWorkButton";

const servers = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		codingRuns: { remoteServers: { list: servers.list } },
		projects: {
			stories: {
				readiness: vi.fn(() => new Promise(() => undefined)),
			},
		},
	},
}));

vi.mock("@saas/weave/components", () => ({
	ExecuteWithWeaveButton: () => null,
}));

vi.mock("../../coding-runs/StartImplementationSessionButton", () => ({
	StartImplementationSessionButton: () => null,
}));

const story = {
	id: "story_1",
	identifier: "US-1",
	title: "User registration",
	description: "Allow users to sign up",
	acceptanceCriteria: "- account created",
	tasks: [
		{
			id: "task_1",
			identifier: "TASK-1",
			title: "Build form",
			isCompleted: false,
			order: 0,
			latestCodingRun: null,
		},
	],
} as unknown as UserStory;

function renderStartWorkButton(canEdit?: boolean, canExecuteAgents = false) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});

	return render(
		<QueryClientProvider client={client}>
			<StartWorkButton
				projectId="project_1"
				storyId="story_1"
				story={story}
				canEdit={canEdit}
				canExecuteAgents={canExecuteAgents}
				repositoryOwner="acme"
				repositoryName="fabric"
			/>
		</QueryClientProvider>,
	);
}

describe("StartWorkButton", () => {
	it("is disabled for a member who cannot change the work item", () => {
		renderStartWorkButton(false);

		expect(
			screen.getByRole("button", { name: /Start work/i }),
		).toBeDisabled();
	});

	it("is enabled for a member who can change the work item", () => {
		renderStartWorkButton(true);

		expect(
			screen.getByRole("button", { name: /Start work/i }),
		).toBeEnabled();
	});

	it("shows Fabric Agents Remote Server and Fabric Agents Desktop options with clear descriptions", async () => {
		const user = userEvent.setup();
		renderStartWorkButton();

		await user.click(screen.getByRole("button", { name: /Start work/i }));

		expect(screen.getByText(/Plan with Weave/i)).toBeInTheDocument();
		expect(
			screen.getByText(/^Fabric Agents Remote Server$/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(/Fabric Agents Desktop & Subscription CLI/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(/isolated git worktree on Fabric Agents/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				/Personal or Organization Fabric Agents Remote Server/i,
			),
		).toBeInTheDocument();
		expect(
			screen.getByText(/Powered by Fabric Agents Desktop/i),
		).toBeInTheDocument();
		expect(screen.queryByText(/Fabric Kanban/i)).not.toBeInTheDocument();
	});

	it("offers the Fabric Loop, not the bridge or Desktop, where only the Loop runs work", async () => {
		servers.list.mockResolvedValue({
			enabled: true,
			bridgeEnabled: false,
			loopEnabled: true,
			hasDefaultServer: false,
			servers: [],
		});
		const user = userEvent.setup();
		renderStartWorkButton(true, true);
		await waitFor(() => expect(servers.list).toHaveBeenCalled());
		await user.click(screen.getByRole("button", { name: /Start work/i }));

		expect(await screen.findByText(/^Fabric Loop$/)).toBeInTheDocument();
		expect(
			screen.getByText(/plans, builds, checks and reviews/i),
		).toBeInTheDocument();
		expect(
			screen.queryByText(/^Fabric Agents Remote Server$/i),
		).not.toBeInTheDocument();
		expect(
			screen.queryByText(/Fabric Agents Desktop & Subscription CLI/i),
		).not.toBeInTheDocument();
	});

	it("keeps the bridge and Desktop when the bridge runs work too", async () => {
		servers.list.mockResolvedValue({
			enabled: true,
			bridgeEnabled: true,
			loopEnabled: true,
			hasDefaultServer: false,
			servers: [],
		});
		const user = userEvent.setup();
		renderStartWorkButton(true, true);
		await waitFor(() => expect(servers.list).toHaveBeenCalled());
		await user.click(screen.getByRole("button", { name: /Start work/i }));

		expect(
			await screen.findByText(/^Fabric Agents Remote Server$/i),
		).toBeInTheDocument();
		expect(
			screen.getByText(/Fabric Agents Desktop & Subscription CLI/i),
		).toBeInTheDocument();
	});
});
