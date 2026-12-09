import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	GlobalSearchDialog,
	GlobalSearchProvider,
	GlobalSearchTrigger,
} from "../GlobalSearch";

const mocks = vi.hoisted(() => ({
	push: vi.fn(),
	globalSearch: vi.fn(),
	searchContent: vi.fn(),
	projectSettings: vi.fn(),
	resolveRecent: vi.fn(),
	openLauncher: vi.fn(),
	launcher: null as null | {
		openLauncher: (...args: unknown[]) => void;
		ambientContext: { projectId: string } | null;
	},
	pathname: "/app/example/projects/current/stories/story",
	startTimer: vi.fn(),
	logTime: vi.fn(),
	recordVisit: vi.fn(),
	organizationId: "org" as string | null,
	/** Holds a navigation pending, as a slow destination page would. */
	navigating: false,
}));

vi.mock("react", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react")>();
	return {
		...actual,
		useTransition: () => {
			const [isPending, startTransition] = actual.useTransition();
			return [isPending || mocks.navigating, startTransition] as const;
		},
	};
});

const projectSettings = {
	sections: [{ id: "members", label: "Members", description: "Team access" }],
	projectName: "Current project",
	roadmapVisible: true,
	tabs: {
		config: { overrides: { "release-notes": false } },
		prefs: { hidden: ["meeting-digest"] },
		publishingSuiteEnabled: false,
	},
};

vi.mock("next/navigation", () => ({
	usePathname: () => mocks.pathname,
	useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { id: "user-1", role: "user" } }),
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		basePath: "/app/example",
		organizationId: mocks.organizationId,
		isResolvingOrganization: false,
		isOrgContext: true,
	}),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { recordVisit: mocks.recordVisit } },
}));

vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useOptionalFabricAgentLauncher: () => mocks.launcher,
}));

