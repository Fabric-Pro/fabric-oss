import OrganizationStart from "@saas/organizations/components/OrganizationStart";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import OrganizationPage from "../../../../../app/(saas)/app/(organizations)/[organizationSlug]/page";

vi.mock("next-intl", async (loadActual) => {
	const { createTranslator } = await loadActual<typeof import("next-intl")>();
	const { default: messages } = await import(
		"@repo/i18n/translations/en.json"
	);
	return {
		useLocale: () => "en",
		useTranslations: (namespace: string) =>
			createTranslator({ locale: "en", messages, namespace }),
	};
});

const state = vi.hoisted(() => ({
	projects: vi.fn(),
	inbox: vi.fn(),
	guest: false,
	firstProject: vi.fn(),
	open: vi.fn(),
	withLauncher: false,
	unified: true,
	search: "",
}));
vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useOptionalFabricAgentLauncher: () =>
		state.withLauncher
			? { sidebarShortcut: "Ctrl+J", openLauncher: state.open }
			: null,
}));
vi.mock("@shared/lib/orpc-query-utils", () => {
	const list = (name: string, request: typeof state.projects) => ({
		queryOptions: ({ input }: { input: unknown }) => ({
			queryKey: [name, input],
			queryFn: () => request(input),
		}),
	});
	return {
		orpc: {
			projects: { list: list("projects", state.projects) },
			agents: { inbox: { list: list("inbox", state.inbox) } },
		},
	};
});
vi.mock("@repo/database", () => ({
	db: { projectMember: { findFirst: state.firstProject } },
}));
vi.mock("@saas/auth/lib/server", () => ({
	getActiveOrganization: async () => ({
		id: "org",
		name: "Example",
		metadata: null,
	}),
	getSession: async () => ({ user: { id: "viewer" } }),
	isGuestInOrg: async () => state.guest,
}));
vi.mock("next/navigation", () => ({
	redirect: (url: string) => {
		throw new Error(`Redirect to ${url}`);
	},
	useSearchParams: () => new URLSearchParams(state.search),
}));
vi.mock("@saas/organizations/hooks/use-is-guest-in-org", () => ({
	useIsGuestInOrg: () => state.guest,
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => state.unified,
}));
vi.mock("@saas/shared/components/IncidentChip", () => ({
	IncidentChip: () => null,
}));
vi.mock("@saas/shared/components/global-search/GlobalSearch", () => ({
	GlobalSearchTrigger: () => null,
}));
vi.mock("@saas/shared/components/PendingInvitationsBanner", () => ({
	PendingInvitationsBanner: () => <span>Invitations</span>,
}));
vi.mock("@saas/dashboard/components/ProjectInviteWelcomeWidget", () => ({
	ProjectInviteWelcomeWidget: () => <span>Invitations</span>,
}));
vi.mock("@saas/dashboard/components/OrganizationDashboard", () => ({
	OrganizationDashboard: () => <div>Activity dashboard</div>,
}));

const project = {
	id: "p1",
	name: "Order management",
	description: "Restore the last order filters for each team member.",
	_count: { contexts: 6, documents: 2 },
};
const item = {
	id: "r1",
	type: "coding_run",
	status: "needs_review",
	title: "Review the filter change",
	description: "Confirm reset behavior",
	project,
	target: { storyId: "s", loopRunId: "r" },
};

