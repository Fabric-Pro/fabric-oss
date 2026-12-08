/**
 * A roadmap row stays light until someone uses it: menus, dialogs and their
 * queries/mutations mount on open, and tooltips mount when the pointer or
 * keyboard focus first enters the row. A Layout or Group-by switch remounts
 * every row of a large roadmap, so these are the per-row costs it pays.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserStory } from "../../../lib/stories/types";
import { StoryCard } from "../StoryCard";

const mutationHooks = vi.hoisted(() => ({ mounted: 0 }));

vi.mock("@tanstack/react-query", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@tanstack/react-query")>();
	const { useRef } = await import("react");
	return {
		...actual,
		useMutation: ((...args: Parameters<typeof actual.useMutation>) => {
			const counted = useRef(false);
			if (!counted.current) {
				counted.current = true;
				mutationHooks.mounted += 1;
			}
			return actual.useMutation(...args);
		}) as typeof actual.useMutation,
	};
});

vi.mock("@dnd-kit/sortable", () => ({
	useSortable: () => ({
		attributes: {},
		listeners: {},
		setNodeRef: vi.fn(),
		transform: null,
		transition: undefined,
		isDragging: false,
	}),
}));

vi.mock("next-intl", () => ({
	useLocale: () => "en",
	useTranslations: () => {
		const t = (key: string) => key;
		t.rich = (key: string) => key;
		return t;
	},
}));

vi.mock("../../../../../shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: {
			stories: { updateDraftingStage: vi.fn(), update: vi.fn() },
		},
	},
}));

vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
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
							queryFn: async () => ({ statuses: [] }),
						}),
					},
				},
				board: { queryKey: () => ["stories-list"] },
				get: {
					queryOptions: (o: { input: unknown }) => ({
						queryKey: ["stories-get", o.input],
						queryFn: async () => ({ story: { description: "" } }),
					}),
					queryKey: () => ["stories-get"],
				},
				queueForKanban: {
					mutationOptions: () => ({ mutationFn: async () => ({}) }),
				},
			},
		},
	},
}));

vi.mock("@saas/auth/hooks/use-session", () => ({
	useSession: () => ({
		user: { id: "user_1", name: "Example User" },
		session: { id: "session_1" },
		loaded: true,
		reloadSession: vi.fn(),
	}),
}));

vi.mock("@saas/organizations/hooks/use-organization-context", () => ({
	useOrganizationContext: () => ({
		organizationId: null,
		organizationSlug: null,
		organizationName: null,
		basePath: "/app",
		isOrgContext: false,
		isPersonalContext: true,
		isOrganizationAdmin: false,
		userRole: null,
		loaded: true,
		organization: null,
	}),
}));

vi.mock("sonner", () => ({
	toast: Object.assign(vi.fn(), {
		success: vi.fn(),
		error: vi.fn(),
		info: vi.fn(),
		warning: vi.fn(),
	}),
}));

afterEach(() => {
	mutationHooks.mounted = 0;
});

function buildStory(overrides: Partial<UserStory> = {}): UserStory {
	return {
		id: "story_1",
		identifier: "F-001",
		title: "Example work item",
		description: null,
		acceptanceCriteria: null,
		statusId: "status_1",
		kind: "FEATURE",
		priority: "P2_MEDIUM",
		size: "M",
		storyPoints: null,
		order: 1,
		roadmapOrder: 1,
		tags: [],
		tasks: [],
		assigneeId: null,
		createdById: "user_1",
		createdAt: new Date("2026-10-01T00:00:00.000Z"),
		updatedAt: new Date("2026-10-01T00:00:00.000Z"),
		externalId: null,
		externalUrl: null,
		pmAutoSyncEnabled: false,
		source: "manual",
		version: 1,
		draftingStage: "DRAFT",
		draftingStageUpdatedAt: null,
		deliveryTrack: "SPIKE",
		dependsOnRefs: [],
		dependsOnPhases: [],
		latestCodingRun: null,
		...overrides,
	} as UserStory;
}

function renderRow(story: UserStory = buildStory()) {
	const client = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});
	return render(
		<QueryClientProvider client={client}>
			<StoryCard
				story={story}
				projectId="project_1"
				onSelect={vi.fn()}
				onDelete={vi.fn()}
				hasPMIntegration
				pmToolName="Example PM"
				showProvenance
			/>
		</QueryClientProvider>,
	);
}

describe("StoryCard — light until used", () => {
	it("mounts no menu or dialog mutations until the kebab menu opens", async () => {
		const user = userEvent.setup();
		renderRow();
		// Only the PM auto-sync toggle owns a mutation on the row itself.
		const atMount = mutationHooks.mounted;
		expect(atMount).toBeLessThanOrEqual(1);

		await user.click(screen.getByRole("button", { name: "Story actions" }));
		const menu = await screen.findByRole("menu");
		expect(within(menu).getByText("Change priority")).toBeInTheDocument();
		// Kanban queue, priority, AI re-assess and hide/unhide.
		expect(mutationHooks.mounted - atMount).toBeGreaterThanOrEqual(4);
	});

	it("mounts the right-click menu's mutations only when it opens", async () => {
		const view = renderRow();
		const atMount = mutationHooks.mounted;
		const row = view.container.querySelector(
			"[data-row-layout]",
		) as HTMLElement;
		fireEvent.contextMenu(row);
		expect(await screen.findByRole("menu")).toBeInTheDocument();
		expect(mutationHooks.mounted).toBeGreaterThan(atMount);
	});

	it("mounts the PM failure panel when its badge is first opened", async () => {
		const user = userEvent.setup();
		renderRow(
			buildStory({
				lastPmSyncStatus: "FAILED",
				lastPmSyncError: "Example failure",
			}),
		);
		const atMount = mutationHooks.mounted;
		await user.click(
			screen.getByRole("button", { name: /PM sync failed/i }),
		);
		expect(await screen.findByRole("dialog")).toBeInTheDocument();
		// Retry, unlink & re-create, link existing, relink.
		expect(mutationHooks.mounted - atMount).toBe(4);
	});
});

describe("StoryCard — tooltips mount when the row is first entered", () => {
	it("renders tooltip triggers as plain elements until the pointer enters", async () => {
		const view = renderRow();
		const chip = () => screen.getByTestId("delivery-track-chip");
		// A Radix tooltip trigger carries data-state; the plain element does not.
		expect(chip()).not.toHaveAttribute("data-state");

		const row = view.container.querySelector(
			"[data-story-id]",
		) as HTMLElement;
		await userEvent.hover(row);
		expect(chip()).toHaveAttribute("data-state", "closed");

		await userEvent.hover(chip());
		expect(await screen.findByRole("tooltip")).toBeInTheDocument();
	});

	it("keeps the fitted second line after the tooltips mount", async () => {
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
			120,
		);
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
			function (this: HTMLElement) {
				const width =
					this.style.display === "none"
						? 0
						: this.dataset.secondaryKind
							? 90
							: 0;
				return {
					x: 0,
					y: 0,
					left: 0,
					right: width,
					top: 0,
					bottom: 20,
					width,
					height: 20,
					toJSON: () => ({}),
				} as DOMRect;
			},
		);
		const view = renderRow(buildStory({ estimateConfidence: "LOW" }));
		const hiddenKinds = () =>
			Array.from(
				view.container.querySelectorAll<HTMLElement>(
					"[data-secondary-kind]",
				),
			)
				.filter((el) => el.style.display === "none")
				.map((el) => el.dataset.secondaryKind);
		const before = hiddenKinds();
		expect(before).toContain("estimate");
		await userEvent.hover(
			view.container.querySelector("[data-story-id]") as HTMLElement,
		);
		// The estimate chip is a tooltip trigger, re-created on arming.
		expect(screen.getByTestId("estimate-confidence-chip")).toHaveAttribute(
			"data-state",
		);
		expect(hiddenKinds()).toEqual(before);
		vi.restoreAllMocks();
	});

	it("keeps keyboard focus on the element that armed the row", async () => {
		renderRow(buildStory({ externalId: "EX-1", pmTicketStatus: "QA" }));
		const status = screen.getByTestId("pm-ticket-status");
		expect(status).not.toHaveAttribute("data-state");
		act(() => {
			status.focus();
		});
		// Arming re-created the trigger; focus moved to the new node.
		const armed = screen.getByTestId("pm-ticket-status");
		await waitFor(() => expect(armed).toHaveFocus());
		expect(armed).toHaveAttribute("data-state");
	});
});
