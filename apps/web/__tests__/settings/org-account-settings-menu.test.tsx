/**
 * Fizzy #1875 (R7/R8/R9): account security and notification settings must be
 * reachable from an ORGANIZATION, not only from the personal route tree.
 *
 * The order assertion is the load-bearing one. `SettingsMenu` renders its
 * compact sidebar header from `menuItems[0].title` / `.avatar`, so an account
 * group placed FIRST would head an organization-owned page with the signed-in
 * user's own name and avatar. Appending is what keeps the header honest.
 *
 * Also pins the first menu entry gated by a database feature flag: Company
 * context (Fizzy #2719) appears only while `COMPANY_CONTEXT` is on for the
 * organization in the URL.
 */

import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

let organizationBillingEnabled = false;
vi.mock("@repo/config", () => ({
	config: {
		organizations: {
			enable: true,
			get enableBilling() {
				return organizationBillingEnabled;
			},
		},
		users: { enableBilling: false },
		storage: { bucketNames: { avatars: "avatars" } },
		auth: { enableTwoFactor: true },
		ui: { saas: { useSidebarLayout: true } },
	},
}));

// False unless a test says otherwise: most of this file is about what any
// member sees.
const isOrganizationAdmin = vi.fn(() => false);

vi.mock("@repo/auth/lib/helper", () => ({
	isOrganizationAdmin: () => isOrganizationAdmin(),
	// Danger Zone is gated on ownership rather than admin since Fizzy #2462 —
	// the server has always accepted owners alone, so showing the entry to an
	// admin only produced a refusal. This suite is about the ACCOUNT group, so
	// the viewer is neither.
	isOrganizationOwner: () => false,
}));

const getSession = vi.fn();
const getActiveOrganization = vi.fn();
const isGuestInOrg = vi.fn();
const getAllFlagsForOrganization = vi.fn();
vi.mock("@repo/database", () => ({
	getAllFlagsForOrganization: (id: string) => getAllFlagsForOrganization(id),
}));

vi.mock("@saas/auth/lib/server", () => ({
	getSession: () => getSession(),
	getActiveOrganization: (slug: string) => getActiveOrganization(slug),
	isGuestInOrg: (userId: string, orgId: string) =>
		isGuestInOrg(userId, orgId),
}));

vi.mock("@saas/settings/lib/deployment-admin", () => ({
	isDeploymentAdminEmail: () => false,
}));

vi.mock("@saas/settings/lib/user-activity-flag", () => ({
	isUserActivityDashboardEnabled: () => false,
}));

vi.mock("@saas/organizations/components/OrganizationLogo", () => ({
	OrganizationLogo: ({ name }: { name: string }) => (
		<span data-testid="org-logo">{name}</span>
	),
}));

vi.mock("@saas/mcp/components/McpLogo", () => ({
	McpLogo: () => <span />,
}));

vi.mock("@saas/settings/components/SettingsReturnBanner", () => ({
	SettingsReturnBanner: () => null,
}));

vi.mock("next/navigation", () => ({
	redirect: (to: string) => {
		throw new Error(`redirect:${to}`);
	},
	useSearchParams: () => new URLSearchParams(),
	usePathname: () => "/app/example-org/settings/general",
}));

vi.mock("next-intl/server", () => ({
	getTranslations: async () => (key: string) => {
		const copy: Record<string, string> = {
			"settings.menu.account.title": "Account",
			"settings.menu.account.security": "Security",
			"settings.menu.organization.general": "General",
			"settings.menu.organization.members": "Members",
			"settings.menu.organization.companyContext": "Company context",
		};
		return copy[key] ?? key;
	},
}));

