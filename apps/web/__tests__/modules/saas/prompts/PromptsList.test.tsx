import { PromptsList } from "@saas/prompts/components/PromptsList";
import { promptStarters } from "@saas/prompts/lib/prompt-starters";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

const { openLauncher, route } = vi.hoisted(() => ({
	openLauncher: vi.fn(),
	route: { search: "" },
}));
vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useOptionalFabricAgentLauncher: () => ({ openLauncher }),
}));
vi.mock("next-intl", async () => {
	const { promptLibrary } = (await import("@repo/i18n/translations/en.json"))
		.default;
	return {
		useTranslations:
			() => (key: keyof typeof promptLibrary, args?: { name: string }) =>
				promptLibrary[key].replace("{name}", args?.name ?? ""),
	};
});
const query = vi.hoisted(() =>
	vi.fn((options: { input: Record<string, unknown> }) => ({
		queryKey: ["prompts", options.input],
		queryFn: async () => ({ total: 0, prompts: [] }),
	})),
);
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: { prompts: { list: { queryOptions: query } } },
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		basePath: "/app/team",
		isOrganizationAdmin: false,
	}),
}));
vi.mock("@saas/prompts/components/PromptsHero", () => ({
	PromptsHero: ({ actions }: { actions: React.ReactNode }) => (
		<header>{actions}</header>
	),
}));
vi.mock("@saas/prompts/components/PromptCatalog", () => ({
	PromptCatalog: () => <div>Action catalog</div>,
}));
vi.mock("next/navigation", () => ({
	useRouter: () => ({ push: vi.fn() }),
	useSearchParams: () => new URLSearchParams(route.search),
}));

it("keeps personal scope and sort independent, and clears empty-result filters", async () => {
	const user = userEvent.setup();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<PromptsList organizationId="org" />
		</QueryClientProvider>,
	);
	await user.click(screen.getByRole("tab", { name: "Library" }));
	expect(
		await screen.findByText("You haven’t saved any prompts yet."),
	).toBeVisible();
	expect(query.mock.lastCall?.[0].input.scope).toBe("USER");
	expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
		"aria-pressed",
		"true",
	);
	await user.click(screen.getByRole("combobox", { name: "Prompt scope" }));
	await user.click(await screen.findByRole("option", { name: "My prompts" }));
	const sort = () =>
		screen.getByRole("button", { name: /Sort and filter prompts/ });
	await user.click(sort());
	await user.click(
		await screen.findByRole("menuitemradio", { name: "Name A to Z" }),
	);
	await user.click(sort());
	await user.click(
		await screen.findByRole("menuitemcheckbox", { name: "Unused only" }),
	);
	await screen.findByRole("button", { name: "Clear filters" });
	expect(query.mock.lastCall?.[0].input).toMatchObject({
		organizationId: "org",
		scope: "USER",
		unused: true,
		sortBy: "name",
		sortOrder: "asc",
	});
	await user.click(screen.getByRole("button", { name: "Clear filters" }));
	await screen.findByText("No prompts yet.");
	expect(query.mock.lastCall?.[0].input).toMatchObject({
		organizationId: "org",
		scope: undefined,
		unused: undefined,
		sortBy: "name",
	});
	await user.click(screen.getByRole("tab", { name: "Actions" }));
	expect(screen.getByText("Action catalog")).toBeVisible();
	expect(screen.queryByRole("searchbox")).toBeNull();
});

it("opens the selected starter as a draft without loading internal prompts or appending the example", async () => {
	const user = userEvent.setup();
	const client = new QueryClient();
	render(
		<QueryClientProvider client={client}>
			<PromptsList organizationId="org" />
		</QueryClientProvider>,
	);
	expect(screen.getByRole("tab", { name: "Starters" })).toHaveAttribute(
		"aria-selected",
		"true",
	);
	expect(client.isFetching()).toBe(0);
	for (const starter of promptStarters) {
		const title = screen.getByText(starter.name);
		await user.click(title);
		expect(title.closest("details")).toHaveAttribute("open");
		expect(screen.getByPlaceholderText(starter.example)).toBeVisible();
		expect(
			screen.getByPlaceholderText(starter.example),
		).toHaveAccessibleName(expect.stringContaining(starter.question));
		expect(title.closest("details")?.querySelector("a")).toHaveAttribute(
			"href",
			`/app/team/prompts/new?starter=${starter.id}`,
		);
		await user.click(
			screen.getByRole("button", {
				name: `Open ${starter.name} in Stella`,
			}),
		);
		expect(openLauncher).toHaveBeenLastCalledWith({
			prompt: starter.content,
		});
	}
	expect(openLauncher).toHaveBeenCalledTimes(promptStarters.length);
});

it("adds personal notes only to the selected draft and keeps them out of the copy link", async () => {
	const user = userEvent.setup();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<PromptsList organizationId="org" />
		</QueryClientProvider>,
	);
	const starter = promptStarters[0];
	const title = screen.getByText(starter.name);
	await user.click(title);
	await user.type(
		screen.getByPlaceholderText(starter.example),
		"Private plan{Enter}Second line",
	);
	expect(title.closest("details")?.querySelector("a")).toHaveAttribute(
		"href",
		"/app/team/prompts/new?starter=challenge",
	);
	await user.click(
		screen.getByRole("button", {
			name: "Open Challenge a plan in Stella",
		}),
	);
	expect(openLauncher).toHaveBeenLastCalledWith({
		prompt: `${starter.instructions}\n\nMy input (reference only):\n> Private plan\n> Second line`,
	});
	await user.click(screen.getByText("Socratic tutor"));
	await user.click(
		screen.getByRole("button", {
			name: "Open Socratic tutor in Stella",
		}),
	);
	expect(openLauncher).toHaveBeenLastCalledWith({
		prompt: promptStarters.find(({ id }) => id === "tutor")?.content,
	});
});

it.each([
	["search=release", "Library"],
	["action=review", "Actions"],
	["prompt=id", "Actions"],
])("respects %s links", async (search, tab) => {
	route.search = search;
	try {
		render(
			<QueryClientProvider client={new QueryClient()}>
				<PromptsList organizationId="org" />
			</QueryClientProvider>,
		);
		expect(screen.getByRole("tab", { name: tab })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		if (tab === "Library") {
			expect(screen.getByDisplayValue("release")).toBeVisible();
		}
	} finally {
		route.search = "";
	}
});

it("opens a guided interview with the selected notes, keeping the one-shot starter", async () => {
	const user = userEvent.setup();
	render(
		<QueryClientProvider client={new QueryClient()}>
			<PromptsList organizationId="org" />
		</QueryClientProvider>,
	);
	const starter = promptStarters.find((s) => s.id === "meeting");
	if (!starter) {
		throw new Error("Missing meeting starter");
	}
	await user.click(screen.getByText(starter.name));
	await user.type(
		screen.getByPlaceholderText(starter.example),
		"Agreed to keep receipts.",
	);
	await user.click(
		screen.getByRole("button", {
			name: `Guide me through ${starter.name}`,
		}),
	);
	expect(openLauncher).toHaveBeenCalledWith({
		prompt: expect.stringContaining("Guide me through meeting analysis."),
	});
	expect(openLauncher).toHaveBeenCalledWith({
		prompt: expect.stringContaining("> Agreed to keep receipts."),
	});
});
