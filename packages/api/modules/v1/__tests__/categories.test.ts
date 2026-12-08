import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

class MockStoryCategoryError extends Error {
	constructor(
		readonly code: "NOT_FOUND" | "BAD_REQUEST" | "CONFLICT",
		message: string,
	) {
		super(message);
	}
}

const { mocks } = vi.hoisted(() => ({
	mocks: {
		resolveV1Context: vi.fn(),
		getProjectAccessById: vi.fn(),
		canUpdateProjectStory: vi.fn(),
		getVisibleStoryById: vi.fn(),
		getUserById: vi.fn(),
		listStoryCategories: vi.fn(),
		resolveStoryCategoryValue: vi.fn(),
		resolveOrCreateStoryCategoryValue: vi.fn(),
		setStoryCategoryValues: vi.fn(),
		canEditProjectSettings: vi.fn(),
		updateStoryCategorySettings: vi.fn(),
		setStoryCategoryValueDescription: vi.fn(),
		fillStoryCategories: vi.fn(),
		suggestCategoryInstruction: vi.fn(),
		scopes: [] as string[],
	},
}));

vi.mock("@repo/database", () => ({
	getProjectAccessById: mocks.getProjectAccessById,
	canUpdateProjectStory: mocks.canUpdateProjectStory,
	getVisibleStoryById: mocks.getVisibleStoryById,
	getUserById: mocks.getUserById,
	listStoryCategories: mocks.listStoryCategories,
	resolveStoryCategoryValue: mocks.resolveStoryCategoryValue,
	resolveOrCreateStoryCategoryValue: mocks.resolveOrCreateStoryCategoryValue,
	setStoryCategoryValues: mocks.setStoryCategoryValues,
	canEditProjectSettings: mocks.canEditProjectSettings,
	updateStoryCategorySettings: mocks.updateStoryCategorySettings,
	setStoryCategoryValueDescription: mocks.setStoryCategoryValueDescription,
	MAX_CATEGORY_INSTRUCTION_LENGTH: 4000,
	MAX_CATEGORY_VALUE_DESCRIPTION_LENGTH: 500,
	StoryCategoryError: MockStoryCategoryError,
}));

vi.mock("@repo/temporal/story-category-classifier", () => ({
	fillStoryCategories: mocks.fillStoryCategories,
	suggestCategoryInstruction: mocks.suggestCategoryInstruction,
}));

// The real middleware checks the key's declared scope; this stand-in records
// which scope each route asks for and refuses when the key lacks it.
vi.mock("../../external-api/middleware/api-key-auth", () => ({
	requireScope:
		(scope: string) =>
		async (
			c: { json: (b: unknown, s: number) => unknown },
			next: () => Promise<unknown>,
		) =>
			mocks.scopes.includes(scope)
				? next()
				: c.json({ error: { message: `missing ${scope}` } }, 403),
}));

vi.mock("../helpers", () => ({
	resolveV1Context: mocks.resolveV1Context,
	badRequest: (message: string) => ({ error: { message } }),
	notFound: (resource: string) => ({
		error: { message: `${resource} not found` },
	}),
	forbidden: (message: string) => ({ error: { message } }),
	ok: (data: unknown) => ({ data }),
}));

const { registerCategoryRoutes } = await import("../categories");

function buildApp() {
	const app = new Hono();
	registerCategoryRoutes(
		app as unknown as Parameters<typeof registerCategoryRoutes>[0],
	);
	return app;
}

const json = (body: unknown) => ({
	headers: { "Content-Type": "application/json" },
	body: JSON.stringify(body),
});

beforeEach(() => {
	for (const m of Object.values(mocks)) {
		if (typeof m === "function") {
			(m as ReturnType<typeof vi.fn>).mockReset();
		}
	}
	mocks.scopes = ["features:read", "features:write"];
	mocks.resolveV1Context.mockResolvedValue({
		userId: "user-1",
		organizationId: "org-1",
	});
	mocks.getProjectAccessById.mockResolvedValue({ id: "p1" });
	mocks.canUpdateProjectStory.mockResolvedValue(true);
	mocks.getVisibleStoryById.mockResolvedValue({ id: "s1" });
	mocks.getUserById.mockResolvedValue({ name: "Dev Example" });
	mocks.canEditProjectSettings.mockResolvedValue(true);
});