vi.mock("next/link", () => ({
	default: ({
		children,
		href,
		...rest
	}: {
		children: ReactNode;
		href: string;
	}) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));

import OrgSettingsLayout from "../../app/(saas)/app/(organizations)/[organizationSlug]/settings/layout";
import { getSettingsSearchDestinations } from "../../modules/saas/settings/lib/workspace-settings-menu";

type MenuGroup = {
	title: string;
	items: { title: string; href: string }[];
};

async function buildMenu(): Promise<MenuGroup[]> {
	const element = (await OrgSettingsLayout({
		children: null,
		params: Promise.resolve({ organizationSlug: "example-org" }),
	})) as React.ReactElement<{
		menuItems: MenuGroup[];
	}>;

	return element.props.menuItems;
}

describe("organization settings menu — account group", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getSession.mockResolvedValue({
			user: {
				id: "user-1",
				name: "Example Member",
				email: "dev@example.com",
				image: null,
			},
		});
		getActiveOrganization.mockResolvedValue({
			id: "org-1",
			name: "Example Org",
			slug: "example-org",
			logo: null,
			members: [],
		});
		isGuestInOrg.mockResolvedValue(false);
		getAllFlagsForOrganization.mockResolvedValue({});
		organizationBillingEnabled = false;
	});

	it("opens the GitHub and MCP setup paths directly and gates subscription search and navigation together", async () => {
		const paths = async () =>
			(await buildMenu()).flatMap((group) =>
				group.items.map((item) => item.href),
			);
		const subscription =
			"/app/example-org/settings/ai-providers?tab=personal";
		const base = await paths();
		expect(base).toContain(
			"/app/example-org/settings/integrations/actions/GITHUB",
		);
		expect(base).toContain("/app/example-org/connections?tab=mcp");
		expect(base).not.toContain(subscription);
		getAllFlagsForOrganization.mockResolvedValue({ CHATGPT_PLAN: true });
		expect(await paths()).toContain(subscription);
		const workspace = {
			organization: await getActiveOrganization(),
			user: (await getSession()).user,
			parlumeEnabled: false,
			companyContextEnabled: false,
		};
		expect(
			await getSettingsSearchDestinations(workspace),
		).not.toContainEqual(expect.objectContaining({ href: subscription }));
		const enabled = await getSettingsSearchDestinations({
			...workspace,
			chatgptPlanEnabled: true,
		});
		expect(enabled).toContainEqual(
			expect.objectContaining({ href: subscription }),
		);
		expect(
			enabled.some((entry) =>
				entry.href.endsWith("/connections?tab=mcp"),
			),
		).toBe(false);
	});

	it("offers security and notifications from organization context", async () => {
		const menuItems = await buildMenu();
		const hrefs = menuItems.flatMap((group) =>
			group.items.map((item) => item.href),
		);

		expect(hrefs).toContain("/app/example-org/settings/account/security");
		expect(hrefs).toContain(
			"/app/example-org/settings/account/notifications",
		);
	});

	it("omits restricted settings from search for a system admin with a member seat", async () => {
		isOrganizationAdmin.mockReturnValueOnce(true);
		organizationBillingEnabled = true;
		const organization = await getActiveOrganization("example-org");
		const { user } = await getSession();
		const results = await getSettingsSearchDestinations({
			organization: {
				...organization,
				members: [{ userId: user.id, role: "member" }],
			},
			user: { ...user, role: "admin" },
			companyContextEnabled: false,
			parlumeEnabled: false,
		});
		expect(results).toContainEqual({
			title: "Members",
			href: "/app/example-org/settings/members",
			scope: "organization",
			scopeName: "Example Org",
		});
		expect(
			results.find((item) => item.href.endsWith("/rag-providers"))
				?.keywords,
		).toContain("ocr");
		const hrefs = results.map(({ href }) => href);
		expect(hrefs).not.toContain("/app/example-org/settings/usage");
		expect(hrefs).not.toContain("/app/example-org/settings/audit-log");
		expect(hrefs).not.toContain("/app/example-org/settings/billing");
		expect(hrefs).not.toContain("/app/example-org/settings/time-reports");
	});

	it("provides account-only settings when there is no organization settings scope", async () => {
		const results = await getSettingsSearchDestinations();
		expect(results).toContainEqual({
			title: "Security",
			href: "/app/settings/account/security",
			scope: "account",
		});
		expect(results.every(({ scope }) => scope === "account")).toBe(true);
	});

	it("reaches the member's own AI keys through AI Providers, which every member sees", async () => {
		// `isOrganizationAdmin` is mocked false for this whole file. The
		// member's own keys are the Personal tab of AI Providers now (Fizzy
		// #3082), so the "AI provider required" notice's destination for a
		// member who cannot touch the organization's providers (Fizzy #1875,
		// R12/AE7) is reachable only if that entry is there for non-admins too.
		// The separate "Personal AI Providers" entry is gone.
		const menuItems = await buildMenu();
		const items = menuItems.flatMap((group) => group.items);

		expect(
			items.find(
				(item) =>
					item.href === "/app/example-org/settings/ai-providers",
			)?.title,
		).toBe("AI Providers");
		expect(
			items.some((item) => item.href.includes("account/ai-providers")),
		).toBe(false);
		expect(
			items.some((item) => item.title === "Personal AI Providers"),
		).toBe(false);
	});

	it("appends the account group AFTER the organization's own group", async () => {
		const menuItems = await buildMenu();
		const accountGroup = menuItems[menuItems.length - 1];

		// menuItems[0] drives the sidebar header — it must stay the org. The
		// organization's own pages are grouped (AI, Extensions, Activity), so
		// what matters is that the account group is the LAST one, after all of
		// them, not that there are exactly two.
		expect(menuItems[0].title).toBe("Example Org");
		expect(accountGroup.title).toBe("Account");
		expect(
			menuItems.slice(0, -1).some((group) => group.title === "Account"),
		).toBe(false);
		// Six now, not two. The personal settings tree is gone, so the
		// account-global pages that lived only there — the profile and account
		// deletion — moved here with the other two. Each would have collided
		// with an organization page of the same slug at the top level, which is
		// why the whole group is nested under `account/`. Connected agents (the
		// coding agents a member signed in) is per person too, so it joins
		// them, ahead of the danger zone. The member's own AI provider keys
		// left this group for the Personal tab of AI Providers (Fizzy #3082).
		// Appearance (Fizzy #1444) is the person's own too — colour mode and
		// high contrast — and sits beside their profile.
		expect(accountGroup.items.map((item) => item.title)).toEqual([
			"settings.menu.account.general",
			"settings.menu.account.appearance",
			"Security",
			"Notifications",
			"settings.menu.account.connectedAgents",
			"settings.menu.account.dangerZone",
		]);
	});

	it("renders both entries as links a member can click", async () => {
		render(
			(await OrgSettingsLayout({
				children: null,
				params: Promise.resolve({ organizationSlug: "example-org" }),
			})) as React.ReactElement,
		);

		screen.getByText("Account").click();
		expect(
			screen
				.getAllByRole("link", { name: "Security" })
				.map((link) => link.getAttribute("href")),
		).toContain("/app/example-org/settings/account/security");
		expect(
			screen
				.getAllByRole("link", { name: "Notifications" })
				.map((link) => link.getAttribute("href")),
		).toContain("/app/example-org/settings/account/notifications");
	});

	it("keeps the sidebar header showing the organization, not the user", async () => {
		render(
			(await OrgSettingsLayout({
				children: null,
				params: Promise.resolve({ organizationSlug: "example-org" }),
			})) as React.ReactElement,
		);

		expect(screen.getAllByText("Example Org").length).toBeGreaterThan(0);
		// The signed-in user's name must not head an organization-owned page.
		expect(screen.queryByTitle("Example Member")).toBeNull();
	});
});

