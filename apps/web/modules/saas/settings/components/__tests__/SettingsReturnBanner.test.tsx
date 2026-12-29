import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useReturnToRedirect } from "../../hooks/use-return-to-redirect";
import { clearReturnTo } from "../../lib/settings-return-url";
import { SettingsReturnBanner } from "../SettingsReturnBanner";

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
const draft = "/app/example-org/projects/new?projectId=draft_1";
const initial = window.location.href;
beforeEach(() => {
	nav.push.mockReset();
	vi.useFakeTimers();
	window.history.replaceState(
		null,
		"",
		`/app/example-org/connections?returnTo=${encodeURIComponent(draft)}`,
	);
});
afterEach(() => {
	vi.useRealTimers();
	clearReturnTo();
	window.history.replaceState(null, "", initial);
});
function FromSettings() {
	const { triggerReturn } = useReturnToRedirect();
	return (
		<>
			<button type="button" onClick={triggerReturn}>
				Save
			</button>
			<SettingsReturnBanner />
		</>
	);
}
it("navigates once on save, including when the settings hook is mounted", () => {
	render(<FromSettings />);
	fireEvent.click(screen.getByText("Save"));
	expect(
		screen.getByRole("dialog", { name: "Settings saved" }),
	).toBeVisible();
	act(() => {
		vi.advanceTimersByTime(3001);
	});
	expect(nav.push).toHaveBeenCalledTimes(1);
	expect(nav.push).toHaveBeenCalledWith(draft);
});
it("allows Escape to keep the user in settings after connecting", () => {
	render(<FromSettings />);
	act(() => {
		window.dispatchEvent(
			new MessageEvent("message", {
				origin: window.location.origin,
				data: { type: "github_oauth_success" },
			}),
		);
	});
	fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
	act(() => {
		vi.advanceTimersByTime(3100);
	});
	expect(nav.push).not.toHaveBeenCalled();
	expect(
		screen.getByRole("link", { name: "Return to project" }),
	).toHaveAttribute("href", draft);
});
