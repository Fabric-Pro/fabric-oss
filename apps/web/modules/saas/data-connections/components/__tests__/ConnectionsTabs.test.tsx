import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConnectionsTabs } from "../ConnectionsTabs";

const state = vi.hoisted(() => ({
	childFails: false,
	search: "",
	credentialManager: false,
}));

const mockReplace = vi.fn();

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		replace: mockReplace,
		push: vi.fn(),
		prefetch: vi.fn(),
	}),
	usePathname: () => "/app/example-org/connections",
	useSearchParams: () => new URLSearchParams(state.search),
}));

vi.mock("@saas/mcp/components/McpServersView", () => ({
	McpServersView: ({
		initialRegistrySearch,
		onServerParamConsumed,
	}: {
		initialRegistrySearch?: string;
		onServerParamConsumed?: () => void;
	}) => (
		<div data-testid="mcp-servers-view" data-search={initialRegistrySearch}>
			<button
				type="button"
				data-testid="consume-btn"
				onClick={() => onServerParamConsumed?.()}
			>
				Consume
			</button>
		</div>
	),
}));

vi.mock("@saas/get-started/components/PageTourButton", () => ({
	PageTourButton: ({ pageId }: { pageId: string }) => (
		<span data-testid="page-tour" data-page-id={pageId} />
	),
}));

// The tabs component reads CREDENTIAL_MANAGER itself; every other flag is off.
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: (key: string) =>
		key === "CREDENTIAL_MANAGER" ? state.credentialManager : false,
}));

vi.mock("@saas/credential-manager/components/SavedCredentialsView", () => ({
	SavedCredentialsView: ({ organizationId }: { organizationId: string }) => (
		<div data-testid="credentials-view" data-org={organizationId} />
	),
}));

vi.mock("../ConnectionsPageContent", () => ({
	ConnectionsPageContent: () => (
		<div data-testid={state.childFails ? "child-error" : "child"} />
	),
}));
const renderTabs = () =>
	render(
		<ConnectionsTabs
			settingsBasePath="/app/example-org/settings/integrations"
			apiKeysHref="/app/example-org/settings/api-keys"
			organizationId="org_example"
		/>,
	);

describe("ConnectionsTabs", () => {
	beforeEach(() => {
		mockReplace.mockReset();
		state.childFails = false;
		state.search = "";
		state.credentialManager = false;
	});

	// Covers AC6. This pins behavior that already ships — the heading was
	// renamed before this ticket — so that it cannot silently revert.
	it("renders the page heading as Connections", () => {
		renderTabs();

		expect(
			screen.getByRole("heading", { level: 1, name: "Connections" }),
		).toBeInTheDocument();
	});

	it("opens directly on the app directory with setup guidance tucked away", () => {
		renderTabs();
		expect(
			screen.queryByText(/Connections let Fabric agents|Quick setup/i),
		).toBeNull();
		expect(screen.queryByRole("link", { name: "API key" })).toBeNull();
		const control = screen.getByRole("group", { name: "Connection type" });
		expect(
			control.compareDocumentPosition(screen.getByTestId("child")) &
				Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
	});
	// Integrations remains a real sub-kind of Connections. Guards it against
	// being swept up in the destination rename.
	it("still offers All, Integrations and MCP servers as connection types", () => {
		renderTabs();

		const control = screen.getByRole("group", { name: "Connection type" });

		expect(control).toHaveTextContent("All");
		expect(control).toHaveTextContent("Integrations");
		expect(control).toHaveTextContent("MCP servers");
	});

	it("hides the Credentials tab while the credential manager is off, even when linked", () => {
		state.search = "tab=credentials";
		renderTabs();

		const control = screen.getByRole("group", { name: "Connection type" });
		expect(control).not.toHaveTextContent("Credentials");
		expect(
			screen.queryByTestId("credentials-view"),
		).not.toBeInTheDocument();
		expect(screen.getByTestId("child")).toBeInTheDocument();
	});

	it("shows the Credentials tab and its view for the organization when the credential manager is on", () => {
		state.credentialManager = true;
		state.search = "tab=credentials";
		renderTabs();

		const control = screen.getByRole("group", { name: "Connection type" });
		expect(
			within(control).getByRole("button", { name: "Credentials" }),
		).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByTestId("credentials-view")).toHaveAttribute(
			"data-org",
			"org_example",
		);
		expect(screen.queryByTestId("child")).not.toBeInTheDocument();
	});

	it("keeps tabs and on-demand guidance available on a catalogue failure", async () => {
		state.childFails = true;
		renderTabs();
		expect(screen.getByTestId("child-error")).toBeInTheDocument();
		expect(
			screen.getByRole("group", { name: "Connection type" }),
		).toBeVisible();
		await userEvent.click(
			screen.getByRole("button", { name: "Connections help" }),
		);
		const hint = await screen.findByRole("dialog");
		expect(hint).toHaveTextContent(/GitHub or Slack/);
		expect(hint).toHaveTextContent(/Model Context Protocol/);
		await userEvent.keyboard("{Escape}");
		expect(screen.queryByRole("dialog")).toBeNull();
	});
	// The header's compass opens "this page's" tour, and this route stands in
	// for two pages. The id is pinned per tab because a single constant is both
	// the easy edit and the bug: it showed the integrations walkthrough to
	// someone reading the MCP tab, and left the mcp-servers tour with no
	// launcher at all once /mcp-servers became a redirect.
	const pageTourId = () =>
		screen.getByTestId("page-tour").getAttribute("data-page-id");

	it("launches the integrations tour on the default view", () => {
		renderTabs();

		expect(pageTourId()).toBe("integrations");
	});

	it("launches the integrations tour on the Integrations tab", () => {
		state.search = "tab=integrations";
		renderTabs();

		expect(pageTourId()).toBe("integrations");
	});

	it("launches the MCP servers tour on the MCP servers tab", () => {
		state.search = "tab=mcp";
		renderTabs();

		expect(pageTourId()).toBe("mcp-servers");
	});

	it("shows only the server manager on the MCP tab, independent of catalogue loading", () => {
		state.search = "tab=mcp";
		renderTabs();
		expect(screen.getByTestId("mcp-servers-view")).toBeVisible();
		expect(screen.queryByTestId("child")).toBeNull();
	});

	it("passes server query parameter down to McpServersView", () => {
		state.search = "tab=mcp&server=PostgreSQL";
		renderTabs();

		const mcpView = screen.getByTestId("mcp-servers-view");
		expect(mcpView).toHaveAttribute("data-search", "PostgreSQL");
	});

	it("clears server query param with scroll: false when consumed", async () => {
		const user = userEvent.setup();
		state.search = "tab=mcp&server=PostgreSQL";
		renderTabs();

		const consumeBtn = screen.getByTestId("consume-btn");
		await user.click(consumeBtn);

		expect(mockReplace).toHaveBeenCalledWith(
			"/app/example-org/connections?tab=mcp",
			{ scroll: false },
		);
	});

	it("keeps the external API key link and endpoint together in help", async () => {
		renderTabs();
		await userEvent.click(
			screen.getByRole("button", { name: "Connections help" }),
		);
		const apiKeyLink = screen.getByRole("link", { name: "API key" });
		expect(apiKeyLink).toHaveAttribute(
			"href",
			"/app/example-org/settings/api-keys",
		);

		const endpoint = screen.getByText("https://fabric.pro/mcp");
		expect(endpoint).toBeInTheDocument();

		expect(endpoint.closest("a")).toBeNull();
	});
});
