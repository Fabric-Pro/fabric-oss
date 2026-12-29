import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { ProjectBrief } from "../ProjectBrief";

const api = vi.hoisted(() => ({ board: vi.fn(), decisions: vi.fn() }));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({ basePath: "/app/acme" }),
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				board: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["stories", input],
						queryFn: () => api.board(input),
					}),
				},
			},
			architectureDecisions: {
				list: {
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["decisions", input],
						queryFn: () => api.decisions(input),
					}),
				},
			},
		},
	},
}));
const run = {
	provider: "LOOP",
	status: "COMPLETED",
	pullRequestNumber: 16,
	id: "run",
};
const entry = {
	id: "one",
	title: "Check stock",
	identifier: "1",
	updatedAt: new Date("2026-01-01"),
	codingRuns: [run],
};
function mount(showWork = true, showDecisions = true) {
	const navigate = vi.fn();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<ProjectBrief
				projectId="p"
				organizationId="org"
				showWork={showWork}
				showDecisions={showDecisions}
				navigate={navigate}
			/>
		</QueryClientProvider>,
	);
	return navigate;
}
beforeEach(() => {
	vi.clearAllMocks();
	api.board.mockResolvedValue({ stories: [entry] });
	api.decisions.mockResolvedValue({
		items: [{ id: "d", title: "Keep an audit log", status: "ACCEPTED" }],
	});
});
it("opens the project editor and the scoped review for delivered work", async () => {
	const navigate = mount();
	expect(
		await screen.findByRole("link", { name: /Check stock/ }),
	).toHaveAttribute("href", "/app/acme/projects/p/stories/one");
	expect(screen.getByText("PR #16").closest("a")).toHaveAttribute(
		"href",
		"/app/acme/projects/p?tab=stories&loopStory=one&loopRun=run",
	);
	expect(await screen.findByText("Keep an audit log")).toBeVisible();
	expect(api.decisions).toHaveBeenCalledWith({
		organizationId: "org",
		projectId: "p",
		limit: 3,
	});
	await userEvent.click(screen.getByRole("button", { name: "open" }));
	expect(navigate).toHaveBeenCalledWith("decisions");
});
it.each([
	{ providerMetadata: { privateSession: true } },
	{ kind: "SPIKE" },
	{ storyTask: { id: "task" } },
	{ status: "CANCELLED" },
	{ provider: "OTHER" },
	{ pullRequestNumber: 0 },
])("omits private, task, spike, cancelled or invalid runs", async (change) => {
	api.board.mockResolvedValue({
		stories: [{ ...entry, codingRuns: [{ ...run, ...change }] }],
	});
	mount(true, false);
	await screen.findByText("Check stock");
	expect(screen.getAllByRole("link")).toHaveLength(1);
	expect(api.decisions).not.toHaveBeenCalled();
});
it.each([
	[{ status: "RUNNING" }, "runActivity"],
	[{ status: "FAILED" }, "failedRun"],
	[{ mergedAt: new Date() }, "merged"],
] as const)(
	"links %o to the scoped run without asking for review",
	async (change, label) => {
		api.board.mockResolvedValue({
			stories: [
				{
					...entry,
					codingRuns: [
						{
							...run,
							...change,
							pullRequestUrl: "https://example.org/untrusted",
						},
					],
				},
			],
		});
		mount(true, false);
		expect(
			await screen.findByRole("link", { name: label }),
		).toHaveAttribute(
			"href",
			"/app/acme/projects/p?tab=stories&loopStory=one&loopRun=run",
		);
		expect(screen.queryByText("PR #16")).toBeNull();
	},
);
it("avoids requesting hidden work and recovers from a failed decision read", async () => {
	api.decisions.mockRejectedValueOnce(new Error("temporary"));
	mount(false, true);
	await userEvent.click(await screen.findByRole("button", { name: "retry" }));
	await waitFor(() =>
		expect(screen.getByText("Keep an audit log")).toBeVisible(),
	);
	expect(api.board).not.toHaveBeenCalled();
});
it("shows the four most recently updated items without reordering the board", async () => {
	const stories = Array.from({ length: 5 }, (_, i) => ({
		...entry,
		id: String(i),
		title: `Item ${i}`,
		updatedAt: new Date(1000 * i),
		codingRuns: [],
	}));
	api.board.mockResolvedValue({ stories });
	mount(true, false);
	await screen.findByText("Item 4");
	expect(screen.getAllByRole("link")[0]).toHaveTextContent("Item 4");
	expect(screen.queryByText("Item 0")).toBeNull();
	expect(stories[0]?.title).toBe("Item 0");
});
