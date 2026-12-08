import { ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalApiVariables } from "../../external-api/types";

const m = vi.hoisted(() => ({
	resolve: vi.fn(),
	request: vi.fn(),
	read: vi.fn(),
	rateLimit: vi.fn(),
	findUser: vi.fn(),
}));
vi.mock("../contexts", () => ({ resolveContextProject: m.resolve }));
vi.mock("../../prototypes/lib/prototype-runs", () => ({
	requestPrototype: m.request,
	readPrototypeRun: m.read,
}));
vi.mock("../../../orpc/procedures", () => ({
	enforceAiRateLimit: m.rateLimit,
}));
vi.mock("@repo/database", () => ({
	db: { user: { findUnique: m.findUser } },
}));
vi.mock("../helpers", () => ({ ok: (data: unknown) => ({ data }) }));
vi.mock("../../external-api/middleware/api-key-auth", () => ({
	requireScope:
		(scope: string) =>
		async (
			c: {
				get: (key: string) => { scopes: string[] };
				json: (value: unknown, status: number) => Response;
			},
			next: () => Promise<void>,
		) => {
			const scopes = c.get("externalApiContext").scopes;
			if (!scopes.includes(scope) && !scopes.includes("*")) {
				return c.json({ error: `Missing ${scope}` }, 403);
			}
			await next();
		},
}));

import { registerPrototypeRoutes } from "../prototypes";

let scopes: string[];
const app = new Hono<{ Variables: ExternalApiVariables }>();
app.use("*", async (c, next) => {
	c.set("externalApiContext", {
		keyType: "organization",
		keyId: "example-key",
		keyPrefix: "org_example",
		userId: "example-user",
		organizationId: "example-org",
		scopes,
	});
	await next();
});
registerPrototypeRoutes(app);

const post = (body: unknown) =>
	app.request("http://example.com/projects/project-1/prototypes", {
		method: "POST",
		body: JSON.stringify(body),
		headers: { "Content-Type": "application/json" },
	});

beforeEach(() => {
	vi.clearAllMocks();
	scopes = ["frames:read", "frames:write"];
	m.resolve.mockResolvedValue({
		userId: "example-user",
		organizationId: "example-org",
	});
	m.findUser.mockResolvedValue({ email: "dev@example.com" });
	m.request.mockResolvedValue({ runId: "run-1", status: "PENDING" });
});

describe("v1 prototype routes (Fizzy #2611)", () => {
	it("starts a run under STORY_UPDATE in the project's host organization", async () => {
		const response = await post({
			storyId: "story-1",
			acknowledgeStyleDisclosure: true,
		});

		expect(response.status).toBe(202);
		expect(await response.json()).toEqual({
			data: { runId: "run-1", status: "PENDING" },
		});
		expect(m.resolve.mock.calls[0][0]).toBe("project-1");
		expect(m.resolve.mock.calls[0][3].permission).toBe("story:update");
		expect(m.rateLimit).toHaveBeenCalledWith("example-user", [
			"prototypes",
			"generate",
		]);
		expect(m.request).toHaveBeenCalledWith(
			{
				organizationId: "example-org",
				userId: "example-user",
				userEmail: "dev@example.com",
			},
			{
				projectId: "project-1",
				storyId: "story-1",
				acknowledgeStyleDisclosure: true,
			},
		);
	});

	it("requires the disclosure answer as an explicit boolean", async () => {
		const response = await post({ storyId: "story-1" });
		expect(response.status).toBe(400);
		expect(m.request).not.toHaveBeenCalled();
	});

	it("needs frames:write to start a run", async () => {
		scopes = ["frames:read"];
		const response = await post({
			storyId: "story-1",
			acknowledgeStyleDisclosure: true,
		});
		expect(response.status).toBe(403);
		expect(m.resolve).not.toHaveBeenCalled();
	});

	it("passes the project gate's refusal through without starting anything", async () => {
		m.resolve.mockResolvedValue({
			error: { message: "Project not found" },
			status: 404,
		});
		const response = await post({
			storyId: "story-1",
			acknowledgeStyleDisclosure: true,
		});
		expect(response.status).toBe(404);
		expect(m.request).not.toHaveBeenCalled();
	});

	it("maps the shared rules' refusals to HTTP statuses", async () => {
		m.request.mockRejectedValue(
			new ORPCError("FORBIDDEN", {
				message: "Prototypes are not enabled for this organization.",
			}),
		);
		const response = await post({
			storyId: "story-1",
			acknowledgeStyleDisclosure: false,
		});
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: {
				code: "FORBIDDEN",
				message: "Prototypes are not enabled for this organization.",
			},
		});
	});

	it("reads a run under STORY_READ", async () => {
		m.read.mockResolvedValue({ id: "run-1", status: "RUNNING" });
		const response = await app.request(
			"http://example.com/projects/project-1/prototypes/runs/run-1",
		);
		expect(response.status).toBe(200);
		expect(m.resolve.mock.calls[0][3].permission).toBe("story:read");
		expect(m.read).toHaveBeenCalledWith(
			expect.objectContaining({ organizationId: "example-org" }),
			{ projectId: "project-1", runId: "run-1" },
		);
	});
});
