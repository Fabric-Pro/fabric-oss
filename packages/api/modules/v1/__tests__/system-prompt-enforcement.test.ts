import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalApiVariables } from "../../external-api/types";

const mocks = vi.hoisted(() => ({
	set: vi.fn(),
	list: vi.fn(),
	scopes: ["prompts:read", "prompts:write"],
	keyType: "personal" as "personal" | "organization" | "oauth",
	PromptEnforcementError: class extends Error {
		constructor(
			public readonly code: "FORBIDDEN" | "CONFLICT",
			message: string,
		) {
			super(message);
		}
	},
}));

vi.mock("@repo/database", () => ({
	PromptEnforcementError: mocks.PromptEnforcementError,
	setSystemPromptEnforcement: mocks.set,
	listSystemPromptEnforcement: mocks.list,
}));
vi.mock("../../external-api/middleware/api-key-auth", () => ({
	requireV1OwnerPermission: vi.fn(),
	requireScope:
		(scope: string) =>
		async (
			c: { json: (body: object, status: 403) => Response },
			next: () => Promise<void>,
		) => {
			if (!mocks.scopes.includes(scope) && !mocks.scopes.includes("*"))
				return c.json({ error: "Missing scope" }, 403);
			await next();
		},
}));

import { registerPromptRoutes } from "../prompts";

function app() {
	const server = new Hono<{ Variables: ExternalApiVariables }>();
	server.use("*", async (c, next) => {
		c.set("externalApiContext", {
			userId: "example-actor",
			keyType: mocks.keyType,
			keyId: "example-key-id",
			keyPrefix: "example",
			scopes: mocks.scopes,
			organizationId: undefined,
		});
		await next();
	});
	registerPromptRoutes(server);
	return server;
}

const input = {
	bindingId: "example-binding",
	expectedPromptVersionId: "example-version",
	expectedUpdatedAt: "2026-11-30T12:00:00.000Z",
	enabled: true,
	confirm: true,
	expectedClearedOrganizationBindings: 1,
};
const route = "/prompts/bind/system-enforcement";
const post = (body: object = input) =>
	app().request(route, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

beforeEach(() => {
	mocks.keyType = "personal";
	mocks.scopes = ["prompts:read", "prompts:write"];
	mocks.set.mockReset().mockResolvedValue({
		enabled: true,
		changed: true,
		clearedOrganizationBindings: 1,
		updatedAt: new Date(input.expectedUpdatedAt),
	});
	mocks.list.mockReset().mockResolvedValue([]);
});

describe("System enforcement transport", () => {
	it.each(["organization", "oauth"] as const)(
		"refuses %s credentials before invoking the shared command",
		async (keyType) => {
			mocks.keyType = keyType;
			expect((await post()).status).toBe(403);
			expect((await app().request(route)).status).toBe(403);
			expect(mocks.set).not.toHaveBeenCalled();
			expect(mocks.list).not.toHaveBeenCalled();
		},
	);
	it("checks write scope and does not let wildcard replace live platform authorization", async () => {
		mocks.scopes = ["prompts:read"];
		expect((await post()).status).toBe(403);
		expect(mocks.set).not.toHaveBeenCalled();
		mocks.scopes = ["*"];
		mocks.set.mockRejectedValue(
			new mocks.PromptEnforcementError(
				"FORBIDDEN",
				"Current platform admin required",
			),
		);
		expect((await post()).status).toBe(403);
		expect(mocks.set).toHaveBeenCalledOnce();
	});
	it.each([
		{ ...input, confirm: false },
		{ ...input, expectedUpdatedAt: "invalid" },
		{ ...input, organizationId: "other-org" },
		{ ...input, expectedClearedOrganizationBindings: -1 },
	])(
		"rejects invalid confirmation/freshness/scope before mutation",
		async (body) => {
			expect((await post(body)).status).toBe(400);
			expect(mocks.set).not.toHaveBeenCalled();
		},
	);
	it("uses the authenticated actor and exactly the confirmed binding fields", async () => {
		expect((await post()).status).toBe(200);
		expect(mocks.set).toHaveBeenCalledWith(
			{ ...input, expectedUpdatedAt: new Date(input.expectedUpdatedAt) },
			{ userId: "example-actor", type: "api_key" },
		);
	});
	it("returns stale/count conflicts as 409 and gates inspection through the same actor", async () => {
		mocks.set.mockRejectedValue(
			new mocks.PromptEnforcementError("CONFLICT", "Changed"),
		);
		expect((await post()).status).toBe(409);
		expect((await app().request(route)).status).toBe(200);
		expect(mocks.list).toHaveBeenCalledWith("example-actor");
	});
});
