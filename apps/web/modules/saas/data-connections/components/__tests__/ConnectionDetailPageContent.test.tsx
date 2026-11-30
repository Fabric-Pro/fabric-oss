vi.mock("../ResourceManagementPanel", () => ({
	ResourceManagementPanel: () => null,
}));

import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import type { ReactElement } from "react";

const render = (ui: ReactElement) =>
	baseRender(<NuqsTestingAdapter>{ui}</NuqsTestingAdapter>);

/**
 * Tests for the connection-detail page's not-found card.
 *
 * The card's back button used to be named for Integrations even though its
 * href resolves to the Connections page, so this pins the corrected label.
 * The page composes several unrelated systems (organization context, the
 * connection query, sync progress, mutations), so we mock at the boundary in
 * the same style as the sibling `IntegrationProviderPageContent` test and
 * drive the component straight into its `!connection` branch.
 */

import {
	render as baseRender,
	fireEvent,
	screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useContextPath: (path: string) => `/app/example-org/${path}`,
	useOrganizationContext: () => fixture.organizationContext,
}));

const fixture = vi.hoisted(() => ({
	connection: null as unknown,
	organizationContext: {
		organizationId: null as string | null,
		userRole: null as string | null,
	},
	query: {} as { queryFn?: () => unknown },
	mutations: [] as Array<{ onError?: (error: unknown) => void }>,
	toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
	toast: { error: fixture.toastError, success: vi.fn() },
}));
// No connection and not loading -- the not-found card.
vi.mock("../../hooks/useConnection", () => ({
	useConnection: () => ({
		data: fixture.connection,
		isLoading: false,
		refetch: vi.fn(),
	}),
}));

vi.mock("../../hooks/useSyncProgress", () => ({
	useSyncProgress: () => ({ data: null }),
}));

vi.mock("../../hooks/useConnections", () => ({
	useDeleteConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
	useUpdateConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		dataConnections: {
			resources: { list: vi.fn() },
			linkWorkflow: vi.fn(),
		},
	},
}));

vi.mock("@tanstack/react-query", () => ({
	keepPreviousData: (previous: unknown) => previous,
	useQuery: (options: { queryFn: () => unknown }) => {
		fixture.query = options;
		return {
			data: {
				resources: [
					{
						id: "example-resource",
						name: "Example resource",
						title: "Example resource",
						syncStatus: "SYNCED",
						resourceType: "DOCUMENT",
						updatedAt: "2026-01-01",
					},
				],
			},
			isLoading: false,
			isError: false,
		};
	},
	useMutation: (options: { onError?: (error: unknown) => void }) => {
		fixture.mutations.push(options);
		return {
			mutate: vi.fn(),
			mutateAsync: vi.fn().mockResolvedValue(undefined),
			isPending: false,
			reset: vi.fn(),
		};
	},
	useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));

import { ConnectionDetailPageContent } from "../ConnectionDetailPageContent";

describe("ConnectionDetailPageContent — not-found card", () => {
	it("names the back link for Connections and keeps it routed to settings/integrations", () => {
		render(<ConnectionDetailPageContent connectionId="conn-missing" />);

		const backLink = screen.getByRole("link", {
			name: /Back to Connections/i,
		});
		expect(backLink).toBeInTheDocument();
		// The label was the bug, not the route: `settings/integrations`
		// redirects to `/connections`.
		expect(backLink).toHaveAttribute(
			"href",
			"/app/example-org/settings/integrations",
		);
	});
});

it("jumps to the requested resource offset", () => {
	fixture.connection = {
		id: "example-connection",
		name: "Example connection",
		provider: "NOTION",
		status: "CONNECTED",
		config: {},
		syncJobs: [],
		schedules: [],
		_count: { syncedResources: 35, syncJobs: 0 },
	};
	render(<ConnectionDetailPageContent connectionId="example-connection" />);
	const input = screen.getByRole("spinbutton");
	fireEvent.change(input, { target: { value: "3" } });
	const form = input.closest("form");
	if (!form) {
		throw new Error("Expected pagination form");
	}
	fireEvent.submit(form);
	fixture.query.queryFn?.();
	expect(orpcClient.dataConnections.resources.list).toHaveBeenLastCalledWith(
		expect.objectContaining({ offset: 20, limit: 10 }),
	);
	fixture.connection = null;
});

import { orpcClient } from "@shared/lib/orpc-client";

describe("ConnectionDetailPageContent — expired credentials", () => {
	function renderExpired(
		userRole: string,
		provider = "NOTION",
		organizationId: string | null = "org-example",
	) {
		fixture.organizationContext = { organizationId, userRole };
		fixture.connection = {
			id: "conn-expired",
			name: "Example connection",
			provider,
			status: "EXPIRED",
			config: {},
			syncJobs: [],
			schedules: [],
			_count: { syncedResources: 0, syncJobs: 0 },
		};
		render(<ConnectionDetailPageContent connectionId="conn-expired" />);
	}

	afterEach(() => {
		fixture.connection = null;
		fixture.organizationContext = { organizationId: null, userRole: null };
	});

	it("points a manager to the re-link action", () => {
		renderExpired("admin");
		expect(
			screen.getByText(
				"Re-link uses your current Notion sign-in from Actions. If you disconnected it there, reconnect it first.",
			),
		).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Re-link from Actions" }),
		).toBeEnabled();
		expect(screen.queryByText(/Reconnect via/)).not.toBeInTheDocument();
	});

	it("shows why a re-link was refused", () => {
		fixture.mutations = [];
		fixture.toastError.mockClear();
		renderExpired("admin");
		const message =
			"No active NOTION workflow integration found. Connect NOTION for actions first.";
		for (const mutation of fixture.mutations) {
			mutation.onError?.(new Error(message));
		}
		expect(fixture.toastError).toHaveBeenCalledWith(message);
	});

	it.each([
		["member", "org-example"],
		["admin", null],
	])(
		"shows contact instructions without a re-link action for %s in %s",
		(role, organizationId) => {
			renderExpired(role, "NOTION", organizationId);
			expect(
				screen.getByText(
					"Ask someone who can manage data connections to re-link it.",
				),
			).toBeInTheDocument();
			expect(
				screen.queryByRole("button", { name: "Re-link from Actions" }),
			).not.toBeInTheDocument();
		},
	);

	it("does not offer re-linking for a provider the procedure cannot link", () => {
		renderExpired("admin", "S3");
		expect(
			screen.getByText("This connection needs a new credential."),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Re-link from Actions" }),
		).not.toBeInTheDocument();
	});
});
