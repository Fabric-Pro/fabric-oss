import { SHELL_LAUNCHER_CLEARANCE_CLASS } from "@saas/shared/lib/shell-layout";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsSidebarLayout } from "../SettingsSidebarLayout";

vi.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(location.search),
	usePathname: () => location.pathname,
}));
const location = {
	pathname: "/app/example-org/settings/account/security",
	search: "",
};
beforeEach(() => {
	location.pathname = "/app/example-org/settings/account/security";
	location.search = "";
});
function mount() {
	render(
		<SettingsSidebarLayout
			labels={{
				search: "Find a setting",
				empty: "No matching settings",
				settings: "Settings",
				more: "More",
			}}
			menuItems={[
				{
					title: "Organization",
					items: [
						{
							title: "AI Providers",
							href: "/app/example-org/settings/ai-providers",
						},
						{
							title: "ChatGPT plan",
							href: "/app/example-org/settings/ai-providers?tab=personal",
						},
						{
							title: "Connections",
							href: "/app/example-org/connections",
							keywords: "issues jira",
						},
					],
				},
				{
					title: "Account",
					secondary: true,
					items: [
						{
							title: "Security",
							href: "/app/example-org/settings/account/security",
						},
					],
				},
				{
					title: "Activity",
					secondary: true,
					items: [
						{
							title: "Log",
							href: "/app/example-org/settings/audit-log",
						},
					],
				},
			]}
		>
			<p>Preferences</p>
		</SettingsSidebarLayout>,
	);
}
describe("Workspace settings", () => {
	it("reserves space for the launcher inside the content column only", () => {
		mount();
		const content = screen.getByText("Preferences").parentElement;
		const layout = content?.closest("[data-settings-layout]");
		expect(layout).toBeInTheDocument();
		expect(layout).not.toHaveClass(SHELL_LAUNCHER_CLEARANCE_CLASS);
		expect(content).toHaveClass(SHELL_LAUNCHER_CLEARANCE_CLASS);
	});
	it("opens the current group and keeps the mobile switcher accessible", async () => {
		const user = userEvent.setup();
		mount();
		const toggle = screen.getByRole("button", { name: "Security" });
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		await user.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		const link = screen.getByRole("link", { name: "Security" });
		expect(link).toHaveAttribute("aria-current", "page");
		expect(link.closest("details")).toHaveAttribute("open");
		expect(
			screen.getByText("Activity").closest("details"),
		).not.toHaveAttribute("open");
		await user.click(link);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(toggle).toHaveFocus();
	});
	it("searches hidden pages and aliases without changing the open settings form", async () => {
		const user = userEvent.setup();
		mount();
		const field = screen.getByRole("searchbox", { name: "Find a setting" });
		expect(field.closest("form")).toHaveAttribute("autocomplete", "off");
		expect(field).toHaveAttribute("autocomplete", "off");
		await user.type(field, "jira");
		expect(
			screen.getByRole("link", { name: "Connections" }),
		).toHaveAttribute("href", "/app/example-org/connections");
		await user.clear(field);
		await user.type(field, "log");
		expect(screen.getByRole("link", { name: "Log" })).toBeVisible();
		await user.type(field, "none");
		expect(screen.getByRole("status")).toHaveTextContent(
			"No matching settings",
		);
		expect(screen.getByText("Preferences")).toBeVisible();
	});
	it("opens a sole match on Enter, keeps ambiguous searches open and clears on Escape", async () => {
		const user = userEvent.setup();
		mount();
		const field = screen.getByRole("searchbox");
		const navigation = vi.fn((event: MouseEvent) => event.preventDefault());
		const nav = screen.getByRole("navigation");
		nav.addEventListener("click", navigation);
		await user.type(field, "Organization");
		navigation.mockClear();
		await user.keyboard("{Enter}");
		expect(navigation).not.toHaveBeenCalled();
		await user.keyboard("{Escape}");
		expect(field).toHaveValue("");
		await user.keyboard("jira{Enter}");
		expect(navigation).toHaveBeenCalledOnce();
		expect(navigation.mock.calls[0][0].target).toBe(
			screen.getByRole("link", { name: "Connections" }),
		);
	});
	it("marks just the plan shortcut on Personal, even with a project return link", () => {
		location.pathname = "/app/example-org/settings/ai-providers";
		location.search = "?returnTo=project&tab=personal";
		mount();
		expect(
			screen.getByRole("link", { name: "ChatGPT plan" }),
		).toHaveAttribute("aria-current", "page");
		expect(
			screen.getByRole("link", { name: "AI Providers" }),
		).not.toHaveAttribute("aria-current");
	});
});
