/**
 * StoryActionsMenu (the board-tile kebab) — per-item AI entry eligibility.
 *
 * Exists because the eligibility gate was once wired into every OTHER priority
 * menu but left dangling here (hook declared, never used) — and nothing failed,
 * since this menu had no tests. These pin the gate to the shared rule: hidden
 * (CLOSED), DECLINED and completed (final-status) items offer no AI entries.
 */

import en from "@repo/i18n/translations/en.json";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const excerptNotice =
	"No generated summary yet. Showing an excerpt from the saved description.";
const readStory = vi.hoisted(() => vi.fn());

class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??=
	ResizeObserverStub;

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				board: {
					queryKey: () => ["stories-list"],
					key: () => ["stories-list"],
				},
				get: {
					key: () => ["stories-get"],
					queryOptions: ({ input }: { input: unknown }) => ({
						queryKey: ["stories-get", input],
						queryFn: () => readStory(input),
					}),
				},
				priorityHistory: { key: () => ["priority-history"] },
				// Fizzy #2048: the menu follows the body redraft a type change
				// starts. Nothing here converts anything, so it stays idle.
				regenerationStatus: {
					queryOptions: (o: { input: unknown }) => ({
						queryKey: ["story-regeneration-status", o.input],
						queryFn: async () => ({ status: "idle" }),
					}),
				},
				statuses: {
					list: {
						queryOptions: (o: { input: unknown }) => ({
							queryKey: ["statuses", o.input],
							queryFn: async () => ({
								statuses: [
									{ id: "status-open", isFinal: false },
									{ id: "status-done", isFinal: true },
								],
							}),
						}),
					},
				},
			},
		},
	},
}));

vi.mock("next-intl", () => ({
	useLocale: () => "en",
	useTranslations: (namespace?: string) => {
		const t = (key: string) =>
			namespace === "projects.stories.quickPreview" &&
			key === "descriptionExcerptNotice"
				? en.projects.stories.quickPreview.descriptionExcerptNotice
				: key;
		return Object.assign(t, {
			raw: (key: string) => key,
			has: () => false,
		});
	},
}));

vi.mock("../../../../../shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			stories: {
				update: vi.fn(),
				updateDraftingStage: vi.fn(),
				reprioritizeStory: vi.fn(),
				convertKind: vi.fn(),
			},
		},
	},
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		success: vi.fn(),
		error: vi.fn(),
		info: vi.fn(),
		loading: vi.fn(),
	}),
}));

import type { UserStory } from "../../../lib/stories/types";
import { StoryActionsMenu } from "../StoryActionsMenu";

function story(overrides: Partial<UserStory> = {}): UserStory {
	return {
		id: "s-1",
		identifier: "F-1",
		title: "Story",
		statusId: "status-open",
		kind: "FEATURE",
		priority: "P2_MEDIUM",
		draftingStage: "DRAFT",
		blocked: false,
		tags: [],
		tasks: [],
		...overrides,
	} as UserStory;
}

async function openPrioritySubmenu(target: UserStory) {
	const user = userEvent.setup();
	render(
		<StoryActionsMenu
			story={target}
			projectId="p-1"
			organizationId={null}
		/>,
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider
					client={
						new QueryClient({
							defaultOptions: { queries: { retry: false } },
						})
					}
				>
					{children}
				</QueryClientProvider>
			),
		},
	);
	await user.click(screen.getByRole("button"));
	await user.hover(await screen.findByText("Change priority"));
	return within(
		await screen.findByRole("menu", { name: /change priority/i }),
	);
}

describe("StoryActionsMenu — AI entry eligibility", () => {
	it("offers the single isolated AI entry on an active item (no list mode)", async () => {
		const submenu = await openPrioritySubmenu(story());
		expect(
			await submenu.findByText("Re-assess priority with AI"),
		).toBeInTheDocument();
		// The whole-list mode is not offered here — that lives on Re-prioritize.
		expect(
			submenu.queryByText("Weigh against the list"),
		).not.toBeInTheDocument();
	});

	it("withholds it on a DECLINED item", async () => {
		const submenu = await openPrioritySubmenu(
			story({ draftingStage: "DECLINED" }),
		);
		expect(submenu.getByText(/P0/)).toBeInTheDocument();
		expect(
			submenu.queryByText("Re-assess priority with AI"),
		).not.toBeInTheDocument();
	});

	it("withholds it on a completed (final-status) item", async () => {
		const submenu = await openPrioritySubmenu(
			story({ statusId: "status-done" }),
		);
		expect(submenu.getByText(/P0/)).toBeInTheDocument();
		expect(
			submenu.queryByText("Re-assess priority with AI"),
		).not.toBeInTheDocument();
	});
});

async function renderAndOpenMenu(
	target: UserStory,
	onDelete?: (id: string) => void,
) {
	const user = userEvent.setup();
	render(
		<StoryActionsMenu
			story={target}
			projectId="p-1"
			organizationId={null}
			onDelete={onDelete}
		/>,
		{
			wrapper: ({ children }: { children: ReactNode }) => (
				<QueryClientProvider client={new QueryClient()}>
					{children}
				</QueryClientProvider>
			),
		},
	);
	await user.click(screen.getByRole("button"));
}

