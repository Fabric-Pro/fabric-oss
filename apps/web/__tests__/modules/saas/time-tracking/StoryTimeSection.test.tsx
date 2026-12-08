/**
 * "My time on this item" opens the same read-only quick view as the day
 * view: the entry's saved details and its full note, with no save call.
 */

import type { TimeEntry } from "@saas/time-tracking/lib/time-entry-model";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const { entry, mockUpdate } = vi.hoisted(() => {
	const entry: TimeEntry = {
		id: "entry-1",
		projectId: "project-a",
		projectName: "Alpha",
		workDate: "2026-11-11",
		timezone: "Europe/Berlin",
		durationMinutes: 60,
		startAt: null,
		stopAt: null,
		activity: "TESTING",
		billable: true,
		description: "Ran the regression pass.\nFiled two follow-ups.",
		storyId: "story-1",
		storyIdentifier: "F-12",
		storyTitle: "Invoice export",
		startStopRequired: false,
		createdAt: "2026-11-11T08:00:00.000Z",
		updatedAt: "2026-11-11T08:00:00.000Z",
	};
	return { entry, mockUpdate: vi.fn() };
});

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		timeTracking: {
			listForStory: {
				queryOptions: () => ({
					queryKey: ["timeTracking", "listForStory"],
					queryFn: async () => ({ entries: [entry] }),
				}),
			},
			listLoggableProjects: {
				queryOptions: () => ({
					queryKey: ["timeTracking", "listLoggableProjects"],
					queryFn: async () => ({ projects: [] }),
				}),
			},
			updateEntry: { call: mockUpdate },
		},
	},
}));

vi.mock("@saas/time-tracking/components/StartTimerButton", () => ({
	StartTimerButton: () => null,
}));
vi.mock("@saas/time-tracking/components/TimeEntryForm", () => ({
	TimeEntryForm: () => null,
}));
vi.mock("@saas/time-tracking/components/DeleteEntryButton", () => ({
	DeleteEntryButton: () => null,
}));

import { StoryTimeSection } from "@saas/time-tracking/components/StoryTimeSection";

function renderSection() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={queryClient}>
			{children}
		</QueryClientProvider>
	);
	return render(
		<StoryTimeSection
			organizationId="org-1"
			projectId="project-a"
			story={{
				id: "story-1",
				identifier: "F-12",
				title: "Invoice export",
			}}
		/>,
		{ wrapper },
	);
}

describe("StoryTimeSection quick view", () => {
	it("opens the entry's quick view with its full note and saves nothing", async () => {
		const user = userEvent.setup();
		renderSection();

		await user.click(
			await screen.findByRole("button", { name: /^details/ }),
		);

		const card = await screen.findByTestId("time-entry-quick-view");
		expect(card.querySelector(".whitespace-pre-wrap")?.textContent).toBe(
			"Ran the regression pass.\nFiled two follow-ups.",
		);
		expect(card).toHaveTextContent("F-12 Invoice export");
		expect(mockUpdate).not.toHaveBeenCalled();
	});
});