describe("GET /projects/:projectId/categories", () => {
	it("lists the catalog for a project the caller can see", async () => {
		mocks.listStoryCategories.mockResolvedValue([
			{ key: "area", values: [] },
		]);
		const res = await buildApp().request("/projects/p1/categories");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			data: { categories: [{ key: "area", values: [] }] },
		});
		expect(mocks.getProjectAccessById).toHaveBeenCalledWith(
			"p1",
			"user-1",
			"org-1",
		);
	});

	it("returns 404 for a project outside the caller's access", async () => {
		mocks.getProjectAccessById.mockResolvedValue(null);
		const res = await buildApp().request("/projects/p2/categories");
		expect(res.status).toBe(404);
		expect(mocks.listStoryCategories).not.toHaveBeenCalled();
	});

	it("refuses a key without features:read", async () => {
		mocks.scopes = [];
		const res = await buildApp().request("/projects/p1/categories");
		expect(res.status).toBe(403);
	});
});

describe("PUT /projects/:projectId/features/:id/categories/:key", () => {
	const put = (body: unknown) =>
		buildApp().request("/projects/p1/features/s1/categories/area", {
			method: "PUT",
			...json(body),
		});

	it("sets values by name and id for an editor", async () => {
		mocks.setStoryCategoryValues.mockResolvedValue({
			categoryKey: "area",
			values: [],
		});
		const res = await put({ values: [{ name: "Payments" }, { id: "v2" }] });
		expect(res.status).toBe(200);
		expect(mocks.setStoryCategoryValues).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: "p1",
				storyId: "s1",
				categoryKey: "area",
				values: [{ name: "Payments" }, { id: "v2" }],
				allowCreate: true,
				actorId: "user-1",
			}),
		);
	});

	it("checks the key owner's live permission even with the write scope", async () => {
		mocks.canUpdateProjectStory.mockResolvedValue(false);
		const res = await put({ values: [{ name: "Payments" }] });
		expect(res.status).toBe(403);
		expect(mocks.setStoryCategoryValues).not.toHaveBeenCalled();
	});

	it("keeps a scope failure distinct from a permission failure", async () => {
		mocks.scopes = ["features:read"];
		const res = await put({ values: [{ name: "Payments" }] });
		expect(res.status).toBe(403);
		expect((await res.json()).error.message).toBe("missing features:write");
		expect(mocks.canUpdateProjectStory).not.toHaveBeenCalled();
	});

	it("returns 404 for a work item outside the project", async () => {
		mocks.getVisibleStoryById.mockResolvedValue(null);
		const res = await put({ values: [] });
		expect(res.status).toBe(404);
	});

	it("rejects a malformed body", async () => {
		const res = await put({ values: [{}] });
		expect(res.status).toBe(400);
	});

	it("maps an unknown name with allowCreate false to 404", async () => {
		mocks.setStoryCategoryValues.mockRejectedValue(
			new MockStoryCategoryError("NOT_FOUND", "No Area value matches"),
		);
		const res = await put({
			values: [{ name: "Nope" }],
			allowCreate: false,
		});
		expect(res.status).toBe(404);
		expect(mocks.setStoryCategoryValues).toHaveBeenCalledWith(
			expect.objectContaining({ allowCreate: false }),
		);
	});
});

describe("category values", () => {
	it("returns 201 for a new value and 200 for a match", async () => {
		mocks.resolveOrCreateStoryCategoryValue
			.mockResolvedValueOnce({ value: { id: "v1" }, created: true })
			.mockResolvedValueOnce({ value: { id: "v1" }, created: false });
		const app = buildApp();
		const first = await app.request("/projects/p1/categories/area/values", {
			method: "POST",
			...json({ name: "Payments" }),
		});
		const second = await app.request(
			"/projects/p1/categories/area/values",
			{
				method: "POST",
				...json({ name: "payment" }),
			},
		);
		expect(first.status).toBe(201);
		expect(second.status).toBe(200);
	});

	it("resolves without creating", async () => {
		mocks.resolveStoryCategoryValue.mockResolvedValue(null);
		const res = await buildApp().request(
			"/projects/p1/categories/area/resolve",
			{ method: "POST", ...json({ name: "Unknown" }) },
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { value: null } });
		expect(mocks.resolveOrCreateStoryCategoryValue).not.toHaveBeenCalled();
	});
});

