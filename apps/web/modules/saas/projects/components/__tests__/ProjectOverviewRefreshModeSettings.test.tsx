/**
 * The default Overview refresh mode setting (Fizzy #2188): it shows the
 * current mode, saves a change through `setRefreshMode` without starting a
 * refresh, and is read-only when the Overview read says the viewer may not
 * change it.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeView, PROJECT_ID } from "../overview/__tests__/overview-fixtures";

const api = vi.hoisted(() => ({
	get: vi.fn(),
	setRefreshMode: vi.fn(),
	startRefresh: vi.fn(),
	toastSuccess: vi.fn(),
}));

vi.mock("next-intl", async (importOriginal) => {
	const actual = await importOriginal<typeof import("next-intl")>();
	const { default: en } = await import("@repo/i18n/translations/en.json");
	return {
		...actual,
		useTranslations: (namespace: string) =>
			actual.createTranslator({ locale: "en", messages: en, namespace }),
	};
});

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			overview: {
				get: api.get,
				setRefreshMode: api.setRefreshMode,
				startRefresh: api.startRefresh,
			},
		},
	},
}));

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: api.toastSuccess },
}));

import { ProjectOverviewRefreshModeSettings } from "../ProjectOverviewRefreshModeSettings";

function renderSetting() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	return render(
		<QueryClientProvider client={queryClient}>
			<ProjectOverviewRefreshModeSettings projectId={PROJECT_ID} />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("ProjectOverviewRefreshModeSettings (Fizzy #2188)", () => {
	it("saves a new default mode without starting a refresh", async () => {
		api.get.mockResolvedValue(makeView());
		api.setRefreshMode.mockResolvedValue({
			mode: "RECOMMEND_TO_BE",
			previousMode: "DO_BOTH",
			changed: true,
		});
		renderSetting();

		expect(
			await screen.findByRole("radio", { name: /Do Both/ }),
		).toBeChecked();
		await userEvent.click(
			screen.getByRole("radio", { name: "Recommend To Be" }),
		);

		await waitFor(() =>
			expect(api.setRefreshMode).toHaveBeenCalledWith({
				projectId: PROJECT_ID,
				mode: "RECOMMEND_TO_BE",
			}),
		);
		expect(api.toastSuccess).toHaveBeenCalledWith(
			"Refresh mode saved. No refresh was started.",
		);
		expect(api.startRefresh).not.toHaveBeenCalled();
		// The saved mode is reread rather than assumed.
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
	});

	it("keeps the saved mode selected until the reread lands, Fizzy #2188", async () => {
		let reread!: (value: unknown) => void;
		api.get.mockResolvedValueOnce(makeView()).mockReturnValueOnce(
			new Promise((resolve) => {
				reread = resolve;
			}),
		);
		api.setRefreshMode.mockResolvedValue({
			mode: "RECOMMEND_TO_BE",
			previousMode: "DO_BOTH",
			changed: true,
		});
		renderSetting();

		await userEvent.click(
			await screen.findByRole("radio", { name: "Recommend To Be" }),
		);
		await waitFor(() => expect(api.toastSuccess).toHaveBeenCalled());
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));

		// Saved, the reread still in flight: the old mode does not come back.
		expect(
			screen.getByRole("radio", { name: "Recommend To Be" }),
		).toBeChecked();
		expect(
			screen.getByRole("radio", { name: /Do Both/ }),
		).not.toBeChecked();

		reread(
			makeView({
				refreshMode: {
					mode: "RECOMMEND_TO_BE",
					isDefault: false,
					canChange: true,
				},
			}),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("radio", { name: "Recommend To Be" }),
			).toBeEnabled(),
		);
		expect(
			screen.getByRole("radio", { name: "Recommend To Be" }),
		).toBeChecked();
	});

	it("is read-only when the viewer may not change the mode", async () => {
		api.get.mockResolvedValue(
			makeView({
				refreshMode: {
					mode: "DETERMINE_FROM_CONTEXT",
					isDefault: false,
					canChange: false,
				},
			}),
		);
		renderSetting();

		const current = await screen.findByRole("radio", {
			name: "Determine from Context",
		});
		expect(current).toBeChecked();
		for (const radio of screen.getAllByRole("radio")) {
			expect(radio).toBeDisabled();
		}
		expect(
			screen.getByText(
				"Only project admins or owners can change the refresh mode.",
			),
		).toBeInTheDocument();

		await userEvent.click(screen.getByRole("radio", { name: /Do Both/ }));
		expect(api.setRefreshMode).not.toHaveBeenCalled();
	});
});
