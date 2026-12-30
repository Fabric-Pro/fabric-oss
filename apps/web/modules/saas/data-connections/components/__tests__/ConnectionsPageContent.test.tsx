/**
 * Tests for the integrations catalog page (`ConnectionsPageContent`).
 *
 * Coverage
 * --------
 * - The Databricks Vector Search card (an action-only plugin with no
 *   `DataConnectionProvider` enum value) renders in the grid and deep-links
 *   to the actions setup page.
 * - Connected state reflects `workflows.integrations.listStatus` credentials.
 * - Text search and the capability filter chips narrow the grid down to
 *   (or away from) the Databricks card, same as the data-provider cards.
 * - The "actions connected" count badge includes action-only providers.
 * - List-level copy (loading, error, empty state, search placeholder) names
 *   the mixed catalogue "connections", not "integrations" — the list holds
 *   both integration providers and MCP registry tiles. The
 *   `data-onboarding-target="integrations-*"` anchors keep their frozen
 *   identifiers, so one test pins the search anchor against a tidy-up rename.
 *
 * The page composes several unrelated systems (organization context,
 * connections, workflow integrations, provider health), so we mock at the
 * boundary: `useOrganizationContext`, `useConnections`, `useProviderHealth`,
 * `useMonitoringFeatureFlag`, and `orpcClient.workflows.integrations.listStatus`.
 * `@tanstack/react-query` is left real (wrapped in a `QueryClientProvider`)
 * so the workflow-integration-status query resolves asynchronously like it
 * does in the app.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
	mockUseOrganizationContext,
	mockUseMonitoringFeatureFlag,
	mockUseProviderHealth,
	mockUseConnections,
} = vi.hoisted(() => ({
	mockUseOrganizationContext: vi.fn(),
	mockUseMonitoringFeatureFlag: vi.fn(),
	mockUseProviderHealth: vi.fn(),
	mockUseConnections: vi.fn(),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => mockUseOrganizationContext(),
}));

vi.mock("@saas/shared/lib/use-monitoring-feature-flag", () => ({
	useMonitoringFeatureFlag: (flag: string) =>
		mockUseMonitoringFeatureFlag(flag),
}));

vi.mock("../../hooks/useProviderHealth", () => ({
	useProviderHealth: (...args: unknown[]) => mockUseProviderHealth(...args),
}));

vi.mock("../../hooks/useConnections", () => ({
	useConnections: (...args: unknown[]) => mockUseConnections(...args),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		workflows: {
			integrations: {
				listStatus: vi.fn(),
			},
		},
		mcp: {
			registry: {
				list: vi.fn(),
			},
		},
		integrations: {
			oauth: {
				isConfigured: vi.fn(),
			},
		},
	},
}));

import type { FeatureFlagKey } from "@repo/utils/feature-flag-registry";
import { FeatureFlagProvider } from "@saas/shared/components/FeatureFlagProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import {
	getProviderMetadata,
	HIDDEN_INTEGRATION_PROVIDERS,
} from "../../lib/providers";
import { ConnectionsPageContent } from "../ConnectionsPageContent";

const listIntegrationsMock = orpcClient.workflows.integrations
	.listStatus as unknown as ReturnType<typeof vi.fn>;
const listMcpRegistryMock = orpcClient.mcp.registry
	.list as unknown as ReturnType<typeof vi.fn>;
const isConfiguredMock = orpcClient.integrations.oauth
	.isConfigured as unknown as ReturnType<typeof vi.fn>;

function renderWithClient(
	ui: ReactNode,
	flags: Partial<Record<FeatureFlagKey, boolean>> = {
		LINEAR_INTEGRATION: false,
	},
) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false, refetchOnWindowFocus: false },
		},
	});
	return render(ui, {
		wrapper: ({ children }) => (
			<QueryClientProvider client={client}>
				<FeatureFlagProvider
					value={flags as Record<FeatureFlagKey, boolean>}
				>
					{children}
				</FeatureFlagProvider>
			</QueryClientProvider>
		),
	});
}

function renderPageWithToolbar(
	props: { requestConnectionEnabled?: boolean } = {},
) {
	mockUseOrganizationContext.mockReturnValue({
		organizationId: "org-example",
	});
	mockUseMonitoringFeatureFlag.mockReturnValue(false);
	mockUseProviderHealth.mockReturnValue({
		byProviderKey: {},
		rows: [],
		isLoading: false,
		isError: false,
	});
	mockUseConnections.mockReturnValue({
		data: [],
		isLoading: false,
		error: null,
	});
	listIntegrationsMock.mockResolvedValue({ integrations: [] });

	return renderWithClient(
		<ConnectionsPageContent
			settingsBasePath="/app/settings/integrations"
			apiKeysHref="/app/example-org/settings/api-keys"
			{...props}
		/>,
	);
}

function renderPage(
	integrations: Array<{
		provider: string;
		hasCredentials: boolean;
		name?: string;
		connectionState?: "connected" | "needs-reconnect" | "not-connected";
	}> = [],
	connectionsState: {
		refetch?: () => void;
		data: unknown[];
		isLoading: boolean;
		error: unknown;
	} = { data: [], isLoading: false, error: null },
	flags: Partial<Record<FeatureFlagKey, boolean>> = {
		LINEAR_INTEGRATION: false,
	},
) {
	mockUseOrganizationContext.mockReturnValue({
		organizationId: "org-example",
	});
	mockUseMonitoringFeatureFlag.mockReturnValue(false);
	mockUseProviderHealth.mockReturnValue({
		byProviderKey: {},
		rows: [],
		isLoading: false,
		isError: false,
	});
	mockUseConnections.mockReturnValue(connectionsState);
	listIntegrationsMock.mockResolvedValue({ integrations });

	return renderWithClient(
		<ConnectionsPageContent
			settingsBasePath="/app/settings/integrations"
			apiKeysHref="/app/example-org/settings/api-keys"
		/>,
		flags,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("ConnectionsPageContent — Databricks Vector Search catalog card", () => {
	it("links the Gmail card to provider settings even without an action plugin", async () => {
		renderPage([{ provider: "GMAIL", hasCredentials: true }]);
		expect(
			await screen.findByRole("link", { name: /Gmail/i }),
		).toHaveAttribute("href", expect.stringContaining("/providers/GMAIL"));
	});

	it("renders the Databricks card deep-linking to the actions setup page", async () => {
		renderPage();

		const link = await screen.findByRole("link", {
			name: /Databricks Vector Search/i,
		});
		expect(link).toHaveAttribute(
			"href",
			expect.stringContaining("/actions/DATABRICKS_VECTOR_SEARCH"),
		);
	});

	it("shows Not connected when no Databricks credentials exist", async () => {
		renderPage();

		const link = await screen.findByRole("link", {
			name: /Databricks Vector Search/i,
		});
		expect(within(link).getByText("Not connected")).toBeInTheDocument();
	});

	it("shows Connected when the Databricks integration has credentials", async () => {
		renderPage([
			{ provider: "DATABRICKS_VECTOR_SEARCH", hasCredentials: true },
		]);

		await waitFor(() => {
			expect(screen.getByText("Connected")).toBeInTheDocument();
		});
	});

	it("filters the grid to the Databricks card when searching 'databricks'", async () => {
		const user = userEvent.setup();
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		await user.type(
			screen.getByPlaceholderText("Search connections"),
			"databricks",
		);

		expect(
			screen.getByRole("link", { name: /Databricks Vector Search/i }),
		).toBeInTheDocument();
	});

	it("shows the empty state for a query that matches nothing", async () => {
		const user = userEvent.setup();
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		await user.type(
			screen.getByPlaceholderText("Search connections"),
			"zzzz",
		);

		expect(
			screen.getByText("No connections match your current filters."),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("link", { name: /Databricks Vector Search/i }),
		).not.toBeInTheDocument();
	});

	it("hides the Databricks card under the Search capability filter", async () => {
		const user = userEvent.setup();
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		await user.click(screen.getByRole("button", { name: "Filters" }));
		await user.click(screen.getByRole("button", { name: "Search" }));
		await user.keyboard("{Escape}");

		expect(
			screen.queryByRole("link", { name: /Databricks Vector Search/i }),
		).not.toBeInTheDocument();
	});

	it("shows the Databricks card under Actions only when connected", async () => {
		const user = userEvent.setup();
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		await user.click(screen.getByRole("button", { name: "Filters" }));
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{Escape}");

		expect(
			screen.queryByRole("link", { name: /Databricks Vector Search/i }),
		).not.toBeInTheDocument();
	});

	it("shows the Databricks card under Actions when connected", async () => {
		const user = userEvent.setup();
		renderPage([
			{ provider: "DATABRICKS_VECTOR_SEARCH", hasCredentials: true },
		]);

		await waitFor(() => {
			expect(screen.getByText("Connected")).toBeInTheDocument();
		});

		await user.click(screen.getByRole("button", { name: "Filters" }));
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{Escape}");

		expect(
			screen.getByRole("link", { name: /Databricks Vector Search/i }),
		).toBeInTheDocument();
	});

	it("counts Databricks in the 'actions connected' badge when connected", async () => {
		renderPage([
			{ provider: "DATABRICKS_VECTOR_SEARCH", hasCredentials: true },
		]);

		await waitFor(() => {
			expect(screen.getByText("1 actions connected")).toBeInTheDocument();
		});
	});

	it("lists the Databricks card under Knowledge & Docs", async () => {
		renderPage();

		const heading = await screen.findByRole("button", {
			name: "Knowledge & Docs",
		});
		const group = heading.parentElement as HTMLElement;
		expect(
			within(group).getByRole("link", {
				name: /Databricks Vector Search/i,
			}),
		).toBeInTheDocument();
	});

	it("no longer renders a separate Action integrations heading", async () => {
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });
		expect(
			screen.queryByRole("button", { name: "Action integrations" }),
		).not.toBeInTheDocument();
	});
});

describe("ConnectionsPageContent — GitLab that needs a reconnect", () => {
	it("shows the GitLab card as needing a reconnect, not as not connected", async () => {
		renderPage([
			{
				provider: "GITLAB",
				hasCredentials: false,
				connectionState: "needs-reconnect",
			},
		]);

		const link = await screen.findByRole("link", { name: /GitLab/i });
		await waitFor(() => {
			expect(within(link).getByText("Reconnect")).toBeInTheDocument();
		});
		expect(within(link).getByText("needed")).toBeInTheDocument();
		expect(
			within(link).queryByText("Not connected"),
		).not.toBeInTheDocument();
	});

	it("shows a working GitLab connection without the reconnect chip", async () => {
		renderPage([
			{
				provider: "GITLAB",
				hasCredentials: true,
				connectionState: "connected",
			},
		]);

		const link = await screen.findByRole("link", { name: /GitLab/i });
		await waitFor(() => {
			expect(
				within(link).queryByText("Not connected"),
			).not.toBeInTheDocument();
		});
		expect(within(link).queryByText("Reconnect")).not.toBeInTheDocument();
	});
});

/**
 * Every kind of record that feeds the GitLab tile and the header counts,
 * each present on its own. The tile and the counts must match the person's
 * own GitLab state (`connectionState` on their personal row), whatever else
 * the lists hold.
 */
