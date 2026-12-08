/**
 * Settings ▸ Development: the "Use Fabric UI kit for prototypes" toggle
 * (Fizzy #2611) writes the project setting and refreshes the project.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { setKitMock, toastMock } = vi.hoisted(() => ({
	setKitMock: vi.fn(),
	toastMock: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		prototypes: {
			setFabricUiKit: {
				mutationOptions: (options: Record<string, unknown>) => ({
					...options,
					mutationFn: (input: unknown) => setKitMock(input),
				}),
			},
		},
		projects: {
			get: {
				queryKey: ({ input }: { input: unknown }) => [
					"projects",
					"get",
					input,
				],
			},
		},
	},
}));
vi.mock("sonner", () => ({ toast: toastMock }));

import { PrototypeKitSettings } from "@saas/prototypes/components/PrototypeKitSettings";

function renderToggle(usesFabricUiKit: boolean) {
	const queryClient = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
	});
	render(
		<QueryClientProvider client={queryClient}>
			<PrototypeKitSettings
				project={{
					id: "project-1",
					organizationId: "org-1",
					usesFabricUiKit,
				}}
			/>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("PrototypeKitSettings", () => {
	it("shows the saved setting and writes the new one", async () => {
		setKitMock.mockResolvedValue({ usesFabricUiKit: true });
		renderToggle(false);

		const toggle = screen.getByRole("switch", { name: "kitSettingLabel" });
		expect(toggle).not.toBeChecked();
		await userEvent.setup().click(toggle);

		await waitFor(() =>
			expect(setKitMock).toHaveBeenCalledWith({
				projectId: "project-1",
				usesFabricUiKit: true,
			}),
		);
		expect(toggle).toBeChecked();
	});

	it("reverts and reports when the server refuses", async () => {
		setKitMock.mockRejectedValue(new Error("Only project admins"));
		renderToggle(false);

		const toggle = screen.getByRole("switch", { name: "kitSettingLabel" });
		await userEvent.setup().click(toggle);

		await waitFor(() =>
			expect(toastMock.error).toHaveBeenCalledWith("Only project admins"),
		);
		expect(toggle).not.toBeChecked();
	});
});
