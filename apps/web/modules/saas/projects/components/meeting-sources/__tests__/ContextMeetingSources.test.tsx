/**
 * @vitest-environment jsdom
 */

/**
 * Meetings on the Context tab before they have any context (Fizzy #3507).
 *
 * A meeting linked from the calendar has no context row until its first
 * transcript syncs. Until then the Context tab lists it as waiting, or as not
 * syncing when the last attempt failed, so adding a meeting from either page
 * never looks like nothing happened.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", async () =>
	(await import("../../../__tests__/en-copy")).nextIntlMock(),
);

const mocks = vi.hoisted(() => ({
	listLinkedMeetings: vi.fn(),
	openSeries: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			meetingTranscriptSync: {
				listLinkedMeetings: mocks.listLinkedMeetings,
			},
		},
	},
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			contexts: { list: { key: (opts: unknown) => ["contexts", opts] } },
		},
	},
}));

vi.mock("@saas/meetings/components", () => ({
	LinkedMeetingSelector: () => null,
}));

vi.mock("../TranscriptFolderProgress", () => ({
	TranscriptFolderProgress: ({ onReview }: { onReview?: () => void }) =>
		onReview ? (
			<button type="button" onClick={onReview}>
				Review folders
			</button>
		) : null,
}));

vi.mock("../AddMeetingMenu", () => ({
	AddMeetingMenu: ({ parlumeHref }: { parlumeHref?: string }) =>
		parlumeHref ? <a href={parlumeHref}>Parlume</a> : null,
	useMeetingSourceDialogs: ({ project }: { project?: unknown }) => ({
		openSeries: mocks.openSeries,
		dialogs: project ? <p>source dialogs</p> : null,
	}),
}));

import {
	ContextMeetingActions,
	ContextMeetingPlaceholders,
	meetingsAwaitingFirstTranscript,
} from "../ContextMeetingSources";

function linked(id: string, overrides: Record<string, unknown> = {}) {
	return {
		id,
		subject: `Series ${id}`,
		deactivatedAt: null,
		lastErrorMessage: null,
		_count: { transcripts: 0 },
		...overrides,
	};
}

function renderPlaceholders(project?: { id: string }) {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	const wrapper = ({ children }: { children: ReactNode }) => (
		<QueryClientProvider client={client}>{children}</QueryClientProvider>
	);
	const view = render(
		<ContextMeetingPlaceholders
			projectId="project-1"
			organizationId="org-1"
			project={project as never}
		/>,
		{ wrapper },
	);
	return { ...view, client };
}

beforeEach(() => {
	mocks.listLinkedMeetings.mockReset();
	mocks.openSeries.mockReset();
});

afterEach(() => {
	cleanup();
});

describe("meeting assistant navigation", () => {
	it.each([
		{
			enabled: true,
			org: "org-1",
			basePath: "/app/demo",
			manager: true,
			readOnly: false,
			visible: true,
		},
		{
			enabled: false,
			org: "org-1",
			basePath: "/app/demo",
			manager: true,
			readOnly: false,
			visible: false,
		},
		{
			enabled: true,
			org: null,
			basePath: "/app",
			manager: true,
			readOnly: false,
			visible: false,
		},
		{
			enabled: true,
			org: "org-1",
			basePath: "",
			manager: true,
			readOnly: false,
			visible: false,
		},
		{
			enabled: true,
			org: "org-1",
			basePath: "/app/demo",
			manager: false,
			readOnly: false,
			visible: false,
		},
		{
			enabled: true,
			org: "org-1",
			basePath: "/app/demo",
			manager: true,
			readOnly: true,
			visible: false,
		},
	])(
		"enforces flag, workspace and project controls %j",
		({ enabled, org, basePath, manager, readOnly, visible }) => {
			mocks.listLinkedMeetings.mockResolvedValue([]);
			render(
				<QueryClientProvider client={new QueryClient()}>
					<ContextMeetingActions
						projectId="p/1"
						organizationId={org}
						basePath={basePath}
						parlumeEnabled={enabled}
						project={{
							canManageMembers: manager,
							readOnlyMode: readOnly,
						}}
					/>
				</QueryClientProvider>,
			);
			const link = screen.queryByRole("link", { name: "Parlume" });
			if (visible) {
				expect(link).toHaveAttribute(
					"href",
					"/app/demo/projects/p%2F1/parlume",
				);
			} else {
				expect(link).toBeNull();
			}
		},
	);
});

describe("meetingsAwaitingFirstTranscript", () => {
	it("keeps only active meetings with no transcript yet", () => {
		const rows = [
			linked("new"),
			linked("synced", { _count: { transcripts: 3 } }),
			linked("stopped", { deactivatedAt: "2026-11-01T00:00:00Z" }),
		];
		expect(meetingsAwaitingFirstTranscript(rows).map((r) => r.id)).toEqual([
			"new",
		]);
	});
});

describe("ContextMeetingPlaceholders", () => {
	it("refreshes this project's sources once when a waiting meeting receives a transcript", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([linked("a"), linked("b")]);
		const { client } = renderPlaceholders();
		await screen.findByText("Series a");
		const invalidate = vi.spyOn(client, "invalidateQueries");
		mocks.listLinkedMeetings.mockResolvedValue([
			linked("a", { _count: { transcripts: 1 } }),
		]);
		await client.refetchQueries();
		await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
		expect(invalidate).toHaveBeenCalledWith({
			queryKey: [
				"contexts",
				{ input: { projectId: "project-1", organizationId: "org-1" } },
			],
		});
		await client.refetchQueries();
		expect(invalidate).toHaveBeenCalledTimes(1);
	});

	it.each([
		{ rows: [] },
		{
			rows: [
				linked("a", {
					deactivatedAt: new Date(),
					_count: { transcripts: 1 },
				}),
			],
		},
	])(
		"does not refresh sources when a meeting is unlinked (%#)",
		async ({ rows }) => {
			mocks.listLinkedMeetings
				.mockResolvedValueOnce([linked("a")])
				.mockResolvedValue(rows);
			const { client } = renderPlaceholders();
			await screen.findByText("Series a");
			const invalidate = vi.spyOn(client, "invalidateQueries");
			await client.refetchQueries();
			await waitFor(() =>
				expect(screen.queryByText("Series a")).toBeNull(),
			);
			expect(invalidate).not.toHaveBeenCalled();
		},
	);

	it.each([
		["project-2", "org-1"],
		["project-1", "org-2"],
	])(
		"does not transfer meeting transitions across %s in %s",
		async (projectId, organizationId) => {
			mocks.listLinkedMeetings
				.mockResolvedValueOnce([linked("a")])
				.mockResolvedValue([
					linked("a", { _count: { transcripts: 1 } }),
					linked("b"),
				]);
			const { client, rerender } = renderPlaceholders();
			await screen.findByText("Series a");
			const invalidate = vi.spyOn(client, "invalidateQueries");
			rerender(
				<ContextMeetingPlaceholders
					projectId={projectId}
					organizationId={organizationId}
				/>,
			);
			await screen.findByText("Series b");
			expect(invalidate).not.toHaveBeenCalled();
		},
	);

	it("offers series repair to managers on sync failure", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([
			linked("a", { lastErrorMessage: "Reconnect Teams." }),
		]);
		renderPlaceholders({ id: "project-1" });
		fireEvent.click(
			await screen.findByRole("button", { name: "Review sync" }),
		);
		expect(mocks.openSeries).toHaveBeenCalledTimes(1);
	});

	it("recovers a failed status check without displaying stale subjects", async () => {
		mocks.listLinkedMeetings
			.mockResolvedValueOnce([linked("a")])
			.mockRejectedValueOnce(new Error("denied"))
			.mockResolvedValue([linked("b")]);
		const { client } = renderPlaceholders();
		await screen.findByText("Series a");
		await client.refetchQueries();
		const retry = await screen.findByRole("button", {
			name: "Check again",
		});
		expect(screen.queryByText("Series a")).toBeNull();
		fireEvent.click(retry);
		expect(await screen.findByText("Series b")).toBeVisible();
	});

	it("opens the folder settings from a folder that needs attention", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([]);
		renderPlaceholders({ id: "project-1" });

		expect(await screen.findByText("source dialogs")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Review folders" }));
		expect(mocks.openSeries).toHaveBeenCalledTimes(1);
	});

	it("offers no folder settings to someone who may not change sources", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([linked("a")]);
		renderPlaceholders();
		await screen.findByRole("region");

		expect(screen.queryByText("source dialogs")).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Review folders" }),
		).toBeNull();
	});

	it("lists a newly linked meeting as waiting for its first transcript", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([
			linked("a"),
			linked("b", { _count: { transcripts: 1 } }),
		]);
		renderPlaceholders();

		const section = await screen.findByRole("region", {
			name: "Meetings waiting for a transcript",
		});
		expect(section).toHaveTextContent("Series a");
		expect(section).toHaveTextContent("Waiting for its first transcript");
		expect(section).not.toHaveTextContent("Series b");
	});

	it("says a meeting is not syncing, and why, instead of waiting forever", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([
			linked("a", {
				lastErrorMessage:
					"The Microsoft account needs to sign in again.",
			}),
		]);
		renderPlaceholders();

		const section = await screen.findByRole("region", {
			name: "Meetings waiting for a transcript",
		});
		expect(section).toHaveTextContent(
			"Not syncing: The Microsoft account needs to sign in again.",
		);
		expect(section).not.toHaveTextContent(
			"Waiting for its first transcript",
		);
	});

	it("lists no meeting once every one has a transcript", async () => {
		mocks.listLinkedMeetings.mockResolvedValue([
			linked("a", { _count: { transcripts: 2 } }),
		]);
		const { container } = renderPlaceholders();
		await vi.waitFor(() =>
			expect(mocks.listLinkedMeetings).toHaveBeenCalledWith({
				projectId: "project-1",
				organizationId: "org-1",
			}),
		);
		expect(
			screen.queryByRole("region", {
				name: "Meetings waiting for a transcript",
			}),
		).toBeNull();
		expect(container.textContent).toBe("");
	});
});