describe("ConnectionsPageContent — GitLab follows the person's own connection", () => {
	const gitlabTile = async () =>
		screen.findByRole("link", { name: /GitLab/i });
	const header = () => screen.getByText(/search connected/).parentElement;

	// The three GitLab rows the integration list returns without a state:
	// none is the person's connection, and all keep their raw credentials.
	it.each([
		["a workflow-scoped GitLab credential", "GitLab (workflow)"],
		["the GitLab OAuth app row", "GITLAB_OAUTH_APP"],
		["another member's personal GitLab row", "GitLab: other-member"],
	])(
		"shows GitLab as not connected when the only GitLab record is %s",
		async (_kind, name) => {
			renderPage([{ provider: "GITLAB", name, hasCredentials: true }]);

			const link = await gitlabTile();
			await waitFor(() => {
				expect(
					within(link).getByText("Not connected"),
				).toBeInTheDocument();
			});
			expect(
				within(link).queryByText("Partly connected"),
			).not.toBeInTheDocument();
			expect(
				within(link).queryByText("Connected"),
			).not.toBeInTheDocument();
			expect(header()).toHaveTextContent("0 actions connected");
		},
	);

	it.each([
		// Actions only, no search source: the tile's existing "partly".
		["connected", "Partly connected", "1 actions connected"],
		["not-connected", "Not connected", "0 actions connected"],
	] as const)(
		"shows the person's own GitLab row as %s",
		async (connectionState, label, actions) => {
			renderPage([
				{
					provider: "GITLAB",
					name: "GitLab: example-user",
					hasCredentials: connectionState === "connected",
					connectionState,
				},
			]);

			const link = await gitlabTile();
			await waitFor(() => {
				expect(within(link).getByText(label)).toBeInTheDocument();
			});
			await waitFor(() => {
				expect(header()).toHaveTextContent(actions);
			});
		},
	);

	it("keeps the person's own state when a workflow-scoped credential is also listed", async () => {
		renderPage([
			{
				provider: "GITLAB",
				name: "GitLab (workflow)",
				hasCredentials: true,
			},
			{
				provider: "GITLAB",
				name: "GitLab: example-user",
				hasCredentials: false,
				connectionState: "needs-reconnect",
			},
		]);

		const link = await gitlabTile();
		await waitFor(() => {
			expect(within(link).getByText("Reconnect")).toBeInTheDocument();
		});
		expect(header()).toHaveTextContent("0 actions connected");
	});

	it("counts only the search sources that can search in the header", async () => {
		renderPage([], {
			data: [
				{
					id: "dc-1",
					provider: "NOTION",
					name: "Notion",
					status: "EXPIRED",
				},
				{
					id: "dc-2",
					provider: "GOOGLE_DRIVE",
					name: "Drive",
					status: "PENDING",
				},
				{
					id: "dc-3",
					provider: "GITLAB",
					name: "GitLab",
					status: "CONNECTED",
				},
				{
					id: "dc-4",
					provider: "CONFLUENCE",
					name: "Confluence",
					status: "CONNECTED",
				},
			],
			isLoading: false,
			error: null,
		});

		await waitFor(() => {
			expect(header()).toHaveTextContent("1 search connected");
		});
	});

	it("counts a GitLab source in the header while the person's GitLab is connected", async () => {
		renderPage(
			[
				{
					provider: "GITLAB",
					name: "GitLab: example-user",
					hasCredentials: true,
					connectionState: "connected",
				},
			],
			{
				data: [
					{
						id: "dc-3",
						provider: "GITLAB",
						name: "GitLab",
						status: "CONNECTED",
					},
				],
				isLoading: false,
				error: null,
			},
		);

		await waitFor(() => {
			expect(header()).toHaveTextContent("1 search connected");
		});
		const link = await gitlabTile();
		expect(within(link).getByText("Connected")).toBeInTheDocument();
	});
});

