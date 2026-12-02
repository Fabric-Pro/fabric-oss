import { SystemPromptEnforcementControl } from "@saas/prompts/components/SystemPromptEnforcementControl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { set } = vi.hoisted(() => ({ set: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { prompts: { systemEnforcement: { set } } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const binding = {
	bindingId: "example-binding",
	bindingUpdatedAt: "2026-11-30T12:00:00.000Z",
	promptVersionId: "example-version",
	systemEnforced: false,
};
const changed = vi.fn();
function element(current = binding, canManage = true) {
	return (
		<SystemPromptEnforcementControl
			actionLabel="Example action"
			binding={current}
			canManage={canManage}
			onChanged={changed}
		/>
	);
}

beforeEach(() => {
	set.mockReset().mockResolvedValue({
		enabled: true,
		clearedOrganizationBindings: 1,
	});
	changed.mockReset();
});

describe("System enforcement confirmation", () => {
	it("freezes the action, direction, version and freshness when opened despite a background refresh", async () => {
		const client = new QueryClient({
			defaultOptions: { mutations: { retry: false } },
		});
		const view = render(
			<QueryClientProvider client={client}>
				{element()}
			</QueryClientProvider>,
		);
		const user = userEvent.setup();
		await user.click(
			screen.getByRole("button", { name: "Enforce System default" }),
		);
		await user.type(screen.getByLabelText(/Expected number/), "1");
		view.rerender(
			<QueryClientProvider client={client}>
				{element({
					...binding,
					systemEnforced: true,
					promptVersionId: "new-version",
					bindingUpdatedAt: "2026-11-30T13:00:00.000Z",
				})}
			</QueryClientProvider>,
		);
		expect(
			screen.getByRole("heading", {
				name: "Enforce this System default?",
			}),
		).toBeInTheDocument();
		await user.click(
			screen.getByRole("button", { name: "Confirm enforcement" }),
		);
		await waitFor(() => expect(set).toHaveBeenCalledOnce());
		expect(set).toHaveBeenCalledWith({
			bindingId: binding.bindingId,
			expectedPromptVersionId: binding.promptVersionId,
			expectedUpdatedAt: new Date(binding.bindingUpdatedAt),
			enabled: true,
			confirm: true,
			expectedClearedOrganizationBindings: 1,
		});
	});

	it("shows state without offering a platform action to an organization admin/member", () => {
		const client = new QueryClient();
		render(
			<QueryClientProvider client={client}>
				{element({ ...binding, systemEnforced: true }, false)}
			</QueryClientProvider>,
		);
		expect(screen.getByText("System enforced")).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: "Disable enforcement" }),
		).not.toBeInTheDocument();
	});

	it("cancel does not change a binding", async () => {
		const client = new QueryClient();
		render(
			<QueryClientProvider client={client}>
				{element()}
			</QueryClientProvider>,
		);
		const user = userEvent.setup();
		await user.click(
			screen.getByRole("button", { name: "Enforce System default" }),
		);
		await user.click(screen.getByRole("button", { name: "Cancel" }));
		expect(set).not.toHaveBeenCalled();
	});
});
