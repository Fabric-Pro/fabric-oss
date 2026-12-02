import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	GlobalSearchDialog,
	GlobalSearchProvider,
	GlobalSearchTrigger,
} from "../GlobalSearch";

const mocks = vi.hoisted(() => ({
	push: vi.fn(),
	globalSearch: vi.fn(),
	projectSettings: vi.fn(),
	pathname: "/app/example/projects/current/stories/story",
}));

const projectSettings = {
	sections: [{ id: "members", label: "Members", description: "Team access" }],
	projectName: "Current project",
	roadmapVisible: true,
};

vi.mock("next/navigation", () => ({
	usePathname: () => mocks.pathname,
	useRouter: () => ({ push: mocks.push }),
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		basePath: "/app/example",
		organizationId: "org",
		isResolvingOrganization: false,
	}),
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			globalSearch: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["roadmap-search", input],
					queryFn: () => mocks.globalSearch(input),
				}),
			},
			listSearchableSettings: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["project-settings-search", input],
					queryFn: () => mocks.projectSettings(),
				}),
			},
		},
	},
}));

function renderSearch() {
	render(
		<QueryClientProvider client={new QueryClient()}>
			<GlobalSearchProvider>
				<GlobalSearchTrigger />
				<GlobalSearchDialog
					navigation={[
						{
							title: "Projects",
							href: "/app/example/projects",
							description:
								"roadmap tickets work items including #42",
						},
					]}
					settings={[
						{
							title: "Members",
							href: "/app/example/settings/members",
							scope: "organization",
							scopeName: "Example organization",
						},
					]}
				/>
			</GlobalSearchProvider>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	mocks.push.mockReset();
	mocks.globalSearch.mockReset().mockResolvedValue({ results: [] });
	mocks.projectSettings.mockReset().mockResolvedValue(projectSettings);
	mocks.pathname = "/app/example/projects/current/stories/story";
	Element.prototype.scrollIntoView ??= () => undefined;
	if (typeof ResizeObserver === "undefined") {
		vi.stubGlobal(
			"ResizeObserver",
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		);
	}
});