describe("ConnectionsPageContent — the GitLab MCP server tiles", () => {
	const registry = [
		{
			id: "srv-gitlab-official",
			key: "gitlab-official",
			name: "GitLab (Official)",
			category: "Developer tools",
		},
		{
			id: "srv-gitlab",
			key: "gitlab",
			name: "GitLab MCP",
			category: "Developer tools",
		},
		{
			id: "srv-other",
			key: "other-server",
			name: "Other Server",
			category: "Developer tools",
		},
	];
	const personalRow = (
		connectionState: "connected" | "needs-reconnect" | "not-connected",
	) => ({
		provider: "GITLAB",
		name: "GitLab: example-user",
		hasCredentials: connectionState === "connected",
		connectionState,
	});
	const tile = (name: RegExp) => screen.findByRole("link", { name });
	afterEach(() => {
		listMcpRegistryMock.mockReset();
	});

	it.each([
		["connected", "Connected"],
		["needs-reconnect", "Reconnect"],
		["not-connected", "Not connected"],
	] as const)(
		"shows both GitLab servers as the person's GitLab when it is %s",
		async (connectionState, label) => {
			listMcpRegistryMock.mockResolvedValue(registry);
			renderPage([personalRow(connectionState)]);

			for (const name of [/^GitLab \(Official\)/, /^GitLab MCP/]) {
				const link = await tile(name);
				await waitFor(() => {
					expect(within(link).getByText(label)).toBeInTheDocument();
				});
			}
			// Another server's tile carries no status.
			const other = await tile(/^Other Server/);
			expect(
				within(other).getByText("Not connected"),
			).toBeInTheDocument();
		},
	);
});