describe("POST /projects/:projectId/features/:id/categories/fill", () => {
	it("fills the work item's categories with project context for an editor", async () => {
		mocks.fillStoryCategories.mockResolvedValue([
			{
				storyId: "s1",
				categoryKey: "area",
				values: ["Payments"],
				skipped: false,
			},
		]);
		const res = await buildApp().request(
			"/projects/p1/features/s1/categories/fill",
			{ method: "POST", ...json({ categoryKeys: ["area"] }) },
		);
		expect(res.status).toBe(200);
		expect(mocks.fillStoryCategories).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "org-1",
			userId: "user-1",
			storyIds: ["s1"],
			categoryKeys: ["area"],
			withProjectContext: true,
		});
	});

	it("checks the key owner's live permission before any model call", async () => {
		mocks.canUpdateProjectStory.mockResolvedValue(false);
		const res = await buildApp().request(
			"/projects/p1/features/s1/categories/fill",
			{ method: "POST", ...json({}) },
		);
		expect(res.status).toBe(403);
		expect(mocks.fillStoryCategories).not.toHaveBeenCalled();
	});

	it("answers 412 when no AI model is set up", async () => {
		const err = new Error("No AI provider");
		err.name = "AIProviderNotConfiguredError";
		mocks.fillStoryCategories.mockRejectedValue(err);
		const res = await buildApp().request(
			"/projects/p1/features/s1/categories/fill",
			{ method: "POST", ...json({}) },
		);
		expect(res.status).toBe(412);
	});
});

describe("PATCH /projects/:projectId/categories/:key", () => {
	it("needs project-settings rights, not only the write scope", async () => {
		mocks.canEditProjectSettings.mockResolvedValue(false);
		const res = await buildApp().request("/projects/p1/categories/area", {
			method: "PATCH",
			...json({ instruction: "Pick the area." }),
		});
		expect(res.status).toBe(403);
		expect(mocks.updateStoryCategorySettings).not.toHaveBeenCalled();
	});

	it("saves the instruction and describes values by name", async () => {
		mocks.updateStoryCategorySettings.mockResolvedValue({ key: "area" });
		mocks.resolveOrCreateStoryCategoryValue.mockResolvedValue({
			value: { id: "v1" },
			created: false,
		});
		mocks.setStoryCategoryValueDescription.mockResolvedValue({ id: "v1" });
		const res = await buildApp().request("/projects/p1/categories/area", {
			method: "PATCH",
			...json({
				instruction: "Pick the area.",
				autoFill: true,
				valueDescriptions: [
					{ name: "Payments", description: "Billing and refunds" },
				],
			}),
		});
		expect(res.status).toBe(200);
		expect(mocks.updateStoryCategorySettings).toHaveBeenCalledWith({
			projectId: "p1",
			categoryKey: "area",
			instruction: "Pick the area.",
			autoFill: true,
			allowNewValues: undefined,
		});
		expect(mocks.setStoryCategoryValueDescription).toHaveBeenCalledWith({
			projectId: "p1",
			valueId: "v1",
			description: "Billing and refunds",
		});
	});
});

describe("POST /projects/:projectId/categories/:key/instruction/suggest", () => {
	it("returns 404 for a category the project does not have", async () => {
		mocks.listStoryCategories.mockResolvedValue([{ key: "area" }]);
		const res = await buildApp().request(
			"/projects/p1/categories/team/instruction/suggest",
			{ method: "POST", ...json({ goal: "Plan by team" }) },
		);
		expect(res.status).toBe(404);
		expect(mocks.suggestCategoryInstruction).not.toHaveBeenCalled();
	});

	it("requires a goal", async () => {
		const res = await buildApp().request(
			"/projects/p1/categories/area/instruction/suggest",
			{ method: "POST", ...json({}) },
		);
		expect(res.status).toBe(400);
	});
});