describe("StoryActionsMenu — quick preview", () => {
	beforeEach(() => {
		readStory.mockReset();
	});

	it("shows empty states for an item without a saved digest or tags", async () => {
		await renderAndOpenMenu(
			story({ summaryDigest: null, hasDescription: false }),
		);

		const menu = within(await screen.findByRole("menu"));
		expect(menu.getByText("noSummary")).toBeInTheDocument();
		expect(menu.getByText("noTags")).toBeInTheDocument();
		expect(menu.queryByText(excerptNotice)).not.toBeInTheDocument();
		expect(readStory).not.toHaveBeenCalled();
	});

	it("shows a bounded excerpt of a long digest alongside the saved tags", async () => {
		await renderAndOpenMenu(
			story({
				summaryDigest: "Export activity history. ".repeat(20),
				hasDescription: true,
				tags: [{ id: "tag-1", value: "exports", createdById: null }],
			}),
		);

		const menu = within(await screen.findByRole("menu"));
		const excerpt = menu.getByText(/^Export activity history.*…$/);
		expect(excerpt.textContent?.length).toBeLessThanOrEqual(240);
		expect(menu.getByText("exports")).toBeInTheDocument();
		expect(menu.queryByText(excerptNotice)).not.toBeInTheDocument();
		expect(readStory).not.toHaveBeenCalled();
	});

	it("identifies a usable excerpt from the saved description", async () => {
		readStory.mockResolvedValueOnce({
			story: { description: "**Show** next bill date." },
		});
		await renderAndOpenMenu(
			story({ summaryDigest: null, hasDescription: true }),
		);

		const menu = await screen.findByRole("menu");
		const preview = within(menu);
		expect(await preview.findByText("Show next bill date.")).toBeVisible();
		expect(preview.getByText(excerptNotice)).toBeVisible();
		expect(menu).toHaveAccessibleDescription(/No generated summary yet\./);
		expect(readStory).toHaveBeenCalledExactlyOnceWith({
			projectId: "p-1",
			storyId: "s-1",
			organizationId: null,
		});
	});

	it("shows the empty state when a saved description has no usable text", async () => {
		readStory.mockResolvedValueOnce({ story: { description: "<br/>" } });
		await renderAndOpenMenu(
			story({ summaryDigest: null, hasDescription: true }),
		);

		const menu = within(await screen.findByRole("menu"));
		expect(await menu.findByText("noSummary")).toBeInTheDocument();
		expect(menu.queryByText(excerptNotice)).not.toBeInTheDocument();
	});
});

/**
 * The type conversion snaps the stage to DRAFT, which a deferred item may not
 * do — the server refuses it. The entry stays visible but disabled, with the
 * reason, rather than offering a click that ends in an error toast.
 */
describe("StoryActionsMenu — Change to bug on a deferred item", () => {
	async function openMenu(target: UserStory) {
		await renderAndOpenMenu(target);
		return screen.findByRole("menuitem", { name: /change to bug/i });
	}

	it("disables the entry and says why on a deferred item outside DRAFT", async () => {
		const item = await openMenu(
			story({ deliveryTrack: "DEFER", draftingStage: "PLACEHOLDER" }),
		);
		expect(item).toHaveAttribute("data-disabled");
		// Translations resolve to their key in this suite.
		expect(item).toHaveTextContent("deferredBlocked");
	});

	it("offers it on an item that is not deferred", async () => {
		const item = await openMenu(
			story({ deliveryTrack: "SPECIFY", draftingStage: "PLACEHOLDER" }),
		);
		expect(item).not.toHaveAttribute("data-disabled");
	});

	it("hides the convert-type option but offers Delete for an Initiative", async () => {
		await renderAndOpenMenu(story({ kind: "INITIATIVE" }), vi.fn());
		expect(await screen.findByText(/hide initiative/i)).toBeInTheDocument();
		expect(
			screen.queryByText(/Change to (bug|feature)/),
		).not.toBeInTheDocument();
		expect(screen.getByText("Delete")).toBeInTheDocument();
	});
});

describe("StoryActionsMenu — Hide / Unhide initiative label", () => {
	it("renders 'Hide initiative' for an active initiative", async () => {
		await renderAndOpenMenu(
			story({ kind: "INITIATIVE", draftingStage: "ACTIVE_ANALYSIS" }),
		);
		expect(
			await screen.findByRole("menuitem", { name: "Hide initiative" }),
		).toBeInTheDocument();
	});

	it("renders 'Unhide initiative' for a closed initiative", async () => {
		await renderAndOpenMenu(
			story({ kind: "INITIATIVE", draftingStage: "CLOSED" }),
		);
		expect(
			await screen.findByRole("menuitem", { name: "Unhide initiative" }),
		).toBeInTheDocument();
	});
});
