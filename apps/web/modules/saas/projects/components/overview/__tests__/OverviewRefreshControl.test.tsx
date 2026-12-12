/**
 * Refresh now and the run it starts (Fizzy #2188): the default and one-time
 * modes, following a run to the end, attaching to a run already in progress,
 * refusals, and an organization with no AI provider.
 *
 * Rendered through the shape section, which owns the run hook, so the poll
 * and the refetches after it are exercised end to end against a mocked client.
 */

import { ORPCError } from "@orpc/client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshPollDelay } from "../useOverviewRefreshRun";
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
	setRefreshMode: vi.fn(),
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
			overview: {
				get: api.get,
				getRefreshRun: api.getRefreshRun,
				startRefresh: api.startRefresh,
				setRefreshMode: api.setRefreshMode,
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

function renderSection() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
	render(
		<QueryClientProvider client={queryClient}>
			<OverviewShapeSection
				project={makeProject()}
				projectId={PROJECT_ID}
			/>
		</QueryClientProvider>,
	);
	return { invalidateQueries };
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const RUNNING = {
	...COMPLETED_RUN,
	id: "run-new",
	status: "RUNNING" as const,
	completedAt: null,
	sectionOutcomes: null,
};

const liveRegion = () => screen.getByTestId("overview-refresh-live-region");

beforeEach(() => {
	vi.clearAllMocks();
	window.localStorage.clear();
	api.get.mockResolvedValue(makeView({ lastCompletedRun: COMPLETED_RUN }));
	api.startRefresh.mockResolvedValue({
		runId: "run-new",
		status: "RUNNING",
		mode: "DO_BOTH",
		modeOverridden: false,
		startedAt: new Date(),
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("Overview refresh control (Fizzy #2188)", () => {
	it("starts a refresh with the default mode when Refresh now is pressed", async () => {
		api.getRefreshRun.mockResolvedValue({
			...RUNNING,
			status: "COMPLETED",
		});
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		expect(api.startRefresh).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
		});
	});

	it("sends a one-time mode and leaves the default mode as it was", async () => {
		api.getRefreshRun.mockResolvedValue({
			...RUNNING,
			status: "COMPLETED",
		});
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", {
				name: "Refresh once with another mode",
			}),
		);
		expect(
			await screen.findByRole("menuitem", { name: "Do Both (default)" }),
		).toBeInTheDocument();
		await userEvent.click(
			screen.getByRole("menuitem", { name: "Recommend To Be" }),
		);

		expect(api.startRefresh).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			mode: "RECOMMEND_TO_BE",
		});
		expect(api.setRefreshMode).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(liveRegion()).toHaveTextContent(
				"The Overview refresh finished.",
			),
		);

		// The displayed default is still Do Both.
		await userEvent.click(
			screen.getByRole("button", {
				name: "Refresh once with another mode",
			}),
		);
		expect(
			await screen.findByRole("menuitem", { name: "Do Both (default)" }),
		).toBeInTheDocument();
		expect(
			screen.getByRole("menuitem", { name: "Recommend To Be" }),
		).toBeInTheDocument();
	});

	it("disables the control and shows progress while running, then announces completion and rereads", async () => {
		const poll = deferred<unknown>();
		api.getRefreshRun.mockReturnValueOnce(poll.promise);
		const { invalidateQueries } = renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);

		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Refreshing…/ }),
			).toBeDisabled(),
		);
		expect(
			screen.getByRole("button", {
				name: "Refresh once with another mode",
			}),
		).toBeDisabled();
		expect(
			screen.getByText(/You can leave this page; the result is kept/),
		).toBeInTheDocument();
		expect(liveRegion()).toHaveTextContent("Refreshing the Overview.");
		expect(api.getRefreshRun).toHaveBeenCalledWith({
			projectId: PROJECT_ID,
			runId: "run-new",
		});
		const readsBefore = api.get.mock.calls.length;

		poll.resolve({ ...RUNNING, status: "COMPLETED" });

		await waitFor(() =>
			expect(liveRegion()).toHaveTextContent(
				"The Overview refresh finished.",
			),
		);
		expect(
			screen.getByRole("button", { name: /Refresh now/ }),
		).not.toBeDisabled();
		await waitFor(() =>
			expect(api.get.mock.calls.length).toBeGreaterThan(readsBefore),
		);
		expect(invalidateQueries).toHaveBeenCalledWith({
			queryKey: orpc.projects.get.key(),
		});
	});

	it("keeps following the run after one failed poll", async () => {
		api.getRefreshRun
			.mockRejectedValueOnce(new Error("Bad gateway"))
			.mockReturnValue(new Promise(() => undefined));
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		await waitFor(() => expect(api.getRefreshRun).toHaveBeenCalledTimes(1));
		// Polled again after the backoff, still on the same run.
		await waitFor(
			() => expect(api.getRefreshRun).toHaveBeenCalledTimes(2),
			{
				timeout: 5_000,
			},
		);
		expect(api.getRefreshRun).toHaveBeenLastCalledWith({
			projectId: PROJECT_ID,
			runId: "run-new",
		});
		expect(
			screen.getByRole("button", { name: /Refreshing…/ }),
		).toBeDisabled();
		expect(liveRegion()).toHaveTextContent("Refreshing the Overview.");
	});

	it("stops following a run the server no longer has", async () => {
		api.getRefreshRun.mockRejectedValue(
			new ORPCError("NOT_FOUND", {
				data: { code: "OVERVIEW_REFRESH_RUN_NOT_FOUND" },
			}),
		);
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Refresh now/ }),
			).not.toBeDisabled(),
		);
	});

	it.each([
		["NOT_FOUND", "the rollout turned off"],
		["FORBIDDEN", "access lost"],
	] as const)(
		"stops following the run when the poll is refused with a plain %s (%s), Fizzy #2188",
		async (code) => {
			api.getRefreshRun.mockRejectedValue(new ORPCError(code));
			renderSection();

			const refreshNow = await screen.findByRole("button", {
				name: /Refresh now/,
			});
			const readsBefore = api.get.mock.calls.length;
			await userEvent.click(refreshNow);
			await waitFor(() =>
				expect(
					screen.getByRole("button", { name: /Refresh now/ }),
				).not.toBeDisabled(),
			);
			// The page rereads, so the Overview shows what the server holds now.
			await waitFor(() =>
				expect(api.get.mock.calls.length).toBeGreaterThan(readsBefore),
			);
			expect(api.getRefreshRun).toHaveBeenCalledTimes(1);
		},
	);

	it("stops following after five failed polls in a row and says so, Fizzy #2188", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.getRefreshRun.mockRejectedValue(new Error("Bad gateway"));
		renderSection();
		const user = userEvent.setup({
			advanceTimers: vi.advanceTimersByTime,
		});

		const refreshNow = await screen.findByRole("button", {
			name: /Refresh now/,
		});
		const readsBefore = api.get.mock.calls.length;
		await user.click(refreshNow);
		await waitFor(() => expect(api.getRefreshRun).toHaveBeenCalledTimes(1));
		for (let i = 0; i < 6; i++) {
			await act(() => vi.advanceTimersByTimeAsync(11_000));
		}

		expect(api.getRefreshRun).toHaveBeenCalledTimes(5);
		expect(
			screen.getByRole("button", { name: /Refresh now/ }),
		).not.toBeDisabled();
		// The page rereads, so the Overview shows what the server holds now.
		expect(api.get.mock.calls.length).toBeGreaterThan(readsBefore);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"The page stopped following the refresh after repeated errors.",
		);
		expect(liveRegion()).not.toHaveTextContent("Refreshing the Overview.");
	});

	it("counts only failed polls in a row: a successful poll starts the count again, Fizzy #2188", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const failed = () => new Error("Bad gateway");
		api.getRefreshRun
			.mockRejectedValueOnce(failed())
			.mockRejectedValueOnce(failed())
			.mockRejectedValueOnce(failed())
			.mockRejectedValueOnce(failed())
			.mockResolvedValueOnce(RUNNING)
			.mockRejectedValueOnce(failed())
			.mockRejectedValueOnce(failed())
			.mockRejectedValueOnce(failed())
			.mockRejectedValueOnce(failed())
			.mockReturnValue(new Promise(() => undefined));
		renderSection();
		const user = userEvent.setup({
			advanceTimers: vi.advanceTimersByTime,
		});

		await user.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		await waitFor(() => expect(api.getRefreshRun).toHaveBeenCalledTimes(1));
		for (let i = 0; i < 9; i++) {
			await act(() => vi.advanceTimersByTimeAsync(11_000));
		}

		// Nine polls, never five failures in a row: still following.
		expect(api.getRefreshRun).toHaveBeenCalledTimes(10);
		expect(
			screen.getByRole("button", { name: /Refreshing…/ }),
		).toBeDisabled();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("says why nothing started when a run without an id is already in progress, Fizzy #2188", async () => {
		api.startRefresh.mockRejectedValue(
			new ORPCError("CONFLICT", {
				data: { code: "OVERVIEW_REFRESH_IN_PROGRESS", runId: null },
			}),
		);
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);

		expect(await screen.findByRole("alert")).toHaveTextContent(
			"The Overview cannot be refreshed right now.",
		);
		// It still rereads what is there.
		await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
		expect(api.getRefreshRun).not.toHaveBeenCalled();
	});

	it("sends one start when Try again is double-clicked, Fizzy #2188", async () => {
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				failedRun: {
					...COMPLETED_RUN,
					id: "run-failed",
					status: "FAILED",
					errorCode: "PROVIDER_ERROR",
				},
			}),
		);
		const started = deferred<unknown>();
		api.startRefresh.mockReturnValue(started.promise);
		renderSection();

		const retry = await screen.findByRole("button", { name: "Try again" });
		await userEvent.dblClick(retry);

		expect(api.startRefresh).toHaveBeenCalledTimes(1);
		expect(retry).toBeDisabled();
	});

	it("announces a failed run", async () => {
		api.getRefreshRun.mockResolvedValue({
			...RUNNING,
			status: "FAILED",
			errorCode: "RETRIEVAL_FAILED",
		});
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		await waitFor(() =>
			expect(liveRegion()).toHaveTextContent(
				"The Overview refresh failed. Nothing changed.",
			),
		);
	});

	it("attaches to the active run when the server says a refresh is already in progress", async () => {
		api.startRefresh.mockRejectedValue(
			new ORPCError("CONFLICT", {
				data: {
					code: "OVERVIEW_REFRESH_IN_PROGRESS",
					runId: "run-elsewhere",
					mode: "DO_BOTH",
				},
			}),
		);
		api.getRefreshRun.mockReturnValue(new Promise(() => undefined));
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);

		await waitFor(() =>
			expect(api.getRefreshRun).toHaveBeenCalledWith({
				projectId: PROJECT_ID,
				runId: "run-elsewhere",
			}),
		);
		expect(
			screen.getByRole("button", { name: /Refreshing…/ }),
		).toBeDisabled();
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("attaches on page load to a run the Overview read reports in progress", async () => {
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				activeRun: { ...RUNNING, id: "run-on-load" },
			}),
		);
		api.getRefreshRun.mockReturnValue(new Promise(() => undefined));
		renderSection();

		await waitFor(() =>
			expect(api.getRefreshRun).toHaveBeenCalledWith({
				projectId: PROJECT_ID,
				runId: "run-on-load",
			}),
		);
		expect(api.startRefresh).not.toHaveBeenCalled();
	});

	it("says why a refused start was refused", async () => {
		api.startRefresh.mockRejectedValue(
			new ORPCError("CONFLICT", {
				data: { code: "OVERVIEW_BUSY", retryable: true },
			}),
		);
		renderSection();

		await userEvent.click(
			await screen.findByRole("button", { name: /Refresh now/ }),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Someone else is changing this Overview. Try again in a moment.",
		);
	});

	it("rereads and follows the run when the start answer is lost, Fizzy #2188", async () => {
		api.startRefresh.mockRejectedValue(new TypeError("Failed to fetch"));
		renderSection();

		const button = await screen.findByRole("button", {
			name: /Refresh now/,
		});
		// The start committed on the server, but its answer never arrived:
		// the reread reports the run, and the page follows it.
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				activeRun: {
					...COMPLETED_RUN,
					id: "run-lost-answer",
					status: "RUNNING",
					completedAt: null,
				},
			}),
		);
		await userEvent.click(button);

		await waitFor(() =>
			expect(api.getRefreshRun).toHaveBeenCalledWith({
				projectId: PROJECT_ID,
				runId: "run-lost-answer",
			}),
		);
		// The run proves the start went through: no failure is claimed.
		await waitFor(() =>
			expect(
				screen.queryByText(/could not be started/i),
			).not.toBeInTheDocument(),
		);
	});

	it("explains a missing AI provider instead of failing on click", async () => {
		api.get.mockResolvedValue(
			makeView({
				lastCompletedRun: COMPLETED_RUN,
				aiProviderAvailable: false,
			}),
		);
		renderSection();

		const button = await screen.findByRole("button", {
			name: /Refresh now/,
		});
		expect(button).toHaveAttribute("aria-disabled", "true");
		expect(button).toHaveAccessibleDescription(
			/Refreshing needs an AI provider/,
		);
		expect(
			screen.getByRole("link", { name: "Set up an AI provider" }),
		).toHaveAttribute("href", "/app/example-org/settings/ai-providers");

		await userEvent.click(button);
		expect(api.startRefresh).not.toHaveBeenCalled();
	});

	it("backs off from about 2 s to a 10 s cap", () => {
		expect(refreshPollDelay(0)).toBe(2_000);
		expect(refreshPollDelay(1)).toBe(2_000);
		expect(refreshPollDelay(2)).toBe(3_000);
		expect(refreshPollDelay(20)).toBe(10_000);
	});
});