describe("ConnectionsPageContent — a source whose grant is gone", () => {
	const gitlabSource = (status: string) => ({
		id: "dc-gitlab",
		provider: "GITLAB",
		name: "GitLab",
		status,
	});

	it("shows a disconnected GitLab with a retained source as not connected, not partly connected", async () => {
		// After a personal disconnect the GitLab Data Connection stays,
		// marked EXPIRED, and the person has no GitLab connection.
		renderPage([], {
			data: [gitlabSource("EXPIRED")],
			isLoading: false,
			error: null,
		});

		const link = await screen.findByRole("link", { name: /GitLab/i });
		await waitFor(() => {
			expect(within(link).getByText("Not connected")).toBeInTheDocument();
		});
		expect(
			within(link).queryByText("Partly connected"),
		).not.toBeInTheDocument();
	});

	it("does not count a CONNECTED GitLab source while the person's GitLab is disconnected", async () => {
		renderPage([], {
			data: [gitlabSource("CONNECTED")],
			isLoading: false,
			error: null,
		});

		const link = await screen.findByRole("link", { name: /GitLab/i });
		await waitFor(() => {
			expect(within(link).getByText("Not connected")).toBeInTheDocument();
		});
	});

	it("counts the GitLab source while the person's GitLab is connected", async () => {
		renderPage(
			[
				{
					provider: "GITLAB",
					hasCredentials: true,
					connectionState: "connected",
				},
			],
			{
				data: [gitlabSource("CONNECTED")],
				isLoading: false,
				error: null,
			},
		);

		const link = await screen.findByRole("link", { name: /GitLab/i });
		await waitFor(() => {
			expect(within(link).getByText("Connected")).toBeInTheDocument();
		});
		expect(
			within(link).queryByText("Not connected"),
		).not.toBeInTheDocument();
	});

	it("does not count an expired source for any other provider either", async () => {
		renderPage([], {
			data: [
				{
					id: "dc-notion",
					provider: "NOTION",
					name: "Notion",
					status: "EXPIRED",
				},
			],
			isLoading: false,
			error: null,
		});

		const link = await screen.findByRole("link", { name: /^Notion/i });
		await waitFor(() => {
			expect(within(link).getByText("Not connected")).toBeInTheDocument();
		});
	});
});

