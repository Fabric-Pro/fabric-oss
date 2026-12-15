/**
 * "Last refreshed {time}" of the stateful Overview (Fizzy #2188), with the
 * real next-intl formatter: the time advances while the page stays open, and
 * it is measured against a clock the component passes, never next-intl's
 * environment fallback.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	COMPLETED_RUN,
	makeProject,
	makeView,
	PROJECT_ID,
} from "./overview-fixtures";

const api = vi.hoisted(() => ({
	get: vi.fn(),
	intlError: vi.fn(),
}));

vi.mock("next-intl", async (importOriginal) => {
	const actual = await importOriginal<typeof import("next-intl")>();
	const { default: en } = await import("@repo/i18n/translations/en.json");
	const formatter = actual.createFormatter({
		locale: "en",
		timeZone: "UTC",
		onError: api.intlError,
	});
	return {
		...actual,
		useTranslations: (namespace: string) =>
			actual.createTranslator({ locale: "en", messages: en, namespace }),
		useFormatter: () => formatter,
	};
});

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			get: vi.fn(),
			overview: {
				get: api.get,
				getRefreshRun: vi.fn(),
				startRefresh: vi.fn(),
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

vi.mock("../../ProjectSectionEditDialog", () => ({
	ProjectSectionEditDialog: () => null,
}));

import { OverviewShapeSection } from "../OverviewShapeSection";

beforeEach(() => {
	vi.clearAllMocks();
	window.localStorage.clear();
	window.sessionStorage.clear();
	// Real time keeps driving the fake clock, so queries and findBy* settle.
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.setSystemTime(COMPLETED_RUN.completedAt.getTime() + 2 * 60_000 + 10_000);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("OverviewShapeSection — Last refreshed (Fizzy #2188)", () => {
	it("advances the time while the page stays open, against the component's own clock", async () => {
		api.get.mockResolvedValue(
			makeView({ lastCompletedRun: COMPLETED_RUN }),
		);
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		render(
			<QueryClientProvider client={queryClient}>
				<OverviewShapeSection
					project={makeProject()}
					projectId={PROJECT_ID}
				/>
			</QueryClientProvider>,
		);

		expect(
			await screen.findByText("Last refreshed 2 minutes ago"),
		).toBeInTheDocument();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(3.5 * 60_000);
		});

		expect(
			screen.getByText("Last refreshed 5 minutes ago"),
		).toBeInTheDocument();
		expect(api.intlError).not.toHaveBeenCalledWith(
			expect.objectContaining({ code: "ENVIRONMENT_FALLBACK" }),
		);
	});

	it("never reads a refresh that completed after the last tick as in the future", async () => {
		// The page clock last ticked before this run completed: the reread
		// brings a completion time newer than the component's `now`.
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: {
					...COMPLETED_RUN,
					completedAt: new Date(Date.now() + 30_000),
				},
			}),
		);
		const queryClient = new QueryClient({
			defaultOptions: { queries: { retry: false } },
		});
		render(
			<QueryClientProvider client={queryClient}>
				<OverviewShapeSection
					project={makeProject()}
					projectId={PROJECT_ID}
				/>
			</QueryClientProvider>,
		);

		const label = await screen.findByText(/^Last refreshed /);
		expect(label).toHaveTextContent("Last refreshed now");
	});
});
