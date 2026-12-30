import { useFabricAgentPageView } from "@saas/agents/lib/agent-page-view";
import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProjectContextStella } from "../ProjectContextStella";

const mock = vi.hoisted(() => ({
	openLauncher: vi.fn(),
	enabled: true,
	launchContext: null as { projectId: string } | null,
}));
vi.mock("@saas/agents/components/FabricAgentLauncher", () => ({
	useOptionalFabricAgentLauncher: () => mock,
}));
vi.mock("@saas/shared/components/FeatureFlagProvider", () => ({
	useFeatureFlag: () => mock.enabled,
}));
vi.mock("next-intl", () => ({ useTranslations: () => () => "Ask Stella" }));

it("opens a scoped chat without sending, limits page data and clears it on exit", () => {
	const props = {
		projectId: "one",
		projectName: "Pickup",
		ready: 4,
		processing: 1,
		failed: 0,
		selecting: false,
	};
	const { result } = renderHook(useFabricAgentPageView);
	const view = render(<ProjectContextStella {...props} />);
	fireEvent.click(screen.getByRole("button", { name: "Ask Stella" }));
	expect(mock.openLauncher).toHaveBeenCalledWith(
		{ projectId: "one", projectName: "Pickup" },
		{ send: false },
	);
	expect(result.current?.text).toContain("4 ready");
	expect(result.current?.text.length).toBeLessThan(250);
	mock.launchContext = { projectId: "one" };
	fireEvent.click(screen.getByRole("button", { name: "Ask Stella" }));
	expect(mock.openLauncher).toHaveBeenLastCalledWith();
	view.rerender(<ProjectContextStella {...props} projectId="two" />);
	fireEvent.click(screen.getByRole("button", { name: "Ask Stella" }));
	expect(mock.openLauncher).toHaveBeenLastCalledWith(
		{ projectId: "two", projectName: "Pickup" },
		{ send: false },
	);
	mock.launchContext = null;
	view.rerender(
		<ProjectContextStella {...props} projectId="two" selecting />,
	);
	expect(result.current?.projectId).toBe("two");
	expect(result.current?.text).toContain("Source selection is open");
	expect(screen.queryByRole("button")).toBeNull();
	view.unmount();
	expect(result.current).toBeNull();
});
it("respects the Stella feature flag", () => {
	mock.enabled = false;
	const { result } = renderHook(useFabricAgentPageView);
	render(
		<ProjectContextStella
			projectId="one"
			projectName="Pickup"
			ready={0}
			processing={0}
			failed={0}
			selecting={false}
		/>,
	);
	expect(screen.queryByRole("button")).toBeNull();
	expect(result.current).toBeNull();
	mock.enabled = true;
});
