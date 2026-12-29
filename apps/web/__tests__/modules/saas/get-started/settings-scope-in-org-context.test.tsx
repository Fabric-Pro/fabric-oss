/**
 * Fizzy #1875 (R7/R8): `settings-security` was registered `scope: "personal"`,
 * and the drawer filters personal-scoped items out of organization context —
 * so the guide stopped mentioning account security the moment you were in an
 * organization. Now that the page has an organization-rooted home, that scope
 * value was simply wrong.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const organizationContext = {
	basePath: "/app/example-org",
	isOrgContext: true,
};

vi.mock("@repo/config", () => ({
	config: {
		prompts: { enabled: true },
		users: { enableBilling: false },
	},
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { id: "user-1", role: "user" } }),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => organizationContext,
}));

// All scenarios below exercise an organization member or their own account.
vi.mock("@saas/organizations/hooks/use-is-guest-in-org", () => ({
	useIsGuestInOrg: () => false,
}));

const push = vi.fn();

vi.mock("next/navigation", () => ({
	usePathname: () => "/app/example-org/settings/general",
	useRouter: () => ({ push }),
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

import { GetStartedDrawer } from "../../../../modules/saas/get-started/components/GetStartedDrawer";
import { GET_STARTED_GROUPS } from "../../../../modules/saas/get-started/lib/get-started-registry";

const settingsItems = () =>
	GET_STARTED_GROUPS.find((group) => group.id === "settings")?.items ?? [];

describe("get-started drawer — account settings in organization context", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		organizationContext.isOrgContext = true;
	});

	it("no longer marks security as personal-only", () => {
		const security = settingsItems().find(
			(item) => item.id === "settings-security",
		);

		expect(security).toBeDefined();
		expect(security?.scope).toBeUndefined();
		expect(security?.href?.({ basePath: "/app/example-org" })).toBe(
			"/app/example-org/settings/security",
		);
	});

	it("registers notifications, reachable from both contexts", () => {
		const notifications = settingsItems().find(
			(item) => item.id === "settings-notifications",
		);

		expect(notifications).toBeDefined();
		expect(notifications?.scope).toBeUndefined();
		expect(notifications?.href?.({ basePath: "/app" })).toBe(
			"/app/settings/notifications",
		);
		expect(notifications?.href?.({ basePath: "/app/example-org" })).toBe(
			"/app/example-org/settings/notifications",
		);
	});

	it("shows both entries in the drawer for an organization member", async () => {
		render(
			<GetStartedDrawer
				onClose={vi.fn()}
				onStartTour={vi.fn()}
				onShowComponent={vi.fn()}
				gates={{
					publishingSuite: false,
					todoList: false,
					glossyEdition: false,
					proposalArtifact: false,
					parlumeMeetings: false,
					credentialManager: false,
					reportSuite: false,
					cloudDriveFolders: false,
				}}
			/>,
		);

		expect(screen.getByText("Security")).toBeDefined();
		expect(screen.getByText("Notifications")).toBeDefined();
	});

	it("still shows them in personal context", async () => {
		organizationContext.isOrgContext = false;
		organizationContext.basePath = "/app";

		render(
			<GetStartedDrawer
				onClose={vi.fn()}
				onStartTour={vi.fn()}
				onShowComponent={vi.fn()}
				gates={{
					publishingSuite: false,
					todoList: false,
					glossyEdition: false,
					proposalArtifact: false,
					parlumeMeetings: false,
					credentialManager: false,
					reportSuite: false,
					cloudDriveFolders: false,
				}}
			/>,
		);

		expect(screen.getByText("Security")).toBeDefined();
		expect(screen.getByText("Notifications")).toBeDefined();

		organizationContext.basePath = "/app/example-org";
	});

	it("opens the organization-rooted security page from the drawer", async () => {
		const onClose = vi.fn();
		render(
			<GetStartedDrawer
				onClose={onClose}
				onStartTour={vi.fn()}
				onShowComponent={vi.fn()}
				gates={{
					publishingSuite: false,
					todoList: false,
					glossyEdition: false,
					proposalArtifact: false,
					parlumeMeetings: false,
					credentialManager: false,
					reportSuite: false,
					cloudDriveFolders: false,
				}}
			/>,
		);

		const openButtons = screen.getAllByRole("button", { name: /open/i });
		expect(openButtons.length).toBeGreaterThan(0);

		const securityRow = screen.getByText("Security").closest("li");
		expect(securityRow).not.toBeNull();
		const open = securityRow?.querySelector("button:last-of-type");
		expect(open).not.toBeNull();
		await userEvent.click(open as HTMLElement);

		expect(push).toHaveBeenCalledWith("/app/example-org/settings/security");
	});

	/**
	 * The Publishing entry is scoped to named organizations, so it carries a
	 * `runtimeGate` rather than a build-time `enabled` — the drawer has to read
	 * the `gates` prop for it to be hidden at all. Both directions are asserted
	 * so a drawer that ignored the prop (or dropped the check) fails here: with
	 * no build-time `enabled` left on the entry, ignoring the gate shows the
	 * row in the OFF case.
	 */
	it("shows the Publishing item only when its runtime gate is on", async () => {
		// It lives in the "Inside a project" group, which is collapsed here —
		// this file's pathname makes Settings the active context.
		const expandProjectGroup = () =>
			userEvent.click(screen.getByText("Inside a project"));

		const { unmount } = render(
			<GetStartedDrawer
				onClose={vi.fn()}
				onStartTour={vi.fn()}
				onShowComponent={vi.fn()}
				gates={{
					publishingSuite: false,
					todoList: false,
					glossyEdition: false,
					proposalArtifact: false,
					parlumeMeetings: false,
					credentialManager: false,
					reportSuite: false,
					cloudDriveFolders: false,
				}}
			/>,
		);
		await expandProjectGroup();
		expect(screen.queryByText("Publishing Suite")).toBeNull();
		unmount();

		render(
			<GetStartedDrawer
				onClose={vi.fn()}
				onStartTour={vi.fn()}
				onShowComponent={vi.fn()}
				gates={{
					publishingSuite: true,
					todoList: false,
					glossyEdition: false,
					proposalArtifact: false,
					parlumeMeetings: false,
					credentialManager: false,
					reportSuite: false,
					cloudDriveFolders: false,
				}}
			/>,
		);
		await expandProjectGroup();
		expect(screen.getByText("Publishing Suite")).toBeDefined();
	});
});