describe("organization settings menu — company context gate", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		getSession.mockResolvedValue({
			user: {
				id: "user-1",
				name: "Example Member",
				email: "dev@example.com",
				image: null,
			},
		});
		getActiveOrganization.mockResolvedValue({
			id: "org-1",
			name: "Example Org",
			slug: "example-org",
			logo: null,
			members: [],
		});
		isGuestInOrg.mockResolvedValue(false);
	});

	const COMPANY_CONTEXT_HREF = "/app/example-org/settings/company-context";

	it("has no Company context entry while the gate is off for the organization", async () => {
		getAllFlagsForOrganization.mockResolvedValue({});

		const menuItems = await buildMenu();
		const hrefs = menuItems.flatMap((group) =>
			group.items.map((item) => item.href),
		);

		expect(hrefs).not.toContain(COMPANY_CONTEXT_HREF);
		// Read for the organization in the URL, not a session default.
		expect(getAllFlagsForOrganization).toHaveBeenCalledWith("org-1");
	});

	it("lists Company context in AI and context, after AI Models, while the gate is on", async () => {
		getAllFlagsForOrganization.mockResolvedValue({ COMPANY_CONTEXT: true });

		const menuItems = await buildMenu();
		const aiGroup = menuItems.find(
			(group) => group.title === "settings.menu.contextAI",
		);
		const aiHrefs = aiGroup?.items.map((item) => item.href) ?? [];

		expect(aiHrefs).toContain(COMPANY_CONTEXT_HREF);
		expect(aiHrefs.indexOf(COMPANY_CONTEXT_HREF)).toBe(
			aiHrefs.indexOf("/app/example-org/settings/ai-models") + 1,
		);
		expect(
			aiGroup?.items.find((item) => item.href === COMPANY_CONTEXT_HREF)
				?.title,
		).toBe("Company context");
	});

	it("shows the entry to a member who is not an admin — the page is read-only for them, not hidden", async () => {
		// `isOrganizationAdmin` and `isOrganizationOwner` are mocked false for
		// this whole file.
		getAllFlagsForOrganization.mockResolvedValue({ COMPANY_CONTEXT: true });

		const menuItems = await buildMenu();
		const hrefs = menuItems.flatMap((group) =>
			group.items.map((item) => item.href),
		);

		expect(hrefs).toContain(COMPANY_CONTEXT_HREF);
	});

	it("never reads the gate for a project guest, who is redirected first", async () => {
		isGuestInOrg.mockResolvedValue(true);
		getAllFlagsForOrganization.mockResolvedValue({ COMPANY_CONTEXT: true });

		await expect(buildMenu()).rejects.toThrow("redirect:/app/example-org");
		expect(getAllFlagsForOrganization).not.toHaveBeenCalled();
	});
});