function home() {
	const client = new QueryClient({
		defaultOptions: { queries: { gcTime: 0 } },
	});
	const view = (id: string) => (
		<QueryClientProvider client={client}>
			<OrganizationStart
				organizationId={id}
				organizationSlug={id}
				organizationName="Example team"
			/>
		</QueryClientProvider>
	);
	const result = render(view("example-org"));
	return (id: string) => result.rerender(view(id));
}
beforeEach(() => {
	state.projects
		.mockReset()
		.mockResolvedValue({ projects: [project], total: 9 });
	state.inbox.mockReset().mockResolvedValue({ items: [item] });
	state.search = "";
	state.withLauncher = false;
	state.guest = false;
	state.unified = true;
});
describe("Workspace home", () => {
	it("identifies draft projects", async () => {
		state.projects.mockResolvedValue({
			projects: [{ ...project, status: "DRAFT" }],
			total: 1,
		});
		home();
		expect(
			await screen.findByRole("link", { name: /Order management Draft/ }),
		).toHaveAttribute("href", "/app/example-org/projects/p1");
	});
	it("opens permitted deployments directly and leaves informational rows unlinked", async () => {
		const run = { type: "deployment_execution", status: "needs_review" };
		state.inbox.mockResolvedValue({
			items: [
				{
					...run,
					id: "one",
					title: "Review build",
					target: {
						agentRun: { instanceId: "agent", executionId: "run" },
					},
				},
				{ ...run, id: "two", title: "Other build" },
			],
		});
		home();
		expect(
			await screen.findByRole("link", { name: /Review build/ }),
		).toHaveAttribute(
			"href",
			"/app/example-org/agents?tab=tasks&agentId=agent&agentView=runs&runId=run",
		);
		expect(screen.getByText("Other build").closest("a")).toBeNull();
	});
	it("opens the existing Stella launcher when it is available", async () => {
		state.withLauncher = true;
		home();
		await userEvent.click(
			screen.getByRole("button", { name: "Ask Stella" }),
		);
		expect(state.open).toHaveBeenCalledOnce();
	});
	it("links to real project sources, documents, and the specific approval", async () => {
		home();
		expect(await screen.findByText(project.name)).toBeInTheDocument();
		expect(
			screen.getByRole("link", {
				name: "6 sources for Order management",
			}),
		).toHaveAttribute("href", "/app/example-org/projects/p1?tab=context");
		expect(
			screen.getByRole("link", {
				name: "2 documents for Order management",
			}),
		).toHaveAttribute("href", "/app/example-org/projects/p1?tab=documents");
		expect(
			screen.getByRole("link", { name: "Ask Stella" }),
		).toHaveAttribute("href", "/app/example-org/agents/fabric-ai");
		expect(
			(await screen.findByText(item.title)).closest("a"),
		).toHaveAttribute(
			"href",
			"/app/example-org/projects/p1?loopStory=s&loopRun=r",
		);
		expect(state.projects).toHaveBeenCalledWith({
			organizationId: "example-org",
			limit: 3,
			offset: 0,
			includeDraft: true,
		});
		expect(state.inbox).toHaveBeenCalledWith({
			organizationId: "example-org",
			status: "attention",
			limit: 3,
		});
		expect(
			screen.getByRole("link", { name: "Team activity and metrics" }),
		).toHaveAttribute("href", "/app/example-org?view=activity");
	});
	it("keeps invitations and the activity dashboard available without fetching previews", async () => {
		state.search = "view=activity";
		home();
		expect(
			await screen.findByText("Activity dashboard"),
		).toBeInTheDocument();
		expect(screen.getByText("Invitations")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
			"href",
			"/app/example-org",
		);
		expect(state.projects).not.toHaveBeenCalled();
		expect(state.inbox).not.toHaveBeenCalled();
	});
	it("drops both previews immediately on a change of organization", async () => {
		const change = home();
		await screen.findByText(item.title);
		state.projects.mockResolvedValue({ projects: [], total: 0 });
		state.inbox.mockResolvedValue({ items: [] });
		change("other-org");
		expect(screen.queryByText(project.name)).toBeNull();
		expect(screen.queryByText(item.title)).toBeNull();
		expect(
			await screen.findByText(
				"Create your first project to bring together notes, files and repositories.",
			),
		).toBeInTheDocument();
		expect(
			await screen.findByText("Nothing needs your attention."),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: "New project" }),
		).toHaveAttribute("href", "/app/other-org/projects/new");
	});
	it("retries one failed section and respects the chat rollback", async () => {
		state.projects.mockRejectedValueOnce(new Error("Offline"));
		state.unified = false;
		home();
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn’t load your projects.",
		);
		expect(await screen.findByText(item.title)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Open chat" })).toHaveAttribute(
			"href",
			"/app/example-org/nexus",
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Try again" }),
		);
		expect(await screen.findByText(project.name)).toBeInTheDocument();
		expect(state.inbox).toHaveBeenCalledTimes(1);
	});
	it("does not represent an unavailable inbox as empty", async () => {
		state.inbox.mockRejectedValueOnce(new Error("Offline"));
		home();
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn’t load your inbox.",
		);
		expect(screen.queryByText("Nothing needs your attention.")).toBeNull();
		expect(await screen.findByText(project.name)).toBeInTheDocument();
	});
	it("redirects a guest to an active, accepted project", async () => {
		state.guest = true;
		state.firstProject.mockResolvedValueOnce({ projectId: "active" });
		await expect(
			OrganizationPage({
				params: Promise.resolve({ organizationSlug: "example-org" }),
			}),
		).rejects.toThrow("Redirect to /app/example-org/projects/active");
	});
	it("skips deleted projects and shows guests invitations without organization queries", async () => {
		state.guest = true;
		state.firstProject.mockResolvedValueOnce(null);
		render(
			await OrganizationPage({
				params: Promise.resolve({ organizationSlug: "example-org" }),
			}),
		);
		expect(state.firstProject).toHaveBeenLastCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({
					project: { organizationId: "org", deletedAt: null },
					userId: "viewer",
					acceptedAt: { not: null },
					OR: [
						{ expiresAt: null },
						{ expiresAt: { gt: expect.any(Date) } },
					],
				}),
			}),
		);
		expect(screen.getByText("Invitations")).toBeVisible();
		expect(
			screen.getByRole("heading", { name: "No shared projects yet" }),
		).toBeVisible();
		expect(screen.queryByRole("link", { name: "New project" })).toBeNull();
		expect(state.projects).not.toHaveBeenCalled();
		expect(state.inbox).not.toHaveBeenCalled();
	});
});