describe("ConnectionsPageContent — list-level copy names connections", () => {
	it("offers a retry on load failure", async () => {
		const refetch = vi.fn();
		renderPage([], {
			data: [],
			error: new Error("offline"),
			refetch,
			isLoading: false,
		});
		await userEvent.click(
			screen.getByRole("button", { name: "Try again" }),
		);
		expect(refetch).toHaveBeenCalledOnce();
	});
	it("filters by provider health when available", async () => {
		const result = renderPage();
		mockUseMonitoringFeatureFlag.mockReturnValue(true);
		mockUseProviderHealth.mockReturnValue({
			byProviderKey: {
				github: {
					providerKey: "github",
					dataConnectionProvider: "GITHUB",
					currentHealth: "DEGRADED",
				},
			},
		});
		result.rerender(
			<ConnectionsPageContent
				settingsBasePath="/app/settings/integrations"
				apiKeysHref="/app/example-org/settings/api-keys"
			/>,
		);
		await userEvent.click(screen.getByRole("button", { name: "Filters" }));
		await userEvent.click(screen.getByRole("button", { name: "Degraded" }));
		await userEvent.keyboard("{Escape}");
		expect(screen.getByText("GitHub")).toBeVisible();
		expect(screen.queryByText("GitLab")).toBeNull();
		await userEvent.click(
			screen.getByRole("button", { name: "Clear filters" }),
		);
		expect(screen.getByText("GitLab")).toBeVisible();
	});
	it("names the catalogue 'connections' while loading", async () => {
		renderPage([], { data: [], isLoading: true, error: null });

		expect(
			await screen.findByText("Loading connections…"),
		).toBeInTheDocument();
	});

	it("names the catalogue 'connections' when the load fails", async () => {
		renderPage([], {
			data: [],
			isLoading: false,
			error: new Error("connections request failed"),
		});

		expect(
			await screen.findByText("Failed to load connections."),
		).toBeInTheDocument();
	});

	it("names the catalogue 'connections' in the no-match empty state", async () => {
		const user = userEvent.setup();
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		await user.type(
			screen.getByPlaceholderText("Search connections"),
			"zzzz",
		);

		expect(
			screen.getByText("No connections match your current filters."),
		).toBeInTheDocument();
	});

	it("labels the search box 'Search connections'", async () => {
		renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		expect(
			screen.getByPlaceholderText("Search connections"),
		).toBeInTheDocument();
	});

	it("keeps the integrations-search onboarding anchor on the search wrapper", async () => {
		const { container } = renderPage();

		await screen.findByRole("link", { name: /Databricks Vector Search/i });

		const anchor = container.querySelector<HTMLElement>(
			'[data-onboarding-target="integrations-search"]',
		);
		expect(anchor).not.toBeNull();
		expect(
			within(anchor as HTMLElement).getByPlaceholderText(
				"Search connections",
			),
		).toBeInTheDocument();
	});
});