describe("organization settings menu — time tracking", () => {
	const TIME_TRACKING_HREF = "/app/example-org/settings/time-tracking";
	const TIME_REPORTS_HREF = "/app/example-org/settings/time-reports";

	beforeEach(() => {
		vi.clearAllMocks();
		isOrganizationAdmin.mockReturnValue(false);
		getSession.mockResolvedValue({
			user: {
				id: "user-1",
				name: "Example Member",
				email: "dev@example.com",
				image: null,
			},
		});
		getActiveOrganization.mockResolvedValue({
			id: "org-1",
			name: "Example Org",
			slug: "example-org",
			logo: null,
			members: [],
		});
		isGuestInOrg.mockResolvedValue(false);
		getAllFlagsForOrganization.mockResolvedValue({});
	});

	it("keeps the time policy in advanced settings for every member", async () => {
		const menuItems = await buildMenu();

		expect(menuItems[0].items.map((item) => item.href)).not.toContain(
			TIME_TRACKING_HREF,
		);
		expect(
			menuItems
				.find((group) => group.title === "settings.menu.advanced")
				?.items.map((item) => item.href),
		).toContain(TIME_TRACKING_HREF);
	});

	it("offers time reports only to owners and admins", async () => {
		const memberHrefs = (await buildMenu()).flatMap((group) =>
			group.items.map((item) => item.href),
		);
		expect(memberHrefs).not.toContain(TIME_REPORTS_HREF);

		isOrganizationAdmin.mockReturnValue(true);
		const activity = (await buildMenu()).find(
			(group) => group.title === "Activity",
		);

		expect(activity?.items.map((item) => item.href)).toContain(
			TIME_REPORTS_HREF,
		);
	});
});
