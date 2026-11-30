import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImplementationCandidatesReview } from "../ImplementationCandidatesReview";

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	dismiss: vi.fn(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			stories: {
				listImplementationCandidates: mocks.list,
				dismissImplementationCandidate: mocks.dismiss,
			},
		},
	},
}));

const candidate = {
	id: "candidate",
	storyId: "story",
	repositoryOwner: "example-org",
	repositoryName: "example-repo",
	integrationBranch: "integration",
	pullRequestNumber: 42,
	pullRequestUrl: "https://github.com/example-org/example-repo/pull/42",
	mergeCommitSha: "a".repeat(40),
	mergedAt: new Date("2026-11-20T00:00:00Z"),
	story: {
		id: "story",
		identifier: "F-001",
		title: "Example feature",
		kind: "FEATURE",
	},
};

beforeEach(() => {
	vi.resetAllMocks();
	mocks.list.mockResolvedValue({ candidates: [candidate] });
	mocks.dismiss.mockResolvedValue({ dismissed: true });
});
afterEach(cleanup);

function show(canUpdateStories = true) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	render(
		<QueryClientProvider client={client}>
			<ImplementationCandidatesReview
				projectId="project"
				organizationId="organization"
				basePath="/app/example-org"
				canUpdateStories={canUpdateStories}
			/>
		</QueryClientProvider>,
	);
	fireEvent.click(
		screen.getByRole("button", { name: "Review implementation" }),
	);
}

describe("Roadmap implementation review", () => {
	it("shows exact evidence and a route to the current work item's human hide control", async () => {
		show();
		const link = await screen.findByRole("link", {
			name: "Review and hide",
		});
		expect(link.getAttribute("href")).toBe(
			"/app/example-org/projects/project/stories/story",
		);
		expect(
			screen
				.getByRole("link", { name: /Pull request #42/ })
				.getAttribute("href"),
		).toBe(candidate.pullRequestUrl);
		expect(screen.getByText(/then choose Hidden/)).toBeDefined();
		expect(mocks.dismiss).not.toHaveBeenCalled();
	});

	it("dismisses the rendered evidence revision within the current project", async () => {
		show();
		fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
		await waitFor(() =>
			expect(mocks.dismiss).toHaveBeenCalledWith({
				projectId: "project",
				organizationId: "organization",
				candidateId: candidate.id,
				mergeCommitSha: candidate.mergeCommitSha,
				mergedAt: candidate.mergedAt,
			}),
		);
	});

	it("lets viewers inspect the evidence and current work item", async () => {
		show(false);
		expect(
			await screen.findByRole("link", { name: "View work item" }),
		).toBeDefined();
		expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
	});

	it("distinguishes a successful empty list from a load failure", async () => {
		mocks.list.mockResolvedValueOnce({ candidates: [] });
		show();
		expect(
			await screen.findByText(/There are no current flags/),
		).toBeDefined();
		cleanup();
		mocks.list.mockRejectedValueOnce(new Error("unavailable"));
		show();
		expect(await screen.findByRole("alert")).toBeDefined();
		expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
	});
});
