import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { GetStartedDrawer } from "../GetStartedDrawer";

const guest = vi.hoisted(() => vi.fn());
vi.mock("@saas/organizations/hooks/use-is-guest-in-org", () => ({
	useIsGuestInOrg: guest,
}));
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		basePath: "/app/shared",
		isOrgContext: true,
		userRole: "member",
	}),
}));
vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({ user: { role: "user" } }),
}));
vi.mock("next/navigation", () => ({
	usePathname: () => "/app/shared/projects/p",
	useRouter: () => ({ push: vi.fn() }),
}));

it("limits project guests to project guidance while members retain their inbox and settings", () => {
	const drawer = () => (
		<GetStartedDrawer
			connections={<span>Connection options</span>}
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
		/>
	);
	guest.mockReturnValue(true);
	const view = render(drawer());
	expect(screen.queryByRole("button", { name: "title" })).toBeNull();
	expect(screen.getByText("Inside a project")).toBeVisible();
	expect(screen.queryByText("Get around Fabric")).toBeNull();
	expect(screen.queryByText("Configure Fabric")).toBeNull();
	guest.mockReturnValue(false);
	view.rerender(drawer());
	expect(screen.queryByText("Connection options")).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "title" }));
	expect(screen.getByText("Connection options")).toBeVisible();
	fireEvent.click(screen.getByText("Get around Fabric"));
	expect(screen.getByText("Needs you")).toBeVisible();
	expect(screen.getByText("Configure Fabric")).toBeVisible();
});
