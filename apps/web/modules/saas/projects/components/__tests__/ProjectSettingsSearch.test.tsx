import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectSettingsSearch } from "../ProjectSettingsSearch";

const { searchSettings, checkSettingsDestination, listSearchableSettings } =
	vi.hoisted(() => ({
		searchSettings: vi.fn(),
		checkSettingsDestination: vi.fn(),
		listSearchableSettings: vi.fn(),
	}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { searchSettings, checkSettingsDestination } },
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			listSearchableSettings: {
				queryOptions: ({ input, ...options }: { input: object }) => ({
					...options,
					queryKey: ["project-settings-search", input],
					queryFn: () => listSearchableSettings(input),
				}),
			},
		},
	},
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

/** What `projects.listSearchableSettings` returns for a settings reader. */
const SECTIONS = [
	{
		id: "general",
		label: "General",
		description: "Name, phase, retention",
		keywords: "project name, rename, phase, retention",
	},
	{
		id: "members",
		label: "Members",
		description: "Project members",
		keywords: "team, access, invitations, invite, roles, guests",
	},
	{
		id: "project-management",
		label: "Project Management",
		description: "PM tool, feature stages, work item types",
		keywords: "PM tool, Jira, feature stages, categories, area",
	},
];

beforeEach(() => {
	searchSettings.mockReset();
	checkSettingsDestination.mockReset();
	listSearchableSettings.mockReset();
	listSearchableSettings.mockResolvedValue({ sections: SECTIONS });
});

function renderSearch() {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	const onOpenSection = vi.fn(() => true);
	let navigationRevision = 0;
	render(
		<QueryClientProvider client={client}>
			<ProjectSettingsSearch
				projectId="project_example"
				organizationId="org_example"
				getNavigationRevision={() => navigationRevision}
				onOpenSection={onOpenSection}
			/>
		</QueryClientProvider>,
	);
	return {
		client,
		onOpenSection,
		input: screen.getByRole("searchbox", { name: "label" }),
		announcement: screen
			.getByRole("search", { name: "label" })
			.querySelector('[aria-live="polite"]'),
		navigateManually: () => {
			navigationRevision += 1;
		},
	};
}