describe("ConnectionsPageContent — Linear visibility", () => {
	const TEST_REGISTRY_SERVERS = [
		{
			id: "srv-example",
			key: "example-remote",
			name: "Example MCP",
			category: "Project Management",
		},
		{
			id: "srv-linear",
			key: "linear-remote",
			name: "Linear Remote",
			category: "Project Management",
		},
	];

	it("removes cached servers when entering Integrations or filtering and restores them on clear", async () => {
		listMcpRegistryMock.mockResolvedValue(TEST_REGISTRY_SERVERS);
		const user = userEvent.setup();
		const page = renderPage();
		await screen.findByText("Example MCP");
		const directory = (view: "all" | "integrations") => (
			<ConnectionsPageContent
				view={view}
				settingsBasePath="/app/settings/integrations"
				apiKeysHref="/app/example-org/settings/api-keys"
			/>
		);
		page.rerender(directory("integrations"));
		expect(screen.queryByText("Example MCP")).toBeNull();
		expect(screen.getByText("GitHub")).toBeVisible();
		page.rerender(directory("all"));
		expect(screen.getByText("Example MCP")).toBeVisible();
		await user.click(screen.getByRole("button", { name: "Filters" }));
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{Escape}");
		expect(
			screen.getByRole("button", { name: "Filters applied" }),
		).toBeVisible();
		expect(screen.queryByText("Example MCP")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Clear filters" }));
		expect(screen.getByText("Example MCP")).toBeVisible();
	});
	it("hides Linear from the connections grid when LINEAR_INTEGRATION is false", async () => {
		listMcpRegistryMock.mockResolvedValue(TEST_REGISTRY_SERVERS);

		renderPage(
			[],
			{ data: [], isLoading: false, error: null },
			{
				LINEAR_INTEGRATION: false,
			},
		);

		await screen.findByRole("link", { name: /GitHub/i });
		await screen.findByText("Example MCP");
		expect(
			screen.queryByRole("link", { name: /Linear/i }),
		).not.toBeInTheDocument();
		expect(screen.queryByText("Linear Remote")).not.toBeInTheDocument();
	});

	it("shows Linear in the connections grid when LINEAR_INTEGRATION is true", async () => {
		listMcpRegistryMock.mockResolvedValue(TEST_REGISTRY_SERVERS);

		renderPage(
			[],
			{ data: [], isLoading: false, error: null },
			{
				LINEAR_INTEGRATION: true,
			},
		);

		await screen.findByRole("link", {
			name: /Linear/i,
		});
		await screen.findByText("Linear Remote");
	});
});

describe("ConnectionsPageContent — Add connection menu", () => {
	it("returns keyboard focus to search and clears a stale query when browsing", async () => {
		const user = userEvent.setup();
		renderPageWithToolbar();
		const search = screen.getByRole("searchbox");
		await user.type(search, "no-match");
		await user.click(
			screen.getByRole("button", { name: "Add connection" }),
		);
		await user.click(
			screen.getByRole("menuitem", { name: "Browse integrations" }),
		);
		await waitFor(() => expect(search).toHaveFocus());
		expect(search).toHaveValue("");
	});
	it("offers Create API key linking to the API keys settings page", async () => {
		const user = userEvent.setup();
		renderPageWithToolbar();

		const addButton = screen.getByRole("button", {
			name: /add connection/i,
		});
		await user.click(addButton);

		const createApiKeyItem = screen.getByRole("menuitem", {
			name: /create api key/i,
		});
		expect(createApiKeyItem).toHaveAttribute(
			"href",
			"/app/example-org/settings/api-keys",
		);
	});
});

describe("ConnectionsPageContent — hidden integrations", () => {
	it("does not render any unconfigured provider by default", async () => {
		renderPage();
		await screen.findByRole("link", { name: /GitHub/i });

		for (const provider of HIDDEN_INTEGRATION_PROVIDERS) {
			const metadata = getProviderMetadata(provider);
			expect(
				screen.queryByRole("link", {
					name: new RegExp(metadata.name, "i"),
				}),
			).not.toBeInTheDocument();
		}
	});

	it("omits the Data Warehouses heading when both of its providers are hidden", async () => {
		renderPage();
		await screen.findByRole("link", { name: /GitHub/i });

		expect(screen.queryByText("Data Warehouses")).not.toBeInTheDocument();
	});

	it("still shows Google Drive and Microsoft 365 under Cloud Storage", async () => {
		renderPage();
		expect(await screen.findByText("Cloud Storage")).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: /Google Drive/i }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("link", { name: /Microsoft 365/i }),
		).toBeInTheDocument();
	});

	it("renders a working provider such as GitHub by default", async () => {
		renderPage();
		expect(
			await screen.findByRole("link", { name: /GitHub/i }),
		).toBeInTheDocument();
	});

	it("still renders a hidden provider when an active connection exists", async () => {
		renderPage([], {
			data: [
				{
					id: "sf-conn-1",
					provider: "SNOWFLAKE",
					status: "CONNECTED",
					name: "Snowflake Warehouse",
				},
			],
			isLoading: false,
			error: null,
		});

		expect(
			await screen.findByRole("link", { name: /Snowflake/i }),
		).toBeInTheDocument();
		expect(screen.getByText("Data Warehouses")).toBeInTheDocument();
	});

	it("still renders an existing Zendesk connection", async () => {
		renderPage([], {
			data: [
				{
					id: "zd-conn-1",
					provider: "ZENDESK",
					status: "CONNECTED",
					name: "Zendesk Support",
				},
			],
			isLoading: false,
			error: null,
		});

		expect(
			await screen.findByRole("link", { name: /Zendesk/i }),
		).toBeInTheDocument();
	});

	it("still renders an existing Bitbucket connection", async () => {
		renderPage([], {
			data: [
				{
					id: "bb-conn-1",
					provider: "BITBUCKET",
					status: "CONNECTED",
					name: "Bitbucket",
				},
			],
			isLoading: false,
			error: null,
		});

		expect(
			await screen.findByRole("link", { name: /Bitbucket/i }),
		).toBeInTheDocument();
	});
});