vi.mock("@saas/time-tracking/components/SearchTimeActions", () => ({
	useSearchTimeActions: () => [
		{
			id: "start-timer",
			title: "Start timer",
			keywords: "time tracking timer",
			opensWindow: false,
			run: mocks.startTimer,
		},
		{
			id: "log-time",
			title: "Log time",
			keywords: "time tracking timer",
			opensWindow: true,
			run: mocks.logTime,
		},
	],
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
			searchContent: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["content-search", input],
					queryFn: () => mocks.searchContent(input),
				}),
			},
			resolveRecentSearchLocations: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["recent-search-locations", input],
					queryFn: () => mocks.resolveRecent(input),
				}),
			},
			listSearchableSettings: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["project-settings-search", input],
					queryFn: () => mocks.projectSettings(input),
				}),
			},
			listSearchDestinations: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["search-destinations", input],
					queryFn: async () => ({
						projects: [
							{
								id: "other",
								name: "Other project",
								tabs: [
									"overview",
									"stories",
									"atlas",
									"settings",
								],
								settingsSections: [
									{
										id: "project-management",
										label: "Project Management",
										description:
											"PM tool, feature stages, work item types",
										keywords:
											"feature stages, categories, area",
									},
								],
							},
							{
								id: "current",
								name: "Current project",
								tabs: [
									"overview",
									...(mocks.roadmapVisible
										? ["stories"]
										: []),
									"settings",
								],
								settingsSections: [
									{
										id: "members",
										label: "Members",
										description: "Team access",
									},
								],
							},
						],
					}),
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
							keywords: "roadmap, tickets, work items",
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
	mocks.openLauncher.mockReset();
	mocks.launcher = null;
	mocks.startTimer.mockReset();
	mocks.logTime.mockReset();
	mocks.globalSearch.mockReset().mockResolvedValue({ results: [] });
	mocks.searchContent.mockReset().mockResolvedValue({ results: [] });
	mocks.projectSettings.mockReset().mockResolvedValue(projectSettings);
	mocks.resolveRecent
		.mockReset()
		.mockResolvedValue({ projects: [], stories: [] });
	mocks.pathname = "/app/example/projects/current/stories/story";
	mocks.organizationId = "org";
	mocks.recordVisit.mockReset().mockResolvedValue({});
	window.localStorage.clear();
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
	it("runs the time tracking actions in place of navigating", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "timer" } });
		fireEvent.click(
			await screen.findByRole("option", { name: "Start timer" }),
		);
		expect(mocks.startTimer).toHaveBeenCalledOnce();
		expect(mocks.push).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(screen.queryByRole("combobox")).not.toBeInTheDocument(),
		);

		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		fireEvent.change(
			await screen.findByRole("combobox", { name: "input" }),
			{ target: { value: "log time" } },
		);
		const logTime = await screen.findByRole("option", { name: "Log time" });
		// A query naming an action lists it first, so Enter runs it.
		expect(screen.getAllByRole("option")[0]).toBe(logTime);
		fireEvent.click(logTime);
		expect(mocks.logTime).toHaveBeenCalledOnce();
		expect(mocks.push).not.toHaveBeenCalled();
	});

	it("lists a document whose body matches in its own Content group, as text, and opens it", async () => {
		mocks.searchContent.mockResolvedValue({
			results: [
				{
					id: "example-doc",
					title: "Product requirements",
					sourceType: "PRD",
					snippet: "Keep <b>retention</b> rules for 90 days",
				},
			],
		});
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "retention" } });
		const result = await screen.findByRole("option", {
			name: /Product requirements PRD · Current project/,
		});
		expect(mocks.searchContent).toHaveBeenCalledWith({
			projectId: "current",
			organizationId: "org",
			query: "retention",
		});
		expect(screen.getByText("content")).toBeVisible();
		expect(result).toHaveTextContent("Keep <b>retention</b> rules");
		expect(result.querySelector("b")).toBeNull();
		fireEvent.click(result);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current/documents/example-doc",
		);
	});

	it("does not search content outside a project", async () => {
		mocks.pathname = "/app/example/settings";
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "retention" } });
		await waitFor(() => expect(mocks.globalSearch).toHaveBeenCalled());
		expect(mocks.searchContent).not.toHaveBeenCalled();
	});

	it("opens from the shortcut, focuses the field, and selects a destination", async () => {
		mocks.pathname = "/app/example";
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

	it("lists the scoped project's Members first, then the organization's, each labelled", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "members" } });
		const projectMembers = await screen.findByRole("option", {
			name: /Members project.*Current project/,
		});
		const organizationMembers = screen.getByRole("option", {
			name: /Members organization.*Example organization/,
		});
		expect(
			within(
				screen.getByRole("group", { name: "outsideScopeSettings" }),
			).getByRole("option"),
		).toBe(organizationMembers);
		expect(
			projectMembers.compareDocumentPosition(organizationMembers) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		fireEvent.click(projectMembers);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=settings&settingsTab=members",
		);
		expect(mocks.recordVisit).toHaveBeenCalledWith({
			projectId: "current",
			organizationId: "org",
		});
	});

	it("labels the organization Members destination without a scope", async () => {
		mocks.pathname = "/app/example";
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "members" } });
		expect(
			await screen.findByRole("option", {
				name: /Members organization.*Example organization/,
			}),
		).toBeVisible();
	});

	it("suggests the current Roadmap and opens it without requiring a query", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const roadmap = await screen.findByRole("option", {
			name: "roadmap Current project",
		});
		expect(
			screen.queryByRole("group", { name: "outsideScopePages" }),
		).toBeNull();
		fireEvent.click(roadmap);
		expect(mocks.globalSearch).not.toHaveBeenCalled();
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=stories",
		);
	});

	it("opens a project tab such as Decisions from its name", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "decisi" } });
		fireEvent.click(
			await screen.findByRole("option", {
				name: "Decisions Current project",
			}),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=decisions",
		);
	});

	it.each([
		["release notes", "Release Notes"],
		["meeting digest", "Meeting Digest"],
		["publishing", "Publishing Suite"],
	])(
		"omits the %s tab the tab bar hides from this viewer",
		async (query, label) => {
			renderSearch();
			fireEvent.click(screen.getByRole("button", { name: "trigger" }));
			const search = await screen.findByRole("combobox", {
				name: "input",
			});
			fireEvent.change(search, { target: { value: query } });
			await waitFor(() => expect(mocks.globalSearch).toHaveBeenCalled());
			expect(
				screen.queryByRole("option", {
					name: `${label} Current project`,
				}),
			).toBeNull();
		},
	);

	it("omits the scoped Roadmap when the tab bar hides it", async () => {
		mocks.projectSettings.mockResolvedValue({
			...projectSettings,
			roadmapVisible: false,
		});
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		expect(
			await screen.findByRole("option", { name: "Roadmap Projects" }),
		).toBeVisible();
		expect(screen.getAllByRole("option")).toHaveLength(1);
		expect(
			screen.queryByRole("option", { name: "roadmap Current project" }),
		).toBeNull();
	});

	it("lists Fabric pages after the project's own results while a scope applies", async () => {
		mocks.projectSettings.mockResolvedValue({
			...projectSettings,
			sections: [
				{
					id: "members",
					label: "Members",
					description: "Team access to projects",
				},
			],
		});
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		expect(await screen.findByText("scope")).toBeVisible();
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "projects" } });
		const projects = await screen.findByRole("option", {
			name: "Projects",
		});
		expect(
			within(
				screen.getByRole("group", { name: "outsideScopePages" }),
			).getByRole("option"),
		).toBe(projects);
		const projectMembers = screen.getByRole("option", {
			name: /Members project.*Current project/,
		});
		expect(
			projectMembers.compareDocumentPosition(projects) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		fireEvent.click(projects);
		expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
	});

	it("shows scoped pages only after project access loads", async () => {
		const request = Promise.withResolvers<typeof projectSettings>();
		mocks.projectSettings.mockReturnValue(request.promise);
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		expect(screen.getByText("searching")).toBeVisible();
		expect(screen.queryAllByRole("option")).toHaveLength(0);

		await act(async () => {
			request.resolve(projectSettings);
		});
		const [roadmap] = await screen.findAllByRole("option");
		expect(roadmap).toHaveAccessibleName("roadmap Current project");
		fireEvent.click(roadmap);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=stories",
		);
	});

	it("lists the Projects fallback after organization roadmap matches load", async () => {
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
		// Held back while loading, so it does not move when matches arrive.
		expect(
			screen.queryByRole("option", { name: "Roadmap Projects" }),
		).toBeNull();
		await act(async () => {
			request.resolve(matches);
		});
		await screen.findByRole("option", {
			name: "Roadmap work item Current project",
		});
		const projects = screen.getByRole("option", {
			name: "Roadmap Projects",
		});
		// Project groups come before the general navigation.
		expect(screen.getAllByRole("option").at(-1)).toBe(projects);
		fireEvent.click(projects);
		expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
	});

	it("still lists scoped roadmap items after the project settings request fails", async () => {
		mocks.projectSettings.mockRejectedValue(new Error("Request failed"));
		mocks.globalSearch.mockResolvedValue({
			results: [
				{
					id: "item",
					projectId: "current",
					projectName: "Current project",
					title: "Roadmap work item",
				},
			],
		});
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "roadmap" } });
		fireEvent.click(
			await screen.findByRole("option", {
				name: "Roadmap work item Current project",
			}),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current/stories/item",
		);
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
				scopeProjectId: "current",
				includeHidden: false,
				query: "#42",
			}),
		);
		await act(async () => {
			request.resolve(exactMatches);
		});
		const [first, second, third] = await screen.findAllByRole("option");
		expect(first).toHaveTextContent("Current ticket");
		expect(second).toHaveTextContent("Other ticket");
		// Fabric pages follow the exact ticket matches.
		expect(third).toHaveAccessibleName("Projects");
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

	it("finds any accessible project's page by project and page name", async () => {
		mocks.pathname = "/app/example";
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "other settings" } });
		fireEvent.click(
			await screen.findByRole("option", {
				name: "Settings Other project",
			}),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/other?tab=settings",
		);
	});

	it("finds a setting by what its section holds", async () => {
		mocks.pathname = "/app/example";
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "categories" } });
		fireEvent.click(
			await screen.findByRole("option", {
				name: /^Categories Project Management · project · Other project$/,
			}),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/other?tab=settings&settingsTab=project-management&settingsAnchor=project-categories-settings",
		);
	});

	it("lists every project's pages from outside a project and leaves out pages not offered", async () => {
		mocks.pathname = "/app/example";
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "overview" } });
		expect(
			await screen.findByRole("option", {
				name: "Overview Other project",
			}),
		).toBeVisible();
		expect(
			screen.getByRole("option", { name: "Overview Current project" }),
		).toBeVisible();
		fireEvent.change(search, { target: { value: "atlas" } });
		expect(await screen.findByText("empty")).toBeVisible();
	});

	it("finds a sidebar page's tab by what it holds, from the Get Started registry", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "mcp servers" } });
		fireEvent.click(
			await screen.findByRole("option", { name: /^MCP servers/ }),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/connections?tab=mcp",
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

	it("opens the displayed result for Ctrl plus its number and ignores unused numbers", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "members" } });
		const options = await screen.findAllByRole("option");
		expect(options[0]).toHaveAttribute("aria-keyshortcuts", "Control+1");
		fireEvent.keyDown(search, { key: "9", ctrlKey: true });
		expect(mocks.push).not.toHaveBeenCalled();
		fireEvent.keyDown(search, { key: "1", ctrlKey: true });
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/projects/current?tab=settings&settingsTab=members",
		);
	});

	describe("while something else may own the page", () => {
		/** A stand-in for the app shell around `<main id="main-content">`. */
		function appShell() {
			const shell = document.createElement("div");
			const main = document.createElement("main");
			main.id = "main-content";
			shell.append(main);
			document.body.append(shell);
			return shell;
		}

		it("stays closed on the shortcut while a coach-mark makes the app inert", () => {
			// The onboarding tour's search step names this shortcut, and its
			// spotlight inerts the app. Opening here would put the dialog under
			// the tour's veil, where Escape closes the tour instead.
			renderSearch();
			const shell = appShell();
			shell.inert = true;
			try {
				// `false`: the default was prevented, so the browser's own
				// Ctrl+K does not fire either.
				expect(
					fireEvent.keyDown(window, { key: "k", ctrlKey: true }),
				).toBe(false);
				expect(
					screen.queryByRole("combobox", { name: "input" }),
				).not.toBeInTheDocument();
			} finally {
				shell.remove();
			}
		});

		it("still opens when only an unrelated element is inert", async () => {
			renderSearch();
			const shell = appShell();
			const unrelated = document.createElement("div");
			unrelated.inert = true;
			document.body.append(unrelated);
			try {
				fireEvent.keyDown(window, { key: "k", ctrlKey: true });
				expect(
					await screen.findByRole("combobox", { name: "input" }),
				).toBeInTheDocument();
			} finally {
				shell.remove();
				unrelated.remove();
			}
		});
	});

	it("does not open a result for a number shortcut while closed", () => {
		renderSearch();
		fireEvent.keyDown(window, { key: "1", ctrlKey: true });
		expect(mocks.push).not.toHaveBeenCalled();
	});

	it("finds the Roadmap through the backlog alias and says so", async () => {
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		fireEvent.change(search, { target: { value: "backlog" } });
		expect(
			await screen.findByRole("option", {
				name: /roadmap.*aliasMatch.*Current project/,
			}),
		).toBeVisible();
	});

	describe("project scope", () => {
		const noMatches = {
			results: [],
			hiddenCount: 0,
			projects: [],
			recentProjects: [],
		};
		const fabricMain = {
			id: "main",
			name: "Fabric-Main",
			roadmapVisible: true,
		};
		function workItem(id: string, projectId: string, hidden = false) {
			return {
				id,
				projectId,
				projectName: `Project ${projectId}`,
				title: `Item ${id}`,
				identifier: `F-${id}`,
				hidden,
			};
		}
		async function openSearch() {
			fireEvent.click(screen.getByRole("button", { name: "trigger" }));
			return screen.findByRole("combobox", { name: "input" });
		}

		it("anchors the current project and sends it as the search scope", async () => {
			renderSearch();
			const search = await openSearch();
			const chip = await screen.findByRole("button", {
				name: "removeScope",
			});
			await waitFor(() =>
				expect(chip).toHaveTextContent("Current project"),
			);
			fireEvent.change(search, { target: { value: "anything" } });
			await waitFor(() =>
				expect(mocks.globalSearch).toHaveBeenCalledWith(
					expect.objectContaining({ scopeProjectId: "current" }),
				),
			);
		});

		it("starts without a scope outside a project", async () => {
			mocks.pathname = "/app/example";
			renderSearch();
			await openSearch();
			expect(
				screen.queryByRole("button", { name: "removeScope" }),
			).toBeNull();
		});

		it("highlights the scope on the first Backspace and removes it on Enter", async () => {
			renderSearch();
			const search = await openSearch();
			await screen.findByRole("button", { name: "removeScope" });
			fireEvent.keyDown(search, { key: "Backspace" });
			expect(screen.getByText("scopeHighlighted")).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "removeScope" }),
			).toBeVisible();
			fireEvent.keyDown(search, { key: "Enter" });
			expect(
				screen.queryByRole("button", { name: "removeScope" }),
			).toBeNull();
			expect(mocks.push).not.toHaveBeenCalled();
			expect(search).toHaveFocus();
		});

		it("edits a nonempty query on Backspace and keeps the scope", async () => {
			renderSearch();
			const search = await openSearch();
			await screen.findByRole("button", { name: "removeScope" });
			fireEvent.change(search, { target: { value: "ab" } });
			fireEvent.keyDown(search, { key: "Backspace" });
			expect(screen.queryByText("scopeHighlighted")).toBeNull();
			expect(
				screen.getByRole("button", { name: "removeScope" }),
			).toBeVisible();
		});

		it("offers Open project and Use as scope for a partial project name", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockResolvedValue({
				...noMatches,
				projects: [fabricMain],
			});
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "Fabri" } });
			const open = await screen.findByRole("option", {
				name: "Fabric-Main openProject",
			});
			const options = screen.getAllByRole("option");
			expect(options[0]).toBe(open);
			expect(options[1]).toHaveAccessibleName("Fabric-Main useAsScope");

			fireEvent.click(options[1]);
			expect(mocks.push).not.toHaveBeenCalled();
			expect(mocks.recordVisit).not.toHaveBeenCalled();
			expect(search).toHaveValue("");
			expect(
				screen.getByRole("button", { name: "removeScope" }),
			).toHaveTextContent("Fabric-Main");
			await waitFor(() =>
				expect(mocks.projectSettings).toHaveBeenCalledWith({
					organizationId: "org",
					projectId: "main",
				}),
			);
		});

		it("opens a matching project and records the visit", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockResolvedValue({
				...noMatches,
				projects: [fabricMain],
			});
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "Fabri" } });
			fireEvent.click(
				await screen.findByRole("option", {
					name: "Fabric-Main openProject",
				}),
			);
			expect(mocks.push).toHaveBeenCalledWith(
				"/app/example/projects/main",
			);
			expect(mocks.recordVisit).toHaveBeenCalledWith({
				projectId: "main",
				organizationId: "org",
			});
		});

		it("groups unscoped destinations by project, most recently visited first", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockResolvedValue({
				...noMatches,
				results: [workItem("1", "older"), workItem("2", "recent")],
				recentProjects: [
					{
						id: "recent",
						name: "Project recent",
						roadmapVisible: true,
					},
					{
						id: "older",
						name: "Project older",
						roadmapVisible: true,
					},
				],
			});
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "roadmap" } });
			await screen.findByRole("option", { name: /Item 1/ });
			const recent = screen.getByRole("group", {
				name: "Project recent",
			});
			const older = screen.getByRole("group", {
				name: "Project older",
			});
			expect(
				recent.compareDocumentPosition(older) &
					Node.DOCUMENT_POSITION_FOLLOWING,
			).toBeTruthy();
			expect(
				within(recent)
					.getAllByRole("option")
					.map((option) => option.textContent),
			).toEqual([
				expect.stringContaining("roadmap"),
				expect.stringContaining("Item 2"),
			]);
		});

		it("lists a recent project's settings between its pages and work items", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockResolvedValue({
				...noMatches,
				results: [workItem("1", "recent")],
				recentProjects: [
					{
						id: "recent",
						name: "Project recent",
						roadmapVisible: true,
					},
				],
			});
			mocks.projectSettings.mockResolvedValue({
				...projectSettings,
				sections: [
					{
						id: "members",
						label: "Members",
						description: "Team access roadmap",
					},
				],
			});
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "roadmap" } });
			const group = await screen.findByRole("group", {
				name: "Project recent",
			});
			await within(group).findByRole("option", { name: /Members/ });
			expect(mocks.projectSettings).toHaveBeenCalledWith({
				organizationId: "org",
				projectId: "recent",
			});
			expect(
				within(group)
					.getAllByRole("option")
					.map((option) => option.textContent),
			).toEqual([
				expect.stringContaining("roadmap"),
				expect.stringMatching(/Members.*project.*Project recent/),
				expect.stringContaining("Item 1"),
			]);
			fireEvent.click(
				within(group).getByRole("option", { name: /Members/ }),
			);
			expect(mocks.push).toHaveBeenCalledWith(
				expect.stringContaining("settingsTab=members"),
			);
		});

		it('finds a recent project\'s Settings page by "settings"', async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockResolvedValue({
				...noMatches,
				recentProjects: [
					{
						id: "recent",
						name: "Project recent",
						roadmapVisible: true,
					},
				],
			});
			mocks.projectSettings.mockResolvedValue({
				...projectSettings,
				sections: [
					{
						id: "knowledge",
						label: "Knowledge",
						description: "PRD sources, transcripts",
					},
				],
			});
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "Setting" } });
			const group = await screen.findByRole("group", {
				name: "Project recent",
			});
			fireEvent.click(
				await within(group).findByRole("option", {
					name: /^settings.*Project recent/,
				}),
			);
			expect(mocks.push).toHaveBeenCalledWith(
				"/app/example/projects/recent?tab=settings",
			);
		});

		it.each([
			[
				"release notes",
				/Newsletter.*aliasMatch.*project.*Project recent/,
			],
			["newsletter", /Newsletter.*project.*Project recent/],
		])(
			"finds a recent project's Newsletter for %s without a scope",
			async (query, name) => {
				mocks.pathname = "/app/example";
				mocks.globalSearch.mockResolvedValue({
					...noMatches,
					recentProjects: [
						{
							id: "recent",
							name: "Project recent",
							roadmapVisible: true,
						},
					],
				});
				mocks.projectSettings.mockResolvedValue({
					...projectSettings,
					sections: [
						{
							id: "newsletter",
							label: "Newsletter",
							description: "External release notes & subscribers",
						},
					],
				});
				renderSearch();
				const search = await openSearch();
				fireEvent.change(search, { target: { value: query } });
				const group = await screen.findByRole("group", {
					name: "Project recent",
				});
				fireEvent.click(
					await within(group).findByRole("option", { name }),
				);
				expect(mocks.push).toHaveBeenCalledWith(
					"/app/example/projects/recent?tab=settings&settingsTab=newsletter",
				);
			},
		);

		it("reports hidden matches and includes them on request", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockImplementation(
				async ({ includeHidden }: { includeHidden: boolean }) =>
					includeHidden
						? {
								...noMatches,
								results: [workItem("9", "p", true)],
							}
						: { ...noMatches, hiddenCount: 1 },
			);
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "closed" } });
			fireEvent.click(
				await screen.findByRole("option", { name: "showHidden" }),
			);
			expect(
				await screen.findByRole("option", { name: /Item 9.*hidden/ }),
			).toBeVisible();
		});

		it("asks for an organization before searching projects", async () => {
			mocks.pathname = "/app";
			mocks.organizationId = null;
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "roadmap" } });
			expect(await screen.findByText("selectOrganization")).toBeVisible();
			expect(mocks.globalSearch).not.toHaveBeenCalled();
		});

		it("reports a failed search instead of no matches", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockRejectedValue(new Error("Request failed"));
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "anything" } });
			expect(await screen.findByText("unavailable")).toBeVisible();
		});

		it.each([
			[
				"content",
				() =>
					mocks.searchContent.mockRejectedValue(
						new Error("Request failed"),
					),
			],
			[
				"project settings",
				() =>
					mocks.projectSettings.mockRejectedValue(
						new Error("Request failed"),
					),
			],
		])(
			"reports a failed %s request instead of no matches",
			async (_, fail) => {
				fail();
				renderSearch();
				const search = await openSearch();
				fireEvent.change(search, { target: { value: "zzz" } });
				expect(await screen.findByText("unavailable")).toBeVisible();
				expect(screen.queryByText("empty")).toBeNull();
			},
		);

		it("does not search documents when the Documents tab is hidden", async () => {
			mocks.projectSettings.mockResolvedValue({
				...projectSettings,
				tabs: {
					...projectSettings.tabs,
					prefs: { hidden: ["documents"] },
				},
			});
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "zzz" } });
			expect(await screen.findByText("empty")).toBeVisible();
			expect(mocks.searchContent).not.toHaveBeenCalled();
		});

		it("holds local matches until project results arrive, so nothing moves", async () => {
			mocks.pathname = "/app/example";
			let respond: (value: object) => void = () => undefined;
			mocks.globalSearch.mockReturnValue(
				new Promise((resolve) => {
					respond = resolve;
				}),
			);
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "members" } });
			await waitFor(() => expect(mocks.globalSearch).toHaveBeenCalled());
			expect(
				screen.queryByRole("option", { name: /Members/ }),
			).toBeNull();
			expect(screen.getByText("searching")).toBeInTheDocument();

			await act(async () => {
				respond({ ...noMatches, projects: [fabricMain] });
			});
			// React Query notifies on a later tick than the resolved promise.
			await screen.findByRole("option", {
				name: "Fabric-Main openProject",
			});
			const options = screen.getAllByRole("option");
			expect(options[0]).toHaveAccessibleName("Fabric-Main openProject");
			expect(
				options.indexOf(
					screen.getByRole("option", {
						name: /Members organization/,
					}),
				),
			).toBeGreaterThan(0);
		});

		it("announces the result count once searching settles", async () => {
			mocks.pathname = "/app/example";
			mocks.globalSearch.mockResolvedValue(noMatches);
			renderSearch();
			const search = await openSearch();
			fireEvent.change(search, { target: { value: "members" } });
			await screen.findAllByRole("option", { name: /Members/ });
			expect(screen.getByText("resultCount")).toHaveClass("sr-only");
		});
	});

	it("lists visited projects and work items the server still allows", async () => {
		mocks.pathname = "/app/example/time";
		window.localStorage.setItem(
			"fabric.globalSearch.recent.user-1",
			JSON.stringify([
				"/app/example/projects/current/stories/story",
				"/app/example/projects/mine",
				"/app/example/projects/revoked",
			]),
		);
		mocks.resolveRecent.mockResolvedValue({
			projects: [{ id: "mine", name: "Another project" }],
			stories: [
				{
					id: "story",
					projectId: "current",
					projectName: "Current project",
					title: "Visited item",
					identifier: "F-7",
				},
			],
		});
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const recent = await screen.findByRole("group", { name: "recent" });
		await waitFor(() =>
			expect(
				within(recent)
					.getAllByRole("option")
					.map((option) => option.textContent),
			).toEqual([
				expect.stringContaining("Visited item"),
				expect.stringContaining("Another project"),
			]),
		);
		expect(mocks.resolveRecent).toHaveBeenCalledWith({
			organizationId: "org",
			projectIds: ["mine", "revoked"],
			storyIds: ["story"],
		});
	});

	it("leaves out the page on screen and invents nothing without other history", async () => {
		mocks.pathname = "/app/example/settings/members";
		window.localStorage.setItem(
			"fabric.globalSearch.recent.user-1",
			JSON.stringify(["/app/example/settings/members"]),
		);
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		expect(
			await screen.findByRole("option", { name: "Projects" }),
		).toBeVisible();
		expect(screen.queryByRole("group", { name: "recent" })).toBeNull();
	});

	it("labels and handles Command plus a number on macOS", async () => {
		mocks.pathname = "/app/example";
		Object.defineProperty(window.navigator, "platform", {
			value: "MacIntel",
			configurable: true,
		});
		try {
			renderSearch();
			fireEvent.click(screen.getByRole("button", { name: "trigger" }));
			const search = await screen.findByRole("combobox", {
				name: "input",
			});
			fireEvent.change(search, { target: { value: "members" } });
			const options = await screen.findAllByRole("option");
			expect(options[0]).toHaveAttribute("aria-keyshortcuts", "Meta+1");
			expect(options[0]).toHaveTextContent("⌘1");
			fireEvent.keyDown(search, { key: "1", metaKey: true });
			expect(mocks.push).toHaveBeenCalledWith(
				"/app/example/settings/members",
			);
		} finally {
			// Drop the own property so the jsdom default applies again.
			Reflect.deleteProperty(window.navigator, "platform");
		}
	});

	it("shows reachable recent pages for an empty query and hides them while typing", async () => {
		mocks.pathname = "/app/example";
		window.localStorage.setItem(
			"fabric.globalSearch.recent.user-1",
			JSON.stringify([
				"/app/example/settings/members",
				"/app/example/deleted-page",
			]),
		);
		renderSearch();
		fireEvent.click(screen.getByRole("button", { name: "trigger" }));
		const search = await screen.findByRole("combobox", { name: "input" });
		expect(
			await screen.findByRole("group", { name: "recent" }),
		).toBeVisible();
		expect(screen.getAllByRole("option")).toHaveLength(1);
		fireEvent.change(search, { target: { value: "Projects" } });
		await screen.findByRole("option", { name: "Projects" });
		expect(screen.queryByRole("group", { name: "recent" })).toBeNull();
		fireEvent.change(search, { target: { value: "   " } });
		fireEvent.click(
			await screen.findByRole("option", {
				name: /Members.*organization.*Example organization/,
			}),
		);
		expect(mocks.push).toHaveBeenCalledWith(
			"/app/example/settings/members",
		);
	});

	describe("Ask Genie", () => {
		beforeEach(() => {
			mocks.pathname = "/app/example";
			mocks.launcher = {
				openLauncher: mocks.openLauncher,
				ambientContext: { projectId: "current" },
			};
		});

		async function typeQuery(value: string) {
			renderSearch();
			fireEvent.keyDown(window, { key: "k", ctrlKey: true });
			const search = await screen.findByRole("combobox", {
				name: "input",
			});
			fireEvent.change(search, { target: { value } });
			return search;
		}

		it("is the last option whether or not there are results", async () => {
			await typeQuery("Projects");
			await screen.findByRole("option", { name: /askGenie/ });
			let options = screen.getAllByRole("option");
			expect(options.at(-1)).toHaveAccessibleName(/askGenie/);

			fireEvent.change(screen.getByRole("combobox", { name: "input" }), {
				target: { value: "unmatched" },
			});
			await screen.findByText("empty");
			options = screen.getAllByRole("option");
			expect(options).toHaveLength(1);
			expect(options[0]).toHaveAccessibleName(/askGenie/);
		});

		it("is hidden until a query is typed", async () => {
			await typeQuery("   ");
			expect(
				screen.queryByRole("option", { name: /askGenie/ }),
			).toBeNull();
		});

		it("sends the typed query once, with the page's Genie context", async () => {
			await typeQuery("  where do I connect a repository  ");
			fireEvent.click(
				await screen.findByRole("option", { name: /askGenie/ }),
			);
			expect(mocks.openLauncher).toHaveBeenCalledTimes(1);
			expect(mocks.openLauncher).toHaveBeenCalledWith(
				{
					projectId: "current",
					prompt: "where do I connect a repository",
				},
				{ send: true },
			);
			expect(mocks.push).not.toHaveBeenCalled();
		});

		it("Ctrl+0 asks Genie even while a result is selected", async () => {
			const search = await typeQuery("Projects");
			const result = await screen.findByRole("option", {
				name: "Projects",
			});
			await waitFor(() =>
				expect(result).toHaveAttribute("aria-selected", "true"),
			);
			fireEvent.keyDown(search, { key: "0", ctrlKey: true });
			expect(mocks.openLauncher).toHaveBeenCalledTimes(1);
			expect(mocks.openLauncher.mock.calls[0]?.[0]).toMatchObject({
				prompt: "Projects",
			});
			expect(mocks.push).not.toHaveBeenCalled();
		});

		it("Enter on a result navigates without asking Genie", async () => {
			const search = await typeQuery("Projects");
			const result = await screen.findByRole("option", {
				name: "Projects",
			});
			await waitFor(() =>
				expect(result).toHaveAttribute("aria-selected", "true"),
			);
			fireEvent.keyDown(search, { key: "Enter" });
			expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
			expect(mocks.openLauncher).not.toHaveBeenCalled();
		});

		it("waits for results, so a slow search does not leave it selected", async () => {
			let finishSearch: (value: { results: [] }) => void = () => {};
			mocks.globalSearch.mockReturnValue(
				new Promise((resolve) => {
					finishSearch = resolve;
				}),
			);
			const search = await typeQuery("Projects");
			await waitFor(() => expect(mocks.globalSearch).toHaveBeenCalled());
			// Unscoped local matches wait for the project results too, so
			// nothing is listed, and Genie is not offered, mid-search.
			expect(screen.queryByRole("option")).toBeNull();
			await act(async () => {
				finishSearch({ results: [] });
			});
			await screen.findByRole("option", { name: "Projects" });
			await screen.findByRole("option", { name: /askGenie/ });
			fireEvent.keyDown(search, { key: "Enter" });
			expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
			expect(mocks.openLauncher).not.toHaveBeenCalled();
		});

		it("is pinned to the bottom of the results list", async () => {
			await typeQuery("Projects");
			const genie = await screen.findByRole("option", {
				name: /askGenie/,
			});
			expect(genie.closest("[cmdk-group]")).toHaveClass(
				"sticky",
				"bottom-0",
			);
		});
	});

	describe("opening a result", () => {
		beforeEach(() => {
			mocks.pathname = "/app/example";
		});
		afterEach(() => {
			mocks.navigating = false;
		});

		async function chooseProjects() {
			renderSearch();
			fireEvent.keyDown(window, { key: "k", ctrlKey: true });
			const search = await screen.findByRole("combobox", {
				name: "input",
			});
			fireEvent.change(search, { target: { value: "Projects" } });
			const result = await screen.findByRole("option", {
				name: "Projects",
			});
			fireEvent.click(result);
			return { search, result };
		}

		it("keeps search open with a spinner on the chosen row until the page renders", async () => {
			mocks.navigating = true;
			const { search, result } = await chooseProjects();
			expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
			expect(search).toBeInTheDocument();
			expect(
				within(result).getByTestId("search-pending"),
			).toBeInTheDocument();
			expect(screen.getByText("opening")).toBeInTheDocument();
			// Overrides the inline pointer-events: auto Radix puts on the dialog.
			expect(screen.getByRole("dialog")).toHaveClass(
				"pointer-events-none!",
			);
		});

		it("ignores keys other than Escape while the page opens", async () => {
			mocks.navigating = true;
			const { search } = await chooseProjects();
			fireEvent.keyDown(search, { key: "Enter" });
			fireEvent.keyDown(search, { key: "1", ctrlKey: true });
			fireEvent.keyDown(search, { key: "0", ctrlKey: true });
			expect(fireEvent.keyDown(search, { key: "m" })).toBe(false);
			expect(mocks.push).toHaveBeenCalledTimes(1);
			expect(mocks.openLauncher).not.toHaveBeenCalled();
			fireEvent.keyDown(search, { key: "Escape" });
			await waitFor(() =>
				expect(screen.queryByRole("combobox")).not.toBeInTheDocument(),
			);
		});

		it("keeps the spinner up when the user clicks again while the page opens", async () => {
			mocks.navigating = true;
			const { search } = await chooseProjects();
			fireEvent.pointerDown(document.body);
			expect(search).toBeInTheDocument();
			expect(screen.getByTestId("search-pending")).toBeInTheDocument();
		});

		it("closes once the page has rendered", async () => {
			await chooseProjects();
			expect(mocks.push).toHaveBeenCalledWith("/app/example/projects");
			await waitFor(() =>
				expect(screen.queryByRole("combobox")).not.toBeInTheDocument(),
			);
		});
	});
});
