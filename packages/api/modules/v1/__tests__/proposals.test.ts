import { ORPCError } from "@orpc/client";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
	mocks: {
		resolveV1Context: vi.fn(),
		getProjectAccessById: vi.fn(),
		canUpdateProjectStory: vi.fn(),
		startProposalInvestigation: vi.fn(),
		getProposalInvestigation: vi.fn(),
		getVisibleStoryById: vi.fn(),
		startStoryPreInvestigation: vi.fn(),
		getStoryPreInvestigation: vi.fn(),
		scopes: [] as string[],
	},
}));

vi.mock("@repo/database", () => ({
	getProjectAccessById: mocks.getProjectAccessById,
	canUpdateProjectStory: mocks.canUpdateProjectStory,
	getVisibleStoryById: mocks.getVisibleStoryById,
}));

vi.mock("../../projects/lib/story-pre-investigation", () => ({
	startStoryPreInvestigation: mocks.startStoryPreInvestigation,
	getStoryPreInvestigation: mocks.getStoryPreInvestigation,
}));

vi.mock("../../projects/lib/proposal-investigation", () => ({
	startProposalInvestigation: mocks.startProposalInvestigation,
	getProposalInvestigation: mocks.getProposalInvestigation,
}));

// Records which scope each route asks for and refuses when the key lacks it.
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
	notFound: (resource: string) => ({
		error: { message: `${resource} not found` },
	}),
	forbidden: (message: string) => ({ error: { message } }),
	ok: (data: unknown) => ({ data }),
}));

const { registerProposalRoutes } = await import("../proposals");

function buildApp() {
	const app = new Hono();
	registerProposalRoutes(
		app as unknown as Parameters<typeof registerProposalRoutes>[0],
	);
	return app;
}

const PATH = "/projects/p1/proposals/pbp-1/investigation";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.scopes = ["features:read", "features:write"];
	mocks.resolveV1Context.mockResolvedValue({
		userId: "user-1",
		organizationId: "org-1",
	});
	mocks.getProjectAccessById.mockResolvedValue({ id: "p1" });
	mocks.canUpdateProjectStory.mockResolvedValue(true);
	mocks.startProposalInvestigation.mockResolvedValue({
		workflowId: "proposal-investigation-pbp-1",
		investigation: { status: "running" },
	});
	mocks.getProposalInvestigation.mockResolvedValue({ investigation: null });
	mocks.getVisibleStoryById.mockResolvedValue({ id: "s1" });
	mocks.startStoryPreInvestigation.mockResolvedValue({
		workflowId: "w",
		investigation: { status: "running" },
	});
	mocks.getStoryPreInvestigation.mockResolvedValue({ investigation: null });
});

describe("POST investigation", () => {
	it("starts it for the caller's project and organization", async () => {
		const res = await buildApp().request(PATH, { method: "POST" });

		expect(res.status).toBe(202);
		expect(mocks.startProposalInvestigation).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "org-1",
			userId: "user-1",
			proposalId: "pbp-1",
		});
	});

	it("needs the features:write scope", async () => {
		mocks.scopes = ["features:read"];

		const res = await buildApp().request(PATH, { method: "POST" });

		expect(res.status).toBe(403);
		expect(mocks.startProposalInvestigation).not.toHaveBeenCalled();
	});

	it("checks the creator's live edit permission, apart from the scope", async () => {
		mocks.canUpdateProjectStory.mockResolvedValue(false);

		const res = await buildApp().request(PATH, { method: "POST" });

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: {
				message: "No permission to update features in this project",
			},
		});
		expect(mocks.startProposalInvestigation).not.toHaveBeenCalled();
	});

	it("answers 404 for a project the caller cannot open", async () => {
		mocks.getProjectAccessById.mockResolvedValue(null);

		const res = await buildApp().request(PATH, { method: "POST" });

		expect(res.status).toBe(404);
	});

	it("maps the shared errors to 404, 409 and 412", async () => {
		for (const [code, status] of [
			["NOT_FOUND", 404],
			["CONFLICT", 409],
			["PRECONDITION_FAILED", 412],
		] as const) {
			mocks.startProposalInvestigation.mockRejectedValueOnce(
				new ORPCError(code, { message: code }),
			);
			const res = await buildApp().request(PATH, { method: "POST" });
			expect(res.status).toBe(status);
		}
	});
});

describe("GET investigation", () => {
	it("returns the stored investigation with read scope", async () => {
		mocks.scopes = ["features:read"];

		const res = await buildApp().request(PATH);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { investigation: null } });
		expect(mocks.getProposalInvestigation).toHaveBeenCalledWith({
			projectId: "p1",
			organizationId: "org-1",
			proposalId: "pbp-1",
		});
	});

	it("needs the features:read scope", async () => {
		mocks.scopes = [];

		const res = await buildApp().request(PATH);

		expect(res.status).toBe(403);
	});
});

describe("feature pre-investigation", () => {
	const FEATURE = "/projects/p1/features/s1/pre-investigation";

	it("starts it as a person's request, or by the threshold with force false", async () => {
		expect(
			(await buildApp().request(FEATURE, { method: "POST" })).status,
		).toBe(202);
		expect(mocks.startStoryPreInvestigation).toHaveBeenLastCalledWith({
			projectId: "p1",
			organizationId: "org-1",
			userId: "user-1",
			storyId: "s1",
			force: true,
		});

		await buildApp().request(FEATURE, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ force: false }),
		});
		expect(
			mocks.startStoryPreInvestigation.mock.calls.at(-1)?.[0].force,
		).toBe(false);
	});

	it("checks the scope, the live edit permission and that the feature is visible", async () => {
		mocks.scopes = ["features:read"];
		expect(
			(await buildApp().request(FEATURE, { method: "POST" })).status,
		).toBe(403);

		mocks.scopes = ["features:read", "features:write"];
		mocks.canUpdateProjectStory.mockResolvedValueOnce(false);
		expect(
			(await buildApp().request(FEATURE, { method: "POST" })).status,
		).toBe(403);

		mocks.getVisibleStoryById.mockResolvedValueOnce(null);
		expect(
			(await buildApp().request(FEATURE, { method: "POST" })).status,
		).toBe(404);
		expect(mocks.startStoryPreInvestigation).not.toHaveBeenCalled();
	});

	it("reads the stored result with read scope", async () => {
		mocks.scopes = ["features:read"];

		const res = await buildApp().request(FEATURE);

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { investigation: null } });
	});
});