describe("ConnectionsPageContent — request connection", () => {
	it("does not render the Request connection button by default", () => {
		renderPageWithToolbar();
		expect(
			screen.queryByRole("button", { name: /request connection/i }),
		).not.toBeInTheDocument();
	});

	it("renders the Request connection button when requestConnectionEnabled is true", () => {
		renderPageWithToolbar({ requestConnectionEnabled: true });
		expect(
			screen.getByRole("button", { name: /request connection/i }),
		).toBeInTheDocument();
	});
});

describe("ConnectionsPageContent — Dropbox under Cloud Storage", () => {
	function renderDropboxCatalog({
		cloudDriveFolders,
		configured = true,
		integrations = [],
	}: {
		cloudDriveFolders: boolean;
		configured?: boolean;
		integrations?: Array<{ provider: string; hasCredentials: boolean }>;
	}) {
		mockUseOrganizationContext.mockReturnValue({
			organizationId: "org-example",
		});
		mockUseMonitoringFeatureFlag.mockReturnValue(false);
		mockUseProviderHealth.mockReturnValue({
			byProviderKey: {},
			rows: [],
			isLoading: false,
			isError: false,
		});
		mockUseConnections.mockReturnValue({
			data: [],
			isLoading: false,
			error: null,
		});
		listIntegrationsMock.mockResolvedValue({ integrations });
		listMcpRegistryMock.mockResolvedValue([]);
		isConfiguredMock.mockResolvedValue({
			configured,
			providerName: "Dropbox",
		});

		return renderWithClient(
			<ConnectionsPageContent
				settingsBasePath="/app/example-org/settings/integrations"
				apiKeysHref="/app/example-org/settings/api-keys"
			/>,
			{
				LINEAR_INTEGRATION: false,
				CLOUD_DRIVE_FOLDERS: cloudDriveFolders,
			},
		);
	}

	it("shows Dropbox under Cloud Storage, linking to its provider page, when document folders are on and Dropbox is set up", async () => {
		renderDropboxCatalog({ cloudDriveFolders: true });

		const heading = await screen.findByRole("button", {
			name: "Cloud Storage",
		});
		const group = heading.parentElement as HTMLElement;
		const link = await within(group).findByRole("link", {
			name: /Dropbox/i,
		});
		expect(link).toHaveAttribute(
			"href",
			"/app/example-org/settings/integrations/providers/DROPBOX",
		);
		expect(within(link).getByText("Not connected")).toBeInTheDocument();
		expect(isConfiguredMock).toHaveBeenCalledWith({
			provider: "DROPBOX",
			organizationId: "org-example",
		});
	});

	it("hides Dropbox while document folders are off, without asking whether it is set up", async () => {
		renderDropboxCatalog({ cloudDriveFolders: false });
		await screen.findByRole("link", { name: /Google Drive/i });

		expect(
			screen.queryByRole("link", { name: /Dropbox/i }),
		).not.toBeInTheDocument();
		expect(isConfiguredMock).not.toHaveBeenCalled();
	});

	it("hides Dropbox when the instance has no Dropbox app", async () => {
		renderDropboxCatalog({ cloudDriveFolders: true, configured: false });
		await screen.findByRole("link", { name: /Google Drive/i });
		await waitFor(() => expect(isConfiguredMock).toHaveBeenCalled());
		// Let the answer land, so the absence below is the answer's doing.
		await act(async () => {
			await isConfiguredMock.mock.results[0]?.value;
			await new Promise((resolve) => setTimeout(resolve, 10));
		});

		expect(
			screen.queryByRole("link", { name: /Dropbox/i }),
		).not.toBeInTheDocument();
	});

	it("hides Dropbox while document folders are off even when the person has a Dropbox connection", async () => {
		renderDropboxCatalog({
			cloudDriveFolders: false,
			integrations: [{ provider: "DROPBOX", hasCredentials: true }],
		});
		await screen.findByRole("link", { name: /Google Drive/i });
		await waitFor(() => expect(listIntegrationsMock).toHaveBeenCalled());
		await act(async () => {
			await listIntegrationsMock.mock.results[0]?.value;
			await new Promise((resolve) => setTimeout(resolve, 10));
		});

		expect(
			screen.queryByRole("link", { name: /Dropbox/i }),
		).not.toBeInTheDocument();
		expect(screen.getByText("0 actions connected")).toBeInTheDocument();
	});

	it("shows the person's Dropbox connection as connected, not partly, and keeps it out of Actions", async () => {
		const user = userEvent.setup();
		renderDropboxCatalog({
			cloudDriveFolders: true,
			integrations: [{ provider: "DROPBOX", hasCredentials: true }],
		});

		const link = await screen.findByRole("link", { name: /Dropbox/i });
		await waitFor(() =>
			expect(within(link).getByText("Connected")).toBeInTheDocument(),
		);
		expect(
			within(link).queryByText("Partly connected"),
		).not.toBeInTheDocument();
		// Dropbox is not an actions connector.
		expect(screen.getByText("0 actions connected")).toBeInTheDocument();
		await user.click(screen.getByRole("button", { name: "Filters" }));
		await user.click(screen.getByRole("button", { name: "Actions" }));
		await user.keyboard("{Escape}");
		expect(
			screen.queryByRole("link", { name: /Dropbox/i }),
		).not.toBeInTheDocument();
	});
});

it("uses the route organization immediately and retries unavailable action status", async () => {
	listIntegrationsMock.mockRejectedValueOnce(new Error("offline"));
	renderPage();
	expect(await screen.findByRole("alert")).toHaveTextContent(
		"Could not check action connections",
	);
	expect(listIntegrationsMock).toHaveBeenCalledWith({
		organizationId: "org-example",
	});
	await userEvent.click(screen.getByRole("button", { name: "Try again" }));
	expect(
		await screen.findByRole("searchbox", { name: "Search connections" }),
	).toBeInTheDocument();
});