describe("global search", () => {
	it("opens from the shortcut, focuses the field, and selects a destination", async () => {
		renderSearch();
		fireEvent.keyDown(window, { key: "k", ctrlKey: true });
		const search = await screen.findByRole("combobox", { name: "input" });
		expect(search).toHaveFocus();
		fireEvent.change(search, { target: { value: "Projects" } });
		const result = await screen.findByRole("option", { name: "Projects" });
		await waitFor(() =>
			expect(result).toHaveAttribute("aria-selected", "true"),
		);
		fireEvent.keyDown(search, { key: "Enter" });
		expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
	});

	it("labels the organization and project Members destinations", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "members" } });
		expect(
			await screen.findByRole("option", {
				name: /Members organization.*Example organization/,
			}),
		).toBeVisible();
		fireEvent.click(
			await screen.findByRole("option", {
				name: /Members project.*Current project/,
			}),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=settings&settingsTab=members",
		);
	});

	it("suggests the current Roadmap and opens it without requiring a query", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const roadmap = await screen.findByRole("option", {
			name: "roadmap Current project",
		});
		fireEvent.click(roadmap);
		expect(mocks.globalSearch).not.toHaveBeenCalled();
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=stories",
		);
	});

	it("offers Projects for the roadmap keyword when the current Roadmap is hidden", async () => {
		mocks.projectSettings.mockResolvedValue({
			...projectSettings,
			roadmapVisible: false,
		});
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		expect(
			await screen.findByRole("option", { name: "Projects" }),
		).toBeVisible();
		expect(
			screen.queryByRole("option", { name: "roadmap Current project" }),
		).toBeNull();
	});

	it("offers navigation in its final order after project access loads", async () => {
		const request = Promise.withResolvers<typeof projectSettings>();
		mocks.projectSettings.mockReturnValue(request.promise);
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		expect(screen.getByText("searching")).toBeVisible();
		expect(screen.queryByRole("option", { name: "Projects" })).toBeNull();

		await act(async () => {
			request.resolve(projectSettings);
		});
		const [roadmap, projects] = await screen.findAllByRole("option");
		expect(roadmap).toHaveAccessibleName("roadmap Current project");
		expect(projects).toHaveAccessibleName("Projects");
		fireEvent.click(projects);
		expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
	});

	it("keeps the Projects fallback selectable while organization roadmap matches load", async () => {
		mocks.pathname = "/app/example";
		const matches = {
			results: [
				{
					id: "later",
					projectId: "current",
					projectName: "Current project",
					title: "Roadmap work item",
				},
			],
		};
		const request = Promise.withResolvers<typeof matches>();
		mocks.globalSearch.mockReturnValue(request.promise);
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		await waitFor(() => expect(mocks.globalSearch).toHaveBeenCalledOnce());
		const projects = screen.getByRole("option", { name: "Projects" });
		await act(async () => {
			request.resolve(matches);
		});
		await screen.findByRole("option", {
			name: "Roadmap work item Current project",
		});
		expect(screen.getAllByRole("option")[0]).toBe(projects);
		fireEvent.click(projects);
		expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
	});

	it("offers navigation after the project settings request fails", async () => {
		mocks.projectSettings.mockRejectedValue(new Error("Request failed"));
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		fireEvent.click(
			await screen.findByRole("option", { name: "Projects" }),
		);
		expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
	});

	it("keeps exact ticket matches ahead of destinations as they load", async () => {
		const exactMatches = {
			results: [
				{
					id: "first",
					projectId: "current",
					projectName: "Current project",
					title: "Current ticket",
					ticketNumber: "42",
				},
				{
					id: "second",
					projectId: "other",
					projectName: "Other project",
					title: "Other ticket",
					ticketNumber: "42",
				},
			],
		};
		const request = Promise.withResolvers<typeof exactMatches>();
		mocks.globalSearch.mockReturnValue(request.promise);
		renderSearch();
		fireEvent.keyDown(window, { key: "k", metaKey: true });
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "#42" } });
		await waitFor(() =>
			expect(mocks.globalSearch).toHaveBeenCalledWith({
				organizationId: "org",
				currentProjectId: "current",
				query: "#42",
			}),
		);
		expect(screen.queryByRole("option", { name: "Projects" })).toBeNull();
		await act(async () => {
			request.resolve(exactMatches);
		});
		const [first, second, projects] = await screen.findAllByRole("option");
		expect(first).toHaveTextContent("Current ticket");
		expect(second).toHaveTextContent("Other ticket");
		expect(projects).toHaveAccessibleName("Projects");
		fireEvent.keyDown(search, { key: "ArrowDown" });
		await waitFor(() =>
			expect(second).toHaveAttribute("aria-selected", "true"),
		);
		fireEvent.keyDown(search, { key: "Enter" });
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/other/stories/second",
		);
	});

	it("keeps the latest matches when an older request completes last", async () => {
		const staleResults = {
			results: [
				{
					id: "stale-item",
					projectId: "current",
					projectName: "Current project",
					title: "Earlier work item",
				},
			],
		};
		let finishEarlierRequest: (results: typeof staleResults) => void;
		const earlierRequest = new Promise<typeof staleResults>((resolve) => {
			finishEarlierRequest = resolve;
		});
		mocks.globalSearch
			.mockReturnValueOnce(earlierRequest)
			.mockResolvedValue({
				results: [
					{
						id: "matching-item",
						projectId: "current",
						projectName: "Current project",
						title: "Latest work item",
					},
				],
			});

		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "Earlier" } });
		await waitFor(() =>
			expect(mocks.globalSearch).toHaveBeenCalledTimes(1),
		);
		fireEvent.change(search, { target: { value: "Latest" } });
		const result = await screen.findByRole("option", {
			name: "Latest work item Current project",
		});
		await act(async () => {
			finishEarlierRequest(staleResults);
		});
		expect(
			screen.queryByRole("option", { name: /Earlier work item/ }),
		).toBeNull();
		fireEvent.click(result);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current/stories/matching-item",
		);
	});

	it("reports no matches and restores focus when dismissed", async () => {
		renderSearch();
		const trigger = screen.getByRole("button", { name: "trigger" });
		trigger.focus();
		fireEvent.keyDown(trigger, { key: "k", ctrlKey: true });
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "unmatched" } });
		expect(await screen.findByText("empty")).toBeVisible();
		expect(screen.queryAllByRole("option")).toHaveLength(0);
		fireEvent.keyDown(search, { key: "Escape" });
		await waitFor(() => expect(trigger).toHaveFocus());
	});
});
