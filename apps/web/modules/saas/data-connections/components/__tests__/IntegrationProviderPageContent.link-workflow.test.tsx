import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DataConnectionProvider } from "../../lib/providers";

const {
	organizationContext,
	listActions,
	listConnections,
	linkWorkflow,
	gitlabStatus,
	toastError,
} = vi.hoisted(() => ({
	organizationContext: vi.fn(),
	listActions: vi.fn(),
	listConnections: vi.fn(),
	linkWorkflow: vi.fn(),
	gitlabStatus: vi.fn(),
	toastError: vi.fn(),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: organizationContext,
}));
vi.mock("@saas/shared/lib/use-monitoring-feature-flag", () => ({
	useMonitoringFeatureFlag: () => false,
}));
vi.mock("../../hooks/useProviderHealth", () => ({
	useProviderHealth: () => ({ byProviderKey: {} }),
}));
vi.mock("@saas/workflows/lib/plugins", () => ({
	getIntegration: (type: string) => ({ type, actions: [] }),
	getVisibleActions: (plugin: { actions: Array<{ hidden?: boolean }> }) =>
		plugin.actions.filter((a) => !a.hidden),
}));
vi.mock("@saas/workflows/components/integrations/IntegrationBrandIcon", () => ({
	IntegrationBrandIcon: () => null,
}));
vi.mock(
	"@saas/workflows/components/integrations/IntegrationSharingControls",
	() => ({ IntegrationSharingControls: () => null }),
);
vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: toastError },
}));
vi.mock("../GitLabRepositoryLinksCard", () => ({
	GitLabRepositoryLinksCard: () => null,
}));
vi.mock("../IntegrationIncidentDrawer", () => ({
	IntegrationIncidentDrawer: () => null,
}));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		workflows: { integrations: { list: listActions } },
		dataConnections: { list: listConnections, linkWorkflow },
		integrations: { gitlab: { status: gitlabStatus } },
	},
}));

import { IntegrationProviderPageContent } from "../IntegrationProviderPageContent";

const organizationId = "org-example";
const buttonName = "Use for search and sync";

function actionRow(provider: string, credentialKeys = ["access_token"]) {
	return { provider, hasCredentials: true, credentialKeys };
}

const connectionListKey = [
	"data-connections",
	organizationId,
	undefined,
	undefined,
];

function renderProvider(
	provider: DataConnectionProvider = "SLACK",
	{ cachedEmpty = false } = {},
) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	if (cachedEmpty) {
		client.setQueryData(connectionListKey, []);
	}
	render(
		<QueryClientProvider client={client}>
			<IntegrationProviderPageContent
				provider={provider}
				settingsBasePath="/app/example/settings/integrations"
			/>
		</QueryClientProvider>,
	);
	return client;
}

beforeEach(() => {
	vi.resetAllMocks();
	organizationContext.mockReturnValue({ organizationId, userRole: "admin" });
	listActions.mockResolvedValue({ integrations: [actionRow("SLACK")] });
	listConnections.mockResolvedValue({ connections: [] });
	linkWorkflow.mockResolvedValue({});
});

