import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkspaceSetup } from "../WorkspaceSetup";

const org = {
	organizationId: "example-org",
	organizationName: "Example",
	basePath: "/app/example",
	isOrganizationAdmin: true,
	userRole: "owner" as string | null,
	isGuest: false,
	isResolvingOrganization: false,
};
const catalog = vi.fn();
const status = vi.fn();
const test = vi.fn();
const tools = vi.fn();
vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { id: "member", name: "Alex Example" } }),
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => org,
}));
vi.mock("@saas/organizations/hooks/use-active-organization", () => ({
	useActiveOrganization: () => ({}),
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => false,
}));
vi.mock("@saas/mcp/lib/fabric-tool-client", () => ({
	issueCommentConnections: () => tools(),
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		aiConfig: {
			resolution: { getStatus: () => status() },
			models: { listAvailable: () => catalog() },
			providers: { testSavedConnection: (input: unknown) => test(input) },
		},
		workflows: {
			integrations: { listStatus: async () => ({ integrations: [] }) },
		},
		dataConnections: { list: async () => ({ connections: [] }) },
	},
}));
vi.mock("@saas/settings/components/OrgAiProvidersSettingsForm", () => ({
	OrgAiProvidersSettingsForm: () => <span>Shared provider form</span>,
}));
vi.mock("@saas/projects/components/RepositoryImportForm", () => ({
	RepositoryImportForm: ({
		setup,
	}: {
		setup: {
			choosing: boolean;
			onPreview: () => void;
			onCreated: () => void;
		};
	}) => (
		<div>
			<input aria-label="Repository" />
			{setup.choosing ? (
				<button type="button" onClick={setup.onPreview}>
					Preview
				</button>
			) : (
				<button type="button" onClick={setup.onCreated}>
					Create
				</button>
			)}
		</div>
	),
}));
function mount() {
	const dismiss = vi.fn();
	const tour = vi.fn();
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const view = render(
		<QueryClientProvider client={client}>
			<WorkspaceSetup
				fallback={<div>Tour only</div>}
				onDismiss={dismiss}
				onStartTour={tour}
			/>
		</QueryClientProvider>,
	);
	return { ...view, dismiss, tour };
}
function click(name: string) {
	fireEvent.click(screen.getByRole("button", { name }));
}
function withoutCode() {
	click("Get started");
	click("Continue without a repository");
	click("Continue");
}
beforeEach(() => {
	sessionStorage.clear();
	vi.clearAllMocks();
	Object.assign(org, {
		isGuest: false,
		userRole: "owner",
		isOrganizationAdmin: true,
		organizationId: "example-org",
	});
	tools.mockResolvedValue([]);
	status.mockResolvedValue({ canResolveProvider: false });
	catalog.mockResolvedValue({
		configuredProviders: [],
		models: [],
		chatgptPlan: null,
	});
});
it("offers the tour without querying private connections for a guest or unresolved membership", () => {
	org.userRole = null;
	const first = mount();
	expect(screen.getByText("Tour only")).toBeTruthy();
	first.unmount();
	org.userRole = "member";
	org.isGuest = true;
	mount();
	expect(screen.getByText("Tour only")).toBeTruthy();
	expect(status).not.toHaveBeenCalled();
});
it("keeps viewers on the tour without setup permissions", () => {
	org.userRole = "viewer";
	org.isOrganizationAdmin = false;
	mount();
	expect(screen.getByText("Tour only")).toBeTruthy();
	expect(tools).not.toHaveBeenCalled();
	expect(status).not.toHaveBeenCalled();
});
it("offers separate team setup when an admin uses a personal key", async () => {
	status.mockResolvedValue({
		canResolveProvider: true,
		resolvedProvider: "OPENAI_DIRECT",
		resolvedProviderSource: "user",
		hasOrgConfig: false,
	});
	mount();
	withoutCode();
	await screen.findByText(/personal account/);
	expect(screen.queryByText("Shared provider form")).toBeNull();
	click("Connect a provider for the team");
	await screen.findByText("Shared provider form");
	expect(screen.queryByText("Test connection")).toBeNull();
});
it("keeps the repository preview in memory through ticket and AI setup and waits for creation", async () => {
	const { dismiss } = mount();
	expect(screen.getByText("Hi Alex.")).toBeTruthy();
	expect(tools).not.toHaveBeenCalled();
	click("Get started");
	click("GitHub");
	const input = await screen.findByLabelText("Repository");
	fireEvent.change(input, { target: { value: "example/project" } });
	click("Preview");
	expect(
		screen.getByRole("link", { name: /GitHub tools/ }).getAttribute("href"),
	).toContain("server=github-remote");
	expect(screen.queryByRole("link", { name: /Linear/ })).toBeNull();
	expect(status).not.toHaveBeenCalled();
	click("Continue");
	await screen.findByText("Shared provider form");
	click("Review your project");
	expect(screen.getByDisplayValue("example/project")).toBe(input);
	expect(dismiss).not.toHaveBeenCalled();
	expect(sessionStorage.getItem("workspace-setup:member:example-org")).toBe(
		"GITHUB",
	);
	click("Create");
	expect(dismiss).toHaveBeenCalledOnce();
	expect(
		sessionStorage.getItem("workspace-setup:member:example-org"),
	).toBeNull();
});
it("resumes optional setup in this tab only for the same workspace, and skips repository steps going back", async () => {
	org.isOrganizationAdmin = false;
	org.userRole = "member";
	const first = mount();
	withoutCode();
	await screen.findByText(/Connect your own provider/);
	expect(screen.queryByText("Shared provider form")).toBeNull();
	expect(
		screen
			.getByRole("link", { name: /AI providers and other/ })
			.getAttribute("href"),
	).toBe("/app/example/settings/ai-providers?tab=personal");
	click("Finish later");
	expect(first.dismiss).toHaveBeenCalledOnce();
	first.unmount();
	org.organizationId = "other-org";
	const other = mount();
	expect(screen.getByText("Hi Alex.")).toBeTruthy();
	other.unmount();
	org.organizationId = "example-org";
	mount();
	await screen.findByText(/Connect your own provider/);
	click("Back");
	click("Back");
	expect(screen.getByText("Where is your code?")).toBeTruthy();
});
it("distinguishes outage, configured, failed test and successful test", async () => {
	catalog.mockRejectedValueOnce(new Error("offline"));
	status.mockResolvedValue({
		canResolveProvider: true,
		resolvedProvider: "OPENAI_DIRECT",
		resolvedProviderSource: "organization",
	});
	test.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({
		success: true,
	});
	mount();
	withoutCode();
	fireEvent.click(await screen.findByText("Try again"));
	await screen.findByText("Test connection");
	expect(test).not.toHaveBeenCalled();
	click("Test connection");
	await screen.findByText(/Test failed/);
	expect(test).toHaveBeenCalledWith({
		provider: "OPENAI_DIRECT",
		organizationId: "example-org",
	});
	click("Test connection");
	await screen.findByText("Connection verified");
});
it("prioritizes the serving plan over the saved key", async () => {
	catalog.mockResolvedValue({
		configuredProviders: [],
		models: [],
		chatgptPlan: {
			models: [{ isDefault: true, displayName: "Example plan model" }],
		},
	});
	status.mockResolvedValue({
		canResolveProvider: true,
		resolvedProvider: "CUSTOM",
		resolvedProviderSource: "organization",
	});
	mount();
	withoutCode();
	await waitFor(() =>
		expect(screen.getByText(/Example plan model/)).toBeTruthy(),
	);
	expect(screen.queryByText("Test connection")).toBeNull();
});

vi.mock("next-intl", async (loadActual) => {
	const { createTranslator } = await loadActual<typeof import("next-intl")>();
	const { default: messages } = await import(
		"@repo/i18n/translations/en.json"
	);
	return {
		useTranslations: (namespace: string) =>
			createTranslator({ locale: "en", messages, namespace }),
	};
});
