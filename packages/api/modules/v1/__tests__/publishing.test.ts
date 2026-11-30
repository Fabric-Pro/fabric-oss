import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalApiVariables } from "../../external-api/types";

const mocks = vi.hoisted(() => ({
	authorize: vi.fn(),
	read: vi.fn(),
	write: vi.fn(),
}));

vi.mock("../contexts", () => ({ resolveContextProject: mocks.authorize }));
vi.mock("../../projects/lib/publishing-transport", () => ({
	readPublishingAction: mocks.read,
	writePublishingAction: mocks.write,
}));
import { registerPublishingRoutes } from "../publishing";

function routes(scopes: string[]) {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", {
			keyType: "personal",
			keyId: "key",
			keyPrefix: "fab_example",
			userId: "key-owner",
			organizationId: undefined,
			scopes,
		});
		await next();
	});
	registerPublishingRoutes(app);
	return app;
}

const path = "/projects/project/publishing-topics/topic/operations";

beforeEach(() => {
	vi.resetAllMocks();
	mocks.authorize.mockResolvedValue({
		userId: "key-owner",
		organizationId: "host-org",
	});
	mocks.read.mockResolvedValue({ draft: null, working: null });
	mocks.write.mockResolvedValue({ id: "candidate" });
});

describe("Publishing Suite v1 operations", () => {
	it("requires the write credential scope before resolving a project", async () => {
		const response = await routes(["projects:read"]).request(
			`${path}/capture-still`,
			{
				method: "POST",
				body: "{}",
			},
		);
		expect(response.status).toBe(403);
		expect(mocks.authorize).not.toHaveBeenCalled();
		expect(mocks.write).not.toHaveBeenCalled();
	});

	it("requires the authenticated actor's current project permission", async () => {
		mocks.authorize.mockResolvedValue({
			status: 403,
			error: { message: "Access denied" },
		});
		const response = await routes(["projects:write"]).request(
			`${path}/capture-still`,
			{
				method: "POST",
				body: "{}",
			},
		);
		expect(response.status).toBe(403);
		expect(mocks.write).not.toHaveBeenCalled();
	});

	it("passes the resolved organization and authenticated actor to the command", async () => {
		const response = await routes(["projects:write"]).request(
			`${path}/capture-still`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ sourceAssetId: "source" }),
			},
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(mocks.write).toHaveBeenCalledWith(
			"capture-still",
			{
				projectId: "project",
				topicId: "topic",
				organizationId: "host-org",
			},
			{ sourceAssetId: "source" },
			expect.objectContaining({
				userId: "key-owner",
				type: "api_key",
				interactive: false,
				keyPrefix: "fab_example",
			}),
		);
	});

	it("returns walkthrough status through the read scope", async () => {
		const response = await routes(["projects:read"]).request(
			`${path}/status`,
		);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			data: { draft: null, working: null },
		});
		expect(mocks.read).toHaveBeenCalledOnce();
		expect(mocks.write).not.toHaveBeenCalled();
	});

	it("uses the same authorized open command for confirmed image export", async () => {
		const response = await routes(["projects:read"]).request(
			`${path}/open-asset?assetId=asset&purpose=export-image`,
		);
		expect(response.status).toBe(200);
		expect(response.headers.get("Cache-Control")).toBe("private, no-store");
		expect(mocks.read).toHaveBeenCalledWith(
			"open-asset",
			{
				projectId: "project",
				topicId: "topic",
				organizationId: "host-org",
			},
			{ assetId: "asset", purpose: "export-image" },
			expect.objectContaining({ userId: "key-owner", via: "api" }),
		);
	});
});
