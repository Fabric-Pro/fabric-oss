/** Board tiles show each enabled work item category as a chip group. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { UserStory } from "../../../lib/stories/types";
import { buildRowCategories } from "../../../lib/story-category-view";
import { StoryTile } from "../StoryTile";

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

const area = {
	id: "c1",
	key: "area",
	name: "Area",
	isSystem: true,
	values: [
		{
			id: "v1",
			slug: "payments",
			name: "Payments",
			aliases: [],
			usageCount: 1,
		},
		{
			id: "v2",
			slug: "roadmap",
			name: "Roadmap",
			aliases: [],
			usageCount: 1,
		},
	],
};

function renderTile(groupedBy: string | null) {
	const client = new QueryClient();
	return render(
		<QueryClientProvider client={client}>
			<StoryTile
				story={buildStory({
					tags: [
						{ id: "t1", value: "area:payments", createdById: null },
						{ id: "t2", value: "area:roadmap", createdById: null },
					],
				})}
				projectId="project_1"
				columnOrder={["title", "stage", "category:area", "sync"]}
				rowCategories={buildRowCategories(
					[area],
					["category:area"],
					() => true,
					groupedBy,
				)}
			/>
		</QueryClientProvider>,
	);
}

describe("StoryTile — category chips", () => {
	it("shows the item's values of an enabled category", () => {
		renderTile(null);
		expect(screen.getByText("Payments")).toBeInTheDocument();
		expect(screen.getByText("Roadmap")).toBeInTheDocument();
	});

	it("leaves them out when the board is grouped by that category", () => {
		renderTile("area");
		expect(screen.queryByText("Payments")).toBeNull();
	});
});