describe("Use an Action connection for search and sync", () => {
	it.each([
		["SLACK", "SLACK", "Slack"],
		["NOTION", "NOTION", "Notion"],
		["GOOGLE_DRIVE", "GOOGLE_DRIVE", "Google Drive"],
		["MICROSOFT_365", "MICROSOFT_GRAPH", "Microsoft 365"],
		["TEAMS", "MICROSOFT_GRAPH", "Teams"],
	] as const)(
		"links %s in the current organization and refreshes the connection list",
		async (provider, actionProvider, name) => {
			listActions.mockResolvedValue({
				integrations: [actionRow(actionProvider)],
			});
			listConnections.mockResolvedValue({
				connections: [{ provider: "S3", status: "CONNECTED" }],
			});
			linkWorkflow.mockImplementationOnce(async () => {
				listConnections.mockResolvedValue({
					connections: [{ provider, status: "CONNECTED" }],
				});
			});
			renderProvider(provider);

			fireEvent.click(
				await screen.findByRole("button", { name: buttonName }),
			);
			await waitFor(() =>
				expect(linkWorkflow).toHaveBeenCalledExactlyOnceWith({
					provider,
					organizationId,
					name,
				}),
			);
			expect(listConnections).toHaveBeenLastCalledWith(
				expect.objectContaining({ organizationId }),
			);
			await waitFor(() =>
				expect(listConnections).toHaveBeenCalledTimes(2),
			);
			expect(
				screen.queryByRole("button", { name: buttonName }),
			).not.toBeInTheDocument();
		},
	);

	it("hides the action from a member without manage permission", async () => {
		organizationContext.mockReturnValue({
			organizationId,
			userRole: "member",
		});
		renderProvider();

		expect(
			await screen.findAllByRole("link", { name: "Manage Actions" }),
		).not.toHaveLength(0);
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
		expect(listConnections).not.toHaveBeenCalled();
	});

	it.each(["CONNECTED", "EXPIRED", "PENDING"])(
		"keeps creation hidden when a %s row already exists",
		async (status) => {
			listConnections.mockResolvedValue({
				connections: [{ provider: "SLACK", status }],
			});
			renderProvider();

			await screen.findAllByRole("link", { name: "Manage Actions" });
			await waitFor(() => expect(listConnections).toHaveBeenCalledOnce());
			expect(
				screen.queryByRole("button", { name: buttonName }),
			).not.toBeInTheDocument();
		},
	);

	it("hides the action until the existing connection lookup finishes", async () => {
		listConnections.mockReturnValueOnce(new Promise(() => {}));
		renderProvider();

		await screen.findAllByRole("link", { name: "Manage Actions" });
		await waitFor(() => expect(listConnections).toHaveBeenCalledOnce());
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
	});

	it("hides the action for an unsupported provider with a connected Action", async () => {
		listActions.mockResolvedValue({ integrations: [actionRow("CLICKUP")] });
		renderProvider("CLICKUP");

		await screen.findAllByRole("link", { name: "Manage Actions" });
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
		expect(listConnections).not.toHaveBeenCalled();
	});

	it("hides the action when the Action has no reusable OAuth token", async () => {
		listActions.mockResolvedValue({
			integrations: [actionRow("SLACK", ["bot_token"])],
		});
		renderProvider();

		await screen.findAllByRole("link", { name: "Manage Actions" });
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
		expect(listConnections).not.toHaveBeenCalled();
	});

	it("does not offer creation from an empty cached list while the current list loads", async () => {
		let finishList: (result: {
			connections: { provider: string }[];
		}) => void = () => {};
		listConnections.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finishList = resolve;
				}),
		);
		renderProvider("SLACK", { cachedEmpty: true });

		await screen.findAllByRole("link", { name: "Manage Actions" });
		await waitFor(() => expect(listConnections).toHaveBeenCalledOnce());
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
		await act(() => finishList({ connections: [{ provider: "SLACK" }] }));
	});

	it("hides the action when the existing connection lookup fails", async () => {
		listConnections.mockRejectedValue(new Error("List failed"));
		const client = renderProvider();

		await waitFor(() =>
			expect(client.getQueryState(connectionListKey)?.status).toBe(
				"error",
			),
		);
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
	});

	it("hides the action when only a different provider's Action is connected", async () => {
		listActions.mockResolvedValue({ integrations: [actionRow("NOTION")] });
		renderProvider();

		await screen.findAllByRole("link", { name: "Set Up Actions" });
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
		expect(listConnections).not.toHaveBeenCalled();
	});

	it("uses the person's live GitLab connection state", async () => {
		gitlabStatus.mockResolvedValue({ state: "connected", connected: true });
		renderProvider("GITLAB");

		fireEvent.click(
			await screen.findByRole("button", { name: buttonName }),
		);
		await waitFor(() =>
			expect(linkWorkflow).toHaveBeenCalledExactlyOnceWith({
				provider: "GITLAB",
				organizationId,
				name: "GitLab",
			}),
		);
	});

	it("reports a rejected link and keeps the action available", async () => {
		linkWorkflow.mockRejectedValueOnce(new Error("Link refused"));
		renderProvider();

		fireEvent.click(
			await screen.findByRole("button", { name: buttonName }),
		);
		await waitFor(() =>
			expect(toastError).toHaveBeenCalledExactlyOnceWith("Link refused"),
		);
		expect(screen.getByRole("button", { name: buttonName })).toBeEnabled();
		expect(listConnections).toHaveBeenCalledOnce();
	});

	it("hides the action without the organization's ID", async () => {
		organizationContext.mockReturnValue({
			organizationId: null,
			userRole: "admin",
		});
		renderProvider();

		await screen.findAllByRole("link", { name: "Manage Actions" });
		expect(
			screen.queryByRole("button", { name: buttonName }),
		).not.toBeInTheDocument();
		expect(listConnections).not.toHaveBeenCalled();
	});
});
