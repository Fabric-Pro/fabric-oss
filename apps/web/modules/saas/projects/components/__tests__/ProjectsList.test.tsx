import en from "@repo/i18n/translations/en.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectsList } from "../ProjectsList";

const m = vi.hoisted(() => ({
	list: vi.fn(),
	role: "owner",
	admin: false,
	confirm: vi.fn(),
}));
vi.mock("next-intl", async () => {
	const actual =
		await vi.importActual<typeof import("next-intl")>("next-intl");
	return {
		...actual,
		useTranslations: (namespace: string) =>
			actual.createTranslator({ locale: "en", messages: en, namespace }),
		useFormatter: () => actual.createFormatter({ locale: "en" }),
	};
});
vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { id: "owner" } }),
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "example",
		basePath: "/app/example",
		userRole: m.role,
	}),
	useOrganizationSlug: () => "example",
	useOrganizationId: () => "example",
}));
vi.mock("@saas/shared/components/ConfirmationAlertProvider", () => ({
	useConfirmationAlert: () => ({ confirm: m.confirm }),
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: (name: string) => m.admin && name === "REPORT_SUITE_V2",
}));
vi.mock("@saas/get-started/components/PageTourButton", () => ({
	PageTourButton: () => null,
}));
vi.mock("./../DraftProjectBanner", () => ({ DraftProjectBanner: () => null }));
vi.mock("@saas/projects/components/ProjectFavoriteToggle", () => ({
	ProjectFavoriteToggle: () => <span>Favorite</span>,
}));
vi.mock("@shared/lib/orpc-client", () => ({ orpcClient: {} }));
vi.mock("@shared/lib/orpc-query-utils", () => {
	const query = (key: string) => ({
		queryOptions: ({ input }: { input: unknown } = { input: null }) => ({
			queryKey: [key, input],
			queryFn: async () =>
				key === "capabilities"
					? { isOrganizationAdmin: true }
					: m.list(input, key),
		}),
	});
	return {
		orpc: {
			projects: { list: query("mine"), listGuest: query("guests") },
			reports: {
				capabilities: query("capabilities"),
				organizationProjects: query("organization"),
			},
		},
	};
});

const project = {
	id: "pickup",
	userId: "owner",
	status: "ACTIVE",
	name: "Store pickup",
	updatedAt: "2026-01-01",
	_count: { documents: 2, contexts: 4 },
};
const data = { projects: [project], total: 1, statusCounts: { ACTIVE: 1 } };
function show(searchParams = "") {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	render(
		<NuqsTestingAdapter hasMemory searchParams={searchParams}>
			<QueryClientProvider client={client}>
				<ProjectsList />
			</QueryClientProvider>
		</NuqsTestingAdapter>,
	);
	return userEvent.setup();
}
beforeEach(() => {
	m.role = "owner";
	m.admin = false;
	m.list.mockReset().mockResolvedValue(data);
});
afterEach(() => {
	cleanup();
	sessionStorage.clear();
});
it("offers one create action without empty filters and view controls", async () => {
	m.list.mockResolvedValue({ projects: [], total: 0 });
	show();
	await screen.findByText("No projects yet");
	expect(screen.getAllByRole("link", { name: "New project" })).toHaveLength(
		1,
	);
	expect(
		screen.getByRole("link", { name: "New project" }).getAttribute("href"),
	).toBe("/app/example/projects/new");
	expect(screen.queryByRole("searchbox")).toBeNull();
	expect(screen.queryByRole("button", { name: "Grid view" })).toBeNull();
});
it("shows viewers how to get access instead of offering project creation", async () => {
	m.role = "viewer";
	m.list.mockResolvedValue({ projects: [], total: 0 });
	show();
	await screen.findByText("Ask a project owner to invite you.");
	expect(screen.queryByText("New project")).toBeNull();
});
it("retries failed lists without reporting an empty team", async () => {
	m.list.mockRejectedValueOnce(new Error("Unavailable"));
	const user = show();
	await screen.findByRole("alert");
	expect(screen.queryByText("No projects yet")).toBeNull();
	await user.click(screen.getByText("Try again"));
	await screen.findByText("Store pickup");
});
it("opens the same sources and documents from either view and supports keyboard actions", async () => {
	const user = show();
	for (const layout of ["List view", "Grid view"]) {
		await user.click(await screen.findByRole("button", { name: layout }));
		expect(screen.getByText("4 sources").getAttribute("href")).toBe(
			"/app/example/projects/pickup?tab=context",
		);
		expect(screen.getByText("2 documents").getAttribute("href")).toBe(
			"/app/example/projects/pickup?tab=documents",
		);
		expect(
			screen
				.getByRole("link", { name: "Store pickup" })
				.getAttribute("href"),
		).toBe("/app/example/projects/pickup");
	}
	const menu = screen.getByRole("button", {
		name: "Actions for Store pickup",
	});
	menu.focus();
	await user.keyboard("{Enter}");
	await screen.findByRole("menuitem", { name: "Move to trash" });
	await user.keyboard("{Escape}");
	expect(m.confirm).not.toHaveBeenCalled();
});
it("keeps search available for zero results and clears filters in one step", async () => {
	m.list.mockImplementation(({ search }) =>
		search ? { projects: [], total: 0 } : data,
	);
	const user = show("?q=missing&status=ACTIVE");
	await screen.findByText("No matching projects");
	expect(screen.getByRole("searchbox")).toBeTruthy();
	await user.click(screen.getByText("Clear filters"));
	await screen.findByText("Store pickup");
	expect(m.list).toHaveBeenLastCalledWith(
		expect.objectContaining({
			offset: 0,
			search: undefined,
			status: undefined,
		}),
		"mine",
	);
});
it("loads pages past the first 50 and resets the offset on status change", async () => {
	m.list.mockResolvedValue({ ...data, total: 51 });
	const user = show("?page=2");
	await screen.findByText("Store pickup");
	expect(m.list).toHaveBeenCalledWith(
		expect.objectContaining({ offset: 50 }),
		"mine",
	);
	await user.click(screen.getByRole("button", { name: /Filter by status/ }));
	await user.click(
		await screen.findByRole("menuitemradio", { name: /Active/ }),
	);
	await waitFor(() =>
		expect(m.list).toHaveBeenLastCalledWith(
			expect.objectContaining({ status: "ACTIVE", offset: 0 }),
			"mine",
		),
	);
});
it("hides context and membership actions for reports-only results", async () => {
	m.admin = true;
	sessionStorage.setItem("fabric-projects-show-all-example", "true");
	m.list.mockImplementation((_input, key) =>
		key === "mine"
			? { projects: [], total: 0 }
			: { projects: [{ ...project, userId: "other" }], total: 1 },
	);
	show();
	await screen.findByText("Reports only");
	expect(screen.queryByText("4 sources")).toBeNull();
	expect(screen.queryByText("Favorite")).toBeNull();
	expect(screen.queryByTitle("Select projects")).toBeNull();
});
