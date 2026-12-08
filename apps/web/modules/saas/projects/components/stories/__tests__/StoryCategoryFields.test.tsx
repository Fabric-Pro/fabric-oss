import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { setForStory, fillForStory, invalidateQueries, toast } = vi.hoisted(
	() => ({
		setForStory: vi.fn(),
		fillForStory: vi.fn(),
		invalidateQueries: vi.fn(),
		toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
	}),
);

vi.mock("../../../../../shared/lib/orpc-client", () => ({
	orpcClient: {
		projects: { stories: { categories: { setForStory, fillForStory } } },
	},
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				get: { queryKey: () => ["get"] },
				board: { queryKey: () => ["board"] },
			},
		},
	},
}));
vi.mock("@tanstack/react-query", () => ({
	useQueryClient: () => ({ invalidateQueries }),
	useMutation: ({
		mutationFn,
		onSuccess,
	}: {
		mutationFn: (v: unknown) => Promise<unknown>;
		onSuccess?: (data: unknown) => void;
	}) => ({
		isPending: false,
		mutate: async (v: unknown) => {
			onSuccess?.(await mutationFn(v));
		},
	}),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("../StoryTagEditor", () => ({ StoryTagEditor: () => null }));
vi.mock("../../../hooks/useStoryCategories", () => ({
	useStoryCategories: () => ({ categories: [], invalidate: vi.fn() }),
}));

const { StoryCategoryFields, storyValuesForCategory } = await import(
	"../StoryCategoryFields"
);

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
			usageCount: 0,
		},
	],
};

const base = {
	projectId: "p1",
	storyId: "s1",
	organizationId: "org-1",
	categories: [area],
	canEdit: true,
	onChanged: vi.fn(),
};

beforeEach(() => {
	setForStory.mockReset().mockResolvedValue({});
	fillForStory.mockReset();
	invalidateQueries.mockReset();
	toast.success.mockReset();
	toast.info.mockReset();
});

describe("storyValuesForCategory", () => {
	it("reads catalog values from category tags, including legacy spellings", () => {
		const tags = [
			{ id: "t1", value: "area:Payment" },
			{ id: "t2", value: "area:payments" },
			{ id: "t3", value: "frontend" },
		];
		expect(storyValuesForCategory(tags, area).map((v) => v.id)).toEqual([
			"v1",
		]);
	});
});

describe("StoryCategoryFields", () => {
	it("shows the item's values as chips under the category name", () => {
		render(
			<StoryCategoryFields
				{...base}
				tags={[{ id: "t1", value: "area:payments" }]}
			/>,
		);
		// The label, and the "+ Area" picker button.
		expect(screen.getAllByText("Area")).toHaveLength(2);
		expect(screen.getByText("Payments")).toBeInTheDocument();
		expect(screen.queryByText("Roadmap")).not.toBeInTheDocument();
	});

	it("removes a value by saving the remaining ones", async () => {
		render(
			<StoryCategoryFields
				{...base}
				tags={[
					{ id: "t1", value: "area:payments" },
					{ id: "t2", value: "area:roadmap" },
				]}
			/>,
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Remove Area Payments" }),
		);
		expect(setForStory).toHaveBeenCalledWith(
			expect.objectContaining({
				categoryKey: "area",
				values: [{ id: "v2" }],
			}),
		);
		expect(base.onChanged).toHaveBeenCalled();
	});

	it("hides edit controls without edit rights", () => {
		render(
			<StoryCategoryFields
				{...base}
				canEdit={false}
				tags={[{ id: "t1", value: "area:payments" }]}
			/>,
		);
		expect(screen.queryByRole("button", { name: "Set Area" })).toBeNull();
		expect(
			screen.queryByRole("button", { name: "Remove Area Payments" }),
		).toBeNull();
	});

	it("renders nothing when the project has no categories", () => {
		const { container } = render(
			<StoryCategoryFields {...base} categories={[]} tags={[]} />,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("fills the item's categories with AI and says what it chose", async () => {
		fillForStory.mockResolvedValue({
			results: [
				{
					storyId: "s1",
					categoryKey: "area",
					values: ["Payments"],
					skipped: false,
				},
			],
		});
		render(
			<StoryCategoryFields
				{...base}
				categories={[{ ...area, instruction: "Pick the area." }]}
				tags={[]}
			/>,
		);
		await userEvent.click(
			screen.getByRole("button", { name: /Fill with AI/ }),
		);
		expect(fillForStory).toHaveBeenCalledWith({
			projectId: "p1",
			storyId: "s1",
			organizationId: "org-1",
		});
		expect(toast.success).toHaveBeenCalledWith("Filled with AI", {
			description: "Area: Payments",
		});
		expect(invalidateQueries).toHaveBeenCalled();
	});

	it("disables Fill with AI until a category has an instruction", () => {
		render(<StoryCategoryFields {...base} tags={[]} />);
		expect(
			screen.getByRole("button", { name: /Fill with AI/ }),
		).toBeDisabled();
	});
});
