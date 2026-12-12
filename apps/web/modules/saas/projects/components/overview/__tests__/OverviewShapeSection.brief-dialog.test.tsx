/**
 * The Brief dialog of the stateful Overview (Fizzy #2188), rendered with the
 * real `ProjectSectionEditDialog`: what someone types survives a refresh run
 * finishing and the rereads it causes.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	COMPLETED_RUN,
	makeProject,
	makeView,
	PROJECT_ID,
} from "./overview-fixtures";

const api = vi.hoisted(() => ({
	get: vi.fn(),
	getRefreshRun: vi.fn(),
	startRefresh: vi.fn(),
	update: vi.fn(),
}));

vi.mock("next-intl", async (importOriginal) => {
	const actual = await importOriginal<typeof import("next-intl")>();
	const { default: en } = await import("@repo/i18n/translations/en.json");
	return {
		...actual,
		useTranslations: (namespace: string) =>
			actual.createTranslator({ locale: "en", messages: en, namespace }),
		useFormatter: () => ({
			dateTime: (d: Date) => d.toISOString(),
			relativeTime: (d: Date) => d.toISOString(),
			number: (n: number) => String(n),
		}),
	};
});

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			get: vi.fn(),
			update: api.update,
			overview: {
				get: api.get,
				getRefreshRun: api.getRefreshRun,
				startRefresh: api.startRefresh,
			},
		},
	},
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: "org_1",
		organizationSlug: "example-org",
		basePath: "/app/example-org",
	}),
}));

import { OverviewShapeSection } from "../OverviewShapeSection";

beforeEach(() => {
	vi.clearAllMocks();
	window.localStorage.clear();
	window.sessionStorage.clear();
});

describe("OverviewShapeSection — Brief dialog (Fizzy #2188)", () => {
	it("keeps the Brief being typed when a refresh run finishes and the project is reread", async () => {
		api.get.mockResolvedValue(
			makeView({ lastCompletedRun: COMPLETED_RUN }),
		);
		api.startRefresh.mockResolvedValue({
			runId: "run-new",
			status: "RUNNING",
			mode: "DO_BOTH",
			modeOverridden: false,
			startedAt: new Date(),
		});
		let finishRun!: (value: unknown) => void;
		api.getRefreshRun.mockReturnValueOnce(
			new Promise((resolve) => {
				finishRun = resolve;
			}),
		);
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		const view = (project: ReturnType<typeof makeProject>) => (
			<QueryClientProvider client={queryClient}>
				<OverviewShapeSection
					project={project}
					projectId={PROJECT_ID}
				/>
			</QueryClientProvider>
		);
		const { rerender } = render(view(makeProject()));

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		await waitFor(() => expect(api.getRefreshRun).toHaveBeenCalledTimes(1));
		await userEvent.click(
			screen.getByRole("button", { name: "Edit project brief" }),
		);
		const field = await screen.findByPlaceholderText(
			"Describe your project...",
		);
		await userEvent.clear(field);
		await userEvent.type(field, "A brief typed by hand");

		const readsBefore = api.get.mock.calls.length;
		await act(async () => {
			finishRun({
				...COMPLETED_RUN,
				id: "run-new",
				completedAt: new Date("2026-12-01T11:00:00.000Z"),
			});
		});
		// The finished run rereads the Overview, and `projects.get` hands the
		// section a fresh project object with new arrays.
		await waitFor(() =>
			expect(api.get.mock.calls.length).toBeGreaterThan(readsBefore),
		);
		rerender(view(makeProject()));

		expect(
			screen.getByPlaceholderText("Describe your project..."),
		).toHaveValue("A brief typed by hand");
		expect(api.update).not.toHaveBeenCalled();
	});
});