describe("ProjectSettingsSearch", () => {
	it("does not load the settings list until the box is used", async () => {
		const user = userEvent.setup();
		const { input } = renderSearch();
		expect(listSearchableSettings).not.toHaveBeenCalled();
		await user.click(input);
		await waitFor(() =>
			expect(listSearchableSettings).toHaveBeenCalledWith({
				projectId: "project_example",
				organizationId: "org_example",
			}),
		);
	});

	it("finds a setting by its name as the user types, ignoring case and padding, without asking AI", async () => {
		const user = userEvent.setup();
		const { input, announcement } = renderSearch();
		await user.type(input, "  mEmBeRs  ");
		const matches = await screen.findByRole("list", { name: "results" });
		expect(
			within(matches)
				.getAllByRole("button")
				.map((row) => row.getAttribute("aria-label")),
		).toEqual(["Members, location"]);
		expect(announcement).toHaveTextContent("resultCount");
		expect(searchSettings).not.toHaveBeenCalled();
	});

	it("names a setting found by what its section holds and opens the card holding it", async () => {
		const user = userEvent.setup();
		checkSettingsDestination.mockResolvedValueOnce({ allowed: true });
		const { input, onOpenSection } = renderSearch();
		await user.type(input, "CATEG");
		const result = await screen.findByRole("button", {
			name: "Categories, Project Management, location",
		});
		await user.click(result);
		await waitFor(() =>
			expect(onOpenSection).toHaveBeenCalledWith(
				"project-management",
				"project-categories-settings",
			),
		);
		expect(checkSettingsDestination).toHaveBeenCalledWith({
			projectId: "project_example",
			organizationId: "org_example",
			sectionId: "project-management",
		});
		expect(searchSettings).not.toHaveBeenCalled();
	});

	it("keeps the card when the query also names the section holding it", async () => {
		const user = userEvent.setup();
		checkSettingsDestination.mockResolvedValueOnce({ allowed: true });
		const { input, onOpenSection } = renderSearch();
		await user.type(input, "project categ");
		await user.click(
			await screen.findByRole("button", {
				name: "Categories, Project Management, location",
			}),
		);
		await waitFor(() =>
			expect(onOpenSection).toHaveBeenCalledWith(
				"project-management",
				"project-categories-settings",
			),
		);
	});

	it("lists at most five matches so the sections stay in view", async () => {
		const user = userEvent.setup();
		listSearchableSettings.mockResolvedValue({
			sections: ["one", "two", "three", "four", "five", "six"].map(
				(name) => ({
					id: name,
					label: `Example ${name}`,
					description: "",
					keywords: "",
				}),
			),
		});
		const { input } = renderSearch();
		await user.type(input, "example");
		const matches = await screen.findByRole("list", { name: "results" });
		expect(within(matches).getAllByRole("button")).toHaveLength(5);
	});

	it("opens the top match on Enter without asking AI", async () => {
		const user = userEvent.setup();
		checkSettingsDestination.mockResolvedValueOnce({ allowed: true });
		const { input, onOpenSection } = renderSearch();
		await user.type(input, "members");
		await screen.findByRole("button", { name: "Members, location" });
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(onOpenSection).toHaveBeenCalledWith("members", undefined),
		);
		expect(searchSettings).not.toHaveBeenCalled();
	});

	it("offers AI when no setting matches, and asks it with the trimmed query", async () => {
		const user = userEvent.setup();
		searchSettings.mockResolvedValueOnce({
			results: [{ id: "members", label: "Members" }],
		});
		const { input, announcement } = renderSearch();
		await user.type(input, "  give a teammate access  ");
		await waitFor(() =>
			expect(announcement).toHaveTextContent("noMatches"),
		);
		expect(
			screen.queryByRole("list", { name: "results" }),
		).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "submit" }));
		expect(searchSettings).toHaveBeenCalledWith({
			projectId: "project_example",
			organizationId: "org_example",
			query: "give a teammate access",
		});
		expect(
			await screen.findByRole("button", { name: "Members, location" }),
		).toBeInTheDocument();
	});

	it("asks AI rather than listing a section only its description mentions", async () => {
		const user = userEvent.setup();
		searchSettings.mockResolvedValueOnce({
			results: [
				{ id: "project-management", label: "Project Management" },
			],
		});
		const { input, announcement } = renderSearch();
		await user.type(input, "work item");
		await waitFor(() =>
			expect(announcement).toHaveTextContent("noMatches"),
		);
		expect(
			screen.queryByRole("list", { name: "results" }),
		).not.toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "submit" }));
		expect(
			await screen.findByRole("button", {
				name: "Project Management, location",
			}),
		).toBeInTheDocument();
	});

	it("keeps an AI answer given before the list loaded when only a description matches", async () => {
		const user = userEvent.setup();
		const list = Promise.withResolvers<{ sections: typeof SECTIONS }>();
		listSearchableSettings.mockReset();
		listSearchableSettings.mockReturnValue(list.promise);
		searchSettings.mockResolvedValueOnce({
			results: [
				{ id: "project-management", label: "Project Management" },
			],
		});
		const { client, input } = renderSearch();
		await user.type(input, "work item{Enter}");
		await screen.findByRole("button", {
			name: "Project Management, location",
		});
		await act(async () => {
			list.resolve({ sections: SECTIONS });
		});
		await waitFor(() =>
			expect(
				client.getQueryState([
					"project-settings-search",
					{
						projectId: "project_example",
						organizationId: "org_example",
					},
				])?.status,
			).toBe("success"),
		);
		// React Query hands the loaded list to the component on a later task.
		await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
		expect(
			screen.getByRole("button", {
				name: "Project Management, location",
			}),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "submit" }),
		).toBeInTheDocument();
	});

	it("restores the default view when the query is cleared", async () => {
		const user = userEvent.setup();
		const { input, announcement } = renderSearch();
		await user.type(input, "members");
		await screen.findByRole("list", { name: "results" });
		await user.clear(input);
		expect(
			screen.queryByRole("list", { name: "results" }),
		).not.toBeInTheDocument();
		expect(announcement).toBeEmptyDOMElement();
		expect(
			screen.queryByRole("button", { name: "submit" }),
		).not.toBeInTheDocument();
	});

	it("never claims no match before the settings list loads, and asks AI on Enter meanwhile", async () => {
		const user = userEvent.setup();
		listSearchableSettings.mockReset();
		listSearchableSettings.mockReturnValue(new Promise(() => {}));
		searchSettings.mockResolvedValueOnce({ results: [] });
		const { input } = renderSearch();
		await user.type(input, "qzxv");
		expect(screen.queryByText("noMatches")).not.toBeInTheDocument();
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(searchSettings).toHaveBeenCalledWith({
				projectId: "project_example",
				organizationId: "org_example",
				query: "qzxv",
			}),
		);
	});

	it("offers AI while the settings list is still loading", async () => {
		const user = userEvent.setup();
		listSearchableSettings.mockReset();
		listSearchableSettings.mockReturnValue(new Promise(() => {}));
		searchSettings.mockResolvedValueOnce({ results: [] });
		const { input, announcement } = renderSearch();
		await user.type(input, "  members  ");
		expect(announcement).toHaveTextContent("loadingSettings");
		const askAi = screen.getByRole("button", { name: "submit" });
		expect(askAi).toHaveAttribute("aria-disabled", "false");
		await user.click(askAi);
		expect(searchSettings).toHaveBeenCalledWith({
			projectId: "project_example",
			organizationId: "org_example",
			query: "members",
		});
	});

	it("opens a live match while AI is still answering an earlier query", async () => {
		const user = userEvent.setup();
		searchSettings.mockReturnValueOnce(new Promise(() => {}));
		checkSettingsDestination.mockResolvedValueOnce({ allowed: true });
		const { input, onOpenSection, announcement } = renderSearch();
		await user.type(input, "qzxv plorp");
		await user.click(await screen.findByRole("button", { name: "submit" }));
		await waitFor(() =>
			expect(announcement).toHaveTextContent("searching"),
		);
		await user.clear(input);
		await user.type(input, "members");
		const match = await screen.findByRole("button", {
			name: "Members, location",
		});
		expect(announcement).toHaveTextContent("resultCount");
		expect(match).toHaveAttribute("aria-disabled", "false");
		await user.click(match);
		await waitFor(() =>
			expect(onOpenSection).toHaveBeenCalledWith("members", undefined),
		);
	});

	it("falls back to AI without claiming no match when the settings list fails", async () => {
		const user = userEvent.setup();
		listSearchableSettings.mockReset();
		listSearchableSettings.mockRejectedValue(new Error("unavailable"));
		const { input } = renderSearch();
		await user.type(input, "members");
		expect(
			await screen.findByRole("button", { name: "submit" }),
		).toHaveAttribute("aria-disabled", "false");
		expect(screen.queryByText("noMatches")).not.toBeInTheDocument();
	});

	it("keeps Search with AI in place to retry after AI fails", async () => {
		const user = userEvent.setup();
		searchSettings
			.mockRejectedValueOnce(new Error("provider unavailable"))
			.mockResolvedValueOnce({
				results: [{ id: "members", label: "Members" }],
			});
		const { input } = renderSearch();
		await user.type(input, "give a teammate access");
		const askAi = await screen.findByRole("button", { name: "submit" });
		await user.click(askAi);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"unavailable",
		);
		expect(askAi).toBeInTheDocument();
		await waitFor(() =>
			expect(askAi).toHaveAttribute("aria-disabled", "false"),
		);
		await user.click(askAi);
		expect(
			await screen.findByRole("button", { name: "Members, location" }),
		).toBeInTheDocument();
		expect(searchSettings).toHaveBeenCalledTimes(2);
	});

	it("prefers name matches over an AI answer given before the list loaded", async () => {
		const user = userEvent.setup();
		const list = Promise.withResolvers<{ sections: typeof SECTIONS }>();
		listSearchableSettings.mockReset();
		listSearchableSettings.mockReturnValue(list.promise);
		searchSettings.mockResolvedValueOnce({ results: [] });
		const { input } = renderSearch();
		await user.type(input, "members{Enter}");
		await waitFor(() => expect(searchSettings).toHaveBeenCalledOnce());
		await act(async () => {
			list.resolve({ sections: SECTIONS });
		});
		expect(
			await screen.findByRole("button", { name: "Members, location" }),
		).toBeInTheDocument();
		expect(screen.queryByText("noResults")).not.toBeInTheDocument();
	});

	it("does not submit a whitespace-only query", async () => {
		const user = userEvent.setup();
		const { input } = renderSearch();
		await user.type(input, "   ");
		expect(
			screen.queryByRole("button", { name: "submit" }),
		).not.toBeInTheDocument();
		fireEvent.submit(screen.getByRole("search", { name: "label" }));
		expect(searchSettings).not.toHaveBeenCalled();
	});

	it("announces progress, then opens one of multiple results by keyboard", async () => {
		const user = userEvent.setup();
		const pending = Promise.withResolvers<{
			results: { id: string; label: string }[];
		}>();
		searchSettings.mockReturnValueOnce(pending.promise);
		checkSettingsDestination.mockResolvedValueOnce({ allowed: true });
		const { input, onOpenSection, announcement } = renderSearch();
		expect(announcement).toBeEmptyDOMElement();
		expect(screen.queryByRole("status")).not.toBeInTheDocument();
		await user.type(input, "  give a teammate access  {Enter}");
		await waitFor(() =>
			expect(announcement).toHaveTextContent("searching"),
		);
		expect(searchSettings).toHaveBeenCalledWith({
			projectId: "project_example",
			organizationId: "org_example",
			query: "give a teammate access",
		});
		await act(async () => {
			pending.resolve({
				results: [
					{ id: "members", label: "Members" },
					{ id: "general", label: "General" },
				],
			});
		});
		const matches = await screen.findByRole("list", { name: "results" });
		expect(within(matches).getAllByRole("button")).toHaveLength(2);
		within(matches)
			.getByRole("button", { name: "Members, location" })
			.focus();
		await user.keyboard("{Enter}");
		await waitFor(() =>
			expect(onOpenSection).toHaveBeenCalledWith("members", undefined),
		);
		expect(checkSettingsDestination).toHaveBeenCalledWith({
			projectId: "project_example",
			organizationId: "org_example",
			sectionId: "members",
		});
	});

	it("announces successful no-match and unavailable responses separately", async () => {
		const user = userEvent.setup();
		searchSettings
			.mockResolvedValueOnce({ results: [] })
			.mockRejectedValueOnce(new Error("provider unavailable"));
		const { input } = renderSearch();
		await user.type(input, "unrelated request{Enter}");
		expect(await screen.findByText("noResults")).toHaveAttribute(
			"aria-live",
			"polite",
		);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(searchSettings).toHaveBeenCalledWith({
			projectId: "project_example",
			organizationId: "org_example",
			query: "unrelated request",
		});
		await user.clear(input);
		await user.type(input, "another request{Enter}");
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"unavailable",
		);
		expect(screen.queryByText("noResults")).not.toBeInTheDocument();
	});

	it("leaves the current section open when a result's access is revoked", async () => {
		const user = userEvent.setup();
		searchSettings.mockResolvedValueOnce({
			results: [{ id: "publishing", label: "Publishing Suite" }],
		});
		checkSettingsDestination.mockRejectedValueOnce(new Error("forbidden"));
		const { input, onOpenSection } = renderSearch();
		await user.type(input, "suggest topics automatically{Enter}");
		await user.click(
			await screen.findByRole("button", { name: /Publishing Suite/ }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"destinationUnavailable",
		);
		expect(onOpenSection).not.toHaveBeenCalled();
	});

	it("keeps late results from appearing under an edited query", async () => {
		const user = userEvent.setup();
		const pending = Promise.withResolvers<{ results: [] }>();
		searchSettings.mockReturnValueOnce(pending.promise);
		const { input } = renderSearch();
		await user.type(input, "an unrelated request{Enter}");
		await waitFor(() => expect(searchSettings).toHaveBeenCalledOnce());
		await user.clear(input);
		await user.type(input, "connect my repository");
		await act(async () => {
			pending.resolve({ results: [] });
		});
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "submit" }),
			).toHaveAttribute("aria-disabled", "false"),
		);
		expect(screen.queryByText("noResults")).not.toBeInTheDocument();
	});

	it("lets newer manual navigation take precedence over a pending result", async () => {
		const user = userEvent.setup();
		const pending = Promise.withResolvers<{ allowed: true }>();
		searchSettings.mockResolvedValueOnce({
			results: [{ id: "knowledge", label: "Knowledge" }],
		});
		checkSettingsDestination.mockReturnValueOnce(pending.promise);
		const { input, navigateManually, onOpenSection } = renderSearch();
		await user.type(input, "sync meeting notes{Enter}");
		const result = await screen.findByRole("button", {
			name: "Knowledge, location",
		});
		await user.click(result);
		await waitFor(() =>
			expect(result).toHaveAttribute("aria-disabled", "true"),
		);
		navigateManually();
		await act(async () => {
			pending.resolve({ allowed: true });
		});
		await waitFor(() =>
			expect(result).toHaveAttribute("aria-disabled", "false"),
		);
		expect(onOpenSection).not.toHaveBeenCalled();
	});
});
