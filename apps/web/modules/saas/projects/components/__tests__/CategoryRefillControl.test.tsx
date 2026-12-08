import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
	refill: vi.fn(),
	refillStatus: vi.fn(),
}));

vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { projects: { stories: { categories: api } } },
}));
vi.mock("@shared/lib/orpc-query-utils", () => ({
	orpc: {
		projects: {
			stories: {
				categories: {
					refillStatus: {
						queryKey: () => ["refillStatus"],
						queryOptions: () => ({
							queryKey: ["refillStatus"],
							queryFn: api.refillStatus,
						}),
					},
				},
			},
		},
	},
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const { CategoryRefillControl } = await import("../CategoryRefillControl");

const area = {
	id: "c1",
	key: "area",
	name: "Area",
	isSystem: true,
	instruction: "Choose the product area.",
	values: [],
};

function renderControl(categories = [area], canEdit = true) {
	const onFinished = vi.fn();
	render(
		<QueryClientProvider
			client={
				new QueryClient({
					defaultOptions: { queries: { retry: false } },
				})
			}
		>
			<CategoryRefillControl
				projectId="p1"
				organizationId="org-1"
				categories={categories}
				canEdit={canEdit}
				onFinished={onFinished}
			/>
		</QueryClientProvider>,
	);
	return { onFinished };
}

beforeEach(() => {
	vi.clearAllMocks();
	api.refillStatus.mockResolvedValue({ job: null });
});

describe("CategoryRefillControl", () => {
	it("starts a refill of open items after the person confirms", async () => {
		api.refill.mockResolvedValue({
			workflowId: "wf",
			job: {
				status: "RUNNING",
				itemsTotal: 12,
				itemsProcessed: 0,
				valuesAssigned: 0,
				error: null,
				startedAt: new Date(),
				completedAt: null,
			},
		});
		renderControl();

		await userEvent.click(
			screen.getByRole("button", { name: /Fill existing items with AI/ }),
		);
		expect(screen.getByRole("dialog")).toHaveTextContent("Area");
		await userEvent.click(screen.getByRole("button", { name: "Start" }));

		expect(api.refill).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "org-1",
			includeClosed: false,
		});
		expect(await screen.findByRole("status")).toHaveTextContent(
			"Filling… 0 of 12 items",
		);
	});

	it("cannot start before a category has an instruction", () => {
		renderControl([{ ...area, instruction: null }]);
		expect(
			screen.getByRole("button", { name: /Fill existing items with AI/ }),
		).toBeDisabled();
	});

	it("shows the last result, and a viewer without edit rights gets no button", async () => {
		api.refillStatus.mockResolvedValue({
			job: {
				status: "COMPLETED",
				itemsTotal: 1,
				itemsProcessed: 1,
				valuesAssigned: 1,
				error: null,
				startedAt: new Date(),
				completedAt: null,
			},
		});
		renderControl([area], false);

		expect(
			await screen.findByText("Last refill: 1 item, 1 value set"),
		).toBeInTheDocument();
		expect(
			screen.queryByRole("button", { name: /Fill existing items/ }),
		).toBeNull();
	});

	it("names why the last refill stopped", async () => {
		api.refillStatus.mockResolvedValue({
			job: {
				status: "FAILED",
				itemsTotal: 4,
				itemsProcessed: 2,
				valuesAssigned: 2,
				error: "Set up an AI model first.",
				startedAt: new Date(),
				completedAt: new Date(),
			},
		});
		renderControl();
		await waitFor(() =>
			expect(screen.getByText("Set up an AI model first.")).toBeVisible(),
		);
	});
});
