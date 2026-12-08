/**
 * Starting a category refill and reading its status: the one implementation
 * behind the oRPC procedures, the v1 routes and the MCP tools.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	listCategories: vi.fn(),
	findProject: vi.fn(),
	findJob: vi.fn(),
	createJob: vi.fn(),
	failJob: vi.fn(),
	start: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: {
		project: { findUnique: mocks.findProject },
		backgroundJob: { findFirst: mocks.findJob },
	},
	listStoryCategories: mocks.listCategories,
	createBackgroundJob: mocks.createJob,
	failBackgroundJob: mocks.failJob,
}));
vi.mock("@repo/logs", () => ({ logger: { error: vi.fn() } }));
vi.mock("@repo/temporal", () => ({
	getTemporalClient: async () => ({ workflow: { start: mocks.start } }),
}));
vi.mock("../../../../lib/temporal-correlation", () => ({
	withCorrelationMemo: (options: unknown) => options,
}));

const {
	latestStoryCategoryRefill,
	startStoryCategoryRefill,
	storyCategoryRefillWorkflowId,
} = await import("../story-category-refill");

const area = { key: "area", name: "Area", instruction: "Pick the area." };
const customer = { key: "customer", name: "Customer", instruction: null };
const input = { projectId: "p1", organizationId: "org-1", userId: "u1" };

beforeEach(() => {
	vi.clearAllMocks();
	mocks.listCategories.mockResolvedValue([area, customer]);
	mocks.findProject.mockResolvedValue({ name: "Example project" });
	mocks.start.mockResolvedValue({ firstExecutionRunId: "run-1" });
	mocks.findJob.mockResolvedValue({
		status: "RUNNING",
		counts: { itemsTotal: 40, itemsProcessed: 20, valuesAssigned: 18 },
		error: null,
		startedAt: new Date("2026-12-03T10:00:00Z"),
		completedAt: null,
	});
});

describe("startStoryCategoryRefill", () => {
	it("starts one run per project over the categories with an instruction", async () => {
		const result = await startStoryCategoryRefill(input);

		expect(mocks.start).toHaveBeenCalledWith(
			"refillStoryCategoriesWorkflow",
			expect.objectContaining({
				workflowId: storyCategoryRefillWorkflowId("p1"),
				workflowIdConflictPolicy: "FAIL",
				args: [
					{
						projectId: "p1",
						organizationId: "org-1",
						userId: "u1",
						categoryKeys: ["area"],
						includeClosed: false,
					},
				],
			}),
		);
		expect(mocks.createJob).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: "STORY_CATEGORY_REFILL",
				title: "Area · Example project",
				projectId: "p1",
				organizationId: "org-1",
				runId: "run-1",
				sourceId: "p1",
			}),
		);
		expect(result.job).toMatchObject({
			status: "RUNNING",
			itemsTotal: 40,
			itemsProcessed: 20,
		});
	});

	it("refuses when no chosen category has an instruction", async () => {
		await expect(
			startStoryCategoryRefill({ ...input, categoryKeys: ["customer"] }),
		).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
		expect(mocks.start).not.toHaveBeenCalled();
	});

	it("refuses a second run while one is running", async () => {
		const running = new Error("Workflow execution already started");
		running.name = "WorkflowExecutionAlreadyStartedError";
		mocks.start.mockRejectedValue(running);

		await expect(startStoryCategoryRefill(input)).rejects.toMatchObject({
			code: "CONFLICT",
		});
		expect(mocks.createJob).not.toHaveBeenCalled();
	});

	it("records a failed start on the Job Hub and reports it", async () => {
		mocks.start.mockRejectedValue(new Error("temporal unreachable"));

		await expect(startStoryCategoryRefill(input)).rejects.toMatchObject({
			code: "INTERNAL_SERVER_ERROR",
		});
		expect(mocks.failJob).toHaveBeenCalledWith(
			{ workflowId: storyCategoryRefillWorkflowId("p1"), sourceId: "p1" },
			expect.objectContaining({ errorClass: "DispatchFailed" }),
		);
	});
});

describe("latestStoryCategoryRefill", () => {
	it("is null when no refill ran", async () => {
		mocks.findJob.mockResolvedValue(null);
		await expect(latestStoryCategoryRefill("p1")).resolves.toBeNull();
	});

	it("reads missing counts as unknown total and zero progress", async () => {
		mocks.findJob.mockResolvedValue({
			status: "FAILED",
			counts: {},
			error: "Stopped.",
			startedAt: new Date("2026-12-03T10:00:00Z"),
			completedAt: new Date("2026-12-03T10:01:00Z"),
		});
		await expect(latestStoryCategoryRefill("p1")).resolves.toMatchObject({
			status: "FAILED",
			itemsTotal: null,
			itemsProcessed: 0,
			valuesAssigned: 0,
			error: "Stopped.",
		});
		expect(mocks.findJob).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { projectId: "p1", kind: "STORY_CATEGORY_REFILL" },
			}),
		);
	});
});
