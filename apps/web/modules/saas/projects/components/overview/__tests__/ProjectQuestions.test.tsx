import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProjectQuestions } from "../ProjectQuestions";

const list = vi.hoisted(() => vi.fn());
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			qaOpenQuestions: {
				list: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["questions", input],
						queryFn: () => list(input),
					}),
				},
			},
		},
	},
}));
function mount() {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ProjectQuestions
				projectId="project-1"
				basePath="/app/example-org"
			/>
		</QueryClientProvider>,
	);
}
it("requests three open questions and links to the project testing queue", async () => {
	list.mockResolvedValue({
		items: [{ id: "q", question: "What should Reset clear?" }],
	});
	mount();
	expect(await screen.findByText("What should Reset clear?")).toBeVisible();
	expect(list).toHaveBeenCalledWith({
		projectId: "project-1",
		status: "OPEN",
		limit: 3,
	});
	expect(screen.getByRole("link", { name: "testing" })).toHaveAttribute(
		"href",
		"/app/example-org/projects/project-1?tab=test-cases&seg=questions",
	);
});
it("distinguishes an unavailable queue from an empty one", async () => {
	list.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue({
		items: [],
	});
	mount();
	fireEvent.click(await screen.findByRole("button", { name: "retry" }));
	expect(await screen.findByText("noQuestions")).toBeVisible();
});

it("does not keep offering retry after access is revoked", async () => {
	list.mockRejectedValueOnce({ code: "FORBIDDEN" });
	mount();
	await waitFor(() => expect(screen.queryByText("loading")).toBeNull());
	expect(screen.queryByRole("button", { name: "retry" })).toBeNull();
	expect(screen.queryByRole("link", { name: "testing" })).toBeNull();
});
