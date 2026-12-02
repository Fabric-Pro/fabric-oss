/**
 * The organization layout mounts a SECOND FeatureFlagProvider whose values are
 * resolved for that organization. `useFeatureFlag` reads the nearest context,
 * so this one shadows the account-wide provider in `(saas)/app/layout.tsx` for
 * everything rendered under `/app/{slug}`.
 *
 * The test renders a probe through the real layout rather than asserting on the
 * returned element tree: walking `props.children` would pass against a provider
 * mounted in the wrong place, and nesting order is the whole point here.
 */

import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useFeatureFlag } from "../../modules/saas/shared/components/FeatureFlagProvider";
import { createQueryClient } from "../../modules/shared/lib/query-client";

const getAllFlagsForOrganization = vi.fn();

vi.mock("@repo/database", () => ({
	getAllFlagsForOrganization: (...args: unknown[]) =>
		getAllFlagsForOrganization(...args),
	getOrganizationRequireTwoFactor: vi.fn(async () => false),
}));

vi.mock("@saas/auth/lib/server", () => ({
	getActiveOrganization: vi.fn(async () => ({
		id: "org-1",
		slug: "example-org",
		metadata: null,
	})),
	getSession: vi.fn(async () => ({
		user: { id: "user-1", twoFactorEnabled: true },
	})),
	isGuestInOrg: vi.fn(async () => false),
	// Live organization. The layout checks this before it resolves anything,
	// and a deleted one redirects out instead of rendering providers at all
	// (Fizzy #2462) — covered in `organization-layout-deleted-org.test.tsx`.
	getOrganizationDeletedAt: vi.fn(async () => null),
}));

// Presentation-only wrappers between the layout root and `children`. Stubbed to
// passthroughs so this test exercises provider nesting, not the app shell.
vi.mock("@saas/organizations/components/OrganizationThemeProvider", () => ({
	OrganizationThemeProvider: ({
		children,
	}: {
		children: React.ReactNode;
	}) => <>{children}</>,
}));
vi.mock("@saas/organizations/lib/organization-guest-context", () => ({
	OrganizationGuestProvider: ({
		children,
	}: {
		children: React.ReactNode;
	}) => <>{children}</>,
}));
vi.mock("@saas/shared/components/AppWrapper", () => ({
	// Not a pass-through stub: AppWrapper renders INSIDE the providers and
	// wraps {children}, so a probe here is what tells "provider wraps the
	// whole tree" apart from "provider wraps only children". A provider
	// narrowed to {children} leaves this component with no context at all,
	// and useFeatureFlag throws.
	//
	// The probe used to ride on a banner mounted beside {children} — first the
	// credits banner, then the MFA one, which has since moved into
	// AppWrapper's own notice region (Fizzy #2489). It lives on the wrapper
	// now because the wrapper is structural and cannot move out of the slot.
	AppWrapper: ({ children }: { children: React.ReactNode }) => (
		<>
			<span data-testid="banner-probe">
				{useFeatureFlag("PUBLISHING_SUITE") ? "on" : "off"}
			</span>
			{children}
		</>
	),
}));
vi.mock("@saas/settings/lib/workspace-settings-menu", () => ({
	getSettingsSearchDestinations: async () => [],
}));
// An ordinary page request unless a test marks it as a frame's embed view.
let requestHeaders = new Headers();
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));
// A real client, not a hand-rolled stub: the layout now dehydrates it into a
// `<HydrationBoundary>`, and dehydration reads defaults a stub does not carry.
let serverQueryClient: ReturnType<typeof createQueryClient>;
vi.mock("@shared/lib/server", () => ({
	getServerQueryClient: () => serverQueryClient,
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		payments: {
			listPurchases: {
				queryOptions: () => ({ queryKey: ["purchases"] }),
			},
		},
	},
}));
vi.mock("@saas/organizations/lib/api", () => ({
	// Fizzy #2462: the switcher subtracts deactivated organizations from
	// the switchable list, so it reads this alongside the org list.
	useRestorableOrganizationsQuery: () => ({ data: undefined }),
	activeOrganizationQueryKey: (slug: string) =>
		["user", "activeOrganization", slug] as const,
}));

function Probe() {
	return (
		<span data-testid="probe">
			{useFeatureFlag("PUBLISHING_SUITE") ? "on" : "off"}
		</span>
	);
}

async function renderLayout() {
	const { default: OrganizationLayout } = await import(
		"../../app/(saas)/app/(organizations)/[organizationSlug]/layout"
	);
	const tree = await OrganizationLayout({
		children: <Probe />,
		params: Promise.resolve({ organizationSlug: "example-org" }),
	});
	// The layout's own `<HydrationBoundary>` reads the surrounding client, so
	// the tree needs a provider here the way it has one in the real app.
	render(
		<QueryClientProvider client={createQueryClient()}>
			{tree}
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	serverQueryClient = createQueryClient();
	requestHeaders = new Headers();
});

describe("organization layout feature flags", () => {
	it("an enrolled organization sees the flag ON", async () => {
		getAllFlagsForOrganization.mockResolvedValue({
			PUBLISHING_SUITE: true,
		});

		await renderLayout();

		expect(screen.getByTestId("probe")).toHaveTextContent("on");
		// The wrapper renders around {children} inside the providers —
		// asserting it here proves the provider wraps the whole tree.
		expect(screen.getByTestId("banner-probe")).toHaveTextContent("on");
	});

	it("a non-enrolled organization sees the flag OFF", async () => {
		getAllFlagsForOrganization.mockResolvedValue({
			PUBLISHING_SUITE: false,
		});

		await renderLayout();

		expect(screen.getByTestId("probe")).toHaveTextContent("off");
		expect(screen.getByTestId("banner-probe")).toHaveTextContent("off");
	});

	it("resolves against the organization ID, never the slug", async () => {
		// The slug is what the URL carries and the id is what the override
		// table keys on. Passing the slug would resolve nothing and quietly
		// fall through to the global value for every organization.
		getAllFlagsForOrganization.mockResolvedValue({
			PUBLISHING_SUITE: true,
		});

		await renderLayout();

		expect(getAllFlagsForOrganization).toHaveBeenCalledWith("org-1");
	});

	it("draws a frame's embed view without the app shell, flags still resolved", async () => {
		requestHeaders = new Headers({ "x-embed-route": "1" });
		getAllFlagsForOrganization.mockResolvedValue({
			PUBLISHING_SUITE: true,
		});

		await renderLayout();

		expect(screen.getByTestId("probe")).toHaveTextContent("on");
		expect(screen.queryByTestId("banner-probe")).toBeNull();
	});
});
