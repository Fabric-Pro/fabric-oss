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

const { searchSettings, checkSettingsDestination } = vi.hoisted(() => ({
	searchSettings: vi.fn(),
	checkSettingsDestination: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { searchSettings, checkSettingsDestination } },
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

beforeEach(() => {
	searchSettings.mockReset();
	checkSettingsDestination.mockReset();
});

function renderSearch() {
	const client = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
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
		onOpenSection,
		input: screen.getByRole("searchbox", { name: "label" }),
		navigateManually: () => {
			navigationRevision += 1;
		},
	};
}

describe("ProjectSettingsSearch", () => {
	it("does not submit a whitespace-only query", async () => {
		const user = userEvent.setup();
		const { input } = renderSearch();
		await user.type(input, "   ");
		expect(screen.getByRole("button", { name: "submit" })).toBeDisabled();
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
		const { input, onOpenSection } = renderSearch();
		const announcement = screen
			.getByRole("search", { name: "label" })
			.querySelector('[aria-live="polite"]');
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
			expect(onOpenSection).toHaveBeenCalledWith("members"),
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
			).toBeEnabled(),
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
