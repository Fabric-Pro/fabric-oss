import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RunGitHubSettings } from "../RunGitHubSettings";

const guest = vi.hoisted(() => vi.fn());
vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org",
		basePath: "/app/example",
		isOrgContext: true,
	}),
}));
vi.mock("@saas/organizations/lib/organization-guest-context", () => ({
	useSeededGuestFlag: guest,
}));
it("opens sign-in for the reviewer in this organization, preserving the run", () => {
	guest.mockReturnValue(false);
	render(<RunGitHubSettings organizationId="org" />);
	expect(screen.getByRole("link")).toHaveAttribute(
		"href",
		"/app/example/settings/integrations/actions/GITHUB",
	);
	expect(screen.getByRole("link")).toHaveAttribute("target", "_blank");
});
it.each([true, undefined, false])(
	"hides settings for guests, unknown membership, or a changed tenant (%s)",
	(flag) => {
		guest.mockReturnValue(flag);
		render(
			<RunGitHubSettings
				organizationId={flag === false ? "other" : "org"}
			/>,
		);
		expect(screen.queryByRole("link")).toBeNull();
	},
);
