/**
 * The public v1 prompts routes cannot exceed what the caller could do in the
 * app (AGENTS.md, "API keys never grant more than the UI").
 *
 * The in-app create and update procedures require two live checks for an
 * organization prompt: PROMPT_CREATE/PROMPT_UPDATE and an admin-or-owner
 * membership. The v1 routes ask both on every call, including for a wildcard
 * key, so a member-level permission cannot bypass the narrower action rule.
 *
 * Each refusal asserts on the write, not only the status code.
 */
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";

const { mocks } = vi.hoisted(() => ({
	mocks: {
		createPrompt: vi.fn(),
		updatePrompt: vi.fn(),
		findPrompt: vi.fn(),
		verifyOrganizationMembership: vi.fn(),
		clearAllPromptOverrides: vi.fn(),
		recordAuditFromRequest: vi.fn(),
		resolveV1Context: vi.fn(),
		scopes: ["prompts:write"] as string[],
		role: "member" as string | null,
	},
}));

vi.mock("@repo/database", () => ({
	createPrompt: mocks.createPrompt,
	updatePrompt: mocks.updatePrompt,
	listPrompts: vi.fn(),
	clearAllPromptOverrides: mocks.clearAllPromptOverrides,
	db: { prompt: { findFirst: mocks.findPrompt } },
}));

vi.mock("../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: mocks.verifyOrganizationMembership,
}));

vi.mock("../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.recordAuditFromRequest,
}));

// A faithful stand-in for the real middleware: the scope refusal is the other
// half of the contract, and its flat body is what the role refusal must differ from.
vi.mock("../../external-api/middleware/api-key-auth", () => ({
	requireScope:
		(scope: string) =>
		async (
			c: { json: (body: unknown, status: number) => unknown },
			next: () => Promise<unknown>,
		) => {
			if (!mocks.scopes.includes(scope) && !mocks.scopes.includes("*")) {
				return c.json(
					{ error: `Missing required scope: ${scope}` },
					403,
				);
			}
			return next();
		},
	requireV1OwnerPermission: async (
		c: { json: (body: unknown, status: number) => unknown },
		_context: unknown,
		action: string,
	) => {
		if (action !== "prompts:create" && action !== "prompts:update") {
			throw new Error(`Unexpected prompt permission action: ${action}`);
		}
		return mocks.role && ["member", "admin", "owner"].includes(mocks.role)
			? null
			: c.json(
					{
						error: "The key's owner no longer holds the access required for prompts:write in this organization",
					},
					403,
				);
	},
}));

vi.mock("../helpers", async (importOriginal) => ({
	...(await importOriginal<typeof import("../helpers")>()),
	resolveV1Context: mocks.resolveV1Context,
}));

const { registerPromptRoutes } = await import("../prompts");

const ROW = {
	id: "p-1",
	key: "meeting-summary",
	name: "Meeting summary",
	description: null,
	scope: "ORG",
	organizationId: "org-1",
	userId: null,
	category: null,
	tags: [],
	format: "PLAIN_TEXT",
	usageCount: 0,
	createdAt: new Date("2026-09-26T00:00:00Z"),
	updatedAt: new Date("2026-09-26T00:00:00Z"),
};

function request(
	method: "POST" | "PATCH",
	path: string,
	body: unknown,
	keyType: ExternalApiContext["keyType"] = "personal",
) {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", {
			keyType,
			keyId: "key-1",
			keyPrefix: "example",
			userId: "user-1",
			organizationId: undefined,
			scopes: mocks.scopes,
		});
		await next();
	});
	registerPromptRoutes(app);
	return app.request(path, {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

const create = () =>
	request("POST", "/prompts", {
		key: "meeting-summary",
		name: "Meeting summary",
		content: "Summarise the notes.",
	});
const rename = () => request("PATCH", "/prompts/p-1", { name: "Renamed" });

const asRole = (role: string | null) => {
	mocks.role = role;
	mocks.verifyOrganizationMembership.mockResolvedValue(
		role ? { organization: { id: "org-1" }, role } : null,
	);
};

beforeEach(() => {
	mocks.clearAllPromptOverrides.mockReset().mockResolvedValue({
		personalCleared: 2,
		organizationCleared: 0,
	});
	mocks.recordAuditFromRequest.mockReset();
	mocks.resolveV1Context
		.mockReset()
		.mockImplementation(async (actor: ExternalApiContext) => ({
			userId: actor.userId,
			organizationId: "org-1",
		}));
	mocks.createPrompt.mockReset().mockResolvedValue(ROW);
	mocks.updatePrompt
		.mockReset()
		.mockResolvedValue({ ...ROW, name: "Renamed" });
	mocks.findPrompt.mockReset().mockResolvedValue(ROW);
	mocks.verifyOrganizationMembership.mockReset();
	mocks.scopes = ["prompts:write"];
	mocks.role = "member";
});

describe("v1 POST /prompts/bind/clear-all", () => {
	const path = "/prompts/bind/clear-all?org=example-org";

	it.each(["organization", "oauth"] as const)(
		"refuses a %s credential before using its owner as a personal actor",
		async (keyType) => {
			mocks.scopes = ["*"];
			const response = await request(
				"POST",
				path,
				{ confirmOrganization: true },
				keyType,
			);
			expect(response.status).toBe(403);
			expect(mocks.resolveV1Context).not.toHaveBeenCalled();
			expect(mocks.clearAllPromptOverrides).not.toHaveBeenCalled();
		},
	);

	it("requires both credential write scope and the owner's current membership", async () => {
		asRole("admin");
		mocks.scopes = ["prompts:read"];
		expect(
			(await request("POST", path, { confirmOrganization: true })).status,
		).toBe(403);
		mocks.scopes = ["*"];
		asRole(null);
		expect(
			(await request("POST", path, { confirmOrganization: false }))
				.status,
		).toBe(403);
		expect(mocks.clearAllPromptOverrides).not.toHaveBeenCalled();
		expect(mocks.recordAuditFromRequest).not.toHaveBeenCalled();
	});

	it("requires an explicit workspace before resolving the actor", async () => {
		asRole("owner");
		const response = await request("POST", "/prompts/bind/clear-all", {
			confirmOrganization: true,
		});
		expect(response.status).toBe(400);
		expect(mocks.resolveV1Context).not.toHaveBeenCalled();
		expect(mocks.clearAllPromptOverrides).not.toHaveBeenCalled();
	});

	it("refuses a workspace outside the resolved actor context", async () => {
		mocks.resolveV1Context.mockResolvedValue({
			error: "You are not a member of this organization",
			status: 403,
		});
		expect(
			(await request("POST", path, { confirmOrganization: true })).status,
		).toBe(403);
		expect(mocks.clearAllPromptOverrides).not.toHaveBeenCalled();
	});

	it("checks the confirmation against the current role before clearing", async () => {
		asRole("member");
		const response = await request("POST", path, {
			confirmOrganization: true,
		});
		expect(response.status).toBe(409);
		expect(mocks.clearAllPromptOverrides).not.toHaveBeenCalled();
		expect(mocks.recordAuditFromRequest).not.toHaveBeenCalled();
	});

	it.each([null, {}, { confirmOrganization: false, userId: "other-user" }])(
		"rejects malformed or actor-bearing confirmation %j",
		async (body) => {
			asRole("member");
			expect((await request("POST", path, body)).status).toBe(400);
			expect(mocks.clearAllPromptOverrides).not.toHaveBeenCalled();
		},
	);

	it("allows a viewer to clear their own defaults and audits the selected organization", async () => {
		asRole("viewer");
		const response = await request("POST", path, {
			confirmOrganization: false,
		});
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			data: { personalCleared: 2, organizationCleared: 0 },
		});
		expect(mocks.resolveV1Context).toHaveBeenCalledWith(
			expect.objectContaining({ userId: "user-1" }),
			"example-org",
		);
		expect(mocks.clearAllPromptOverrides).toHaveBeenCalledWith({
			userId: "user-1",
			organizationId: undefined,
		});
		expect(mocks.recordAuditFromRequest).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ headers: expect.any(Headers) }),
			expect.objectContaining({
				action: "activity.prompts.bindings.clearAll",
				actor: { type: "api_key", userId: "user-1" },
				organizationId: "org-1",
				metadata: {
					procedure: "prompts.bindings.clearAll",
					confirmOrganization: false,
					organizationCleared: 0,
				},
			}),
		);
	});
});

describe("v1 POST /prompts — the key owner's live role", () => {
	it("refuses a plain member and creates nothing", async () => {
		asRole("member");
		const res = await create();

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: {
				message:
					"Only organization admins can create organization prompts",
			},
		});
		expect(mocks.createPrompt).not.toHaveBeenCalled();
		expect(mocks.verifyOrganizationMembership).toHaveBeenCalledWith(
			"org-1",
			"user-1",
		);
	});

	it("refuses a plain member even with a wildcard key", async () => {
		mocks.scopes = ["*"];
		asRole("member");

		expect((await create()).status).toBe(403);
		expect(mocks.createPrompt).not.toHaveBeenCalled();
	});

	it("refuses a viewer at the prompt permission gate", async () => {
		asRole("viewer");

		const res = await create();

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "The key's owner no longer holds the access required for prompts:write in this organization",
		});
		expect(mocks.verifyOrganizationMembership).not.toHaveBeenCalled();
		expect(mocks.createPrompt).not.toHaveBeenCalled();
	});

	it("refuses someone who is no longer a member", async () => {
		asRole(null);

		expect((await create()).status).toBe(403);
		expect(mocks.createPrompt).not.toHaveBeenCalled();
	});

	it.each(["admin", "owner"])(
		"lets an organization %s create",
		async (role) => {
			asRole(role);

			expect((await create()).status).toBe(201);
			expect(mocks.createPrompt).toHaveBeenCalledWith(
				expect.objectContaining({
					scope: "ORG",
					organizationId: "org-1",
				}),
			);
		},
	);

	it("keeps a scope refusal distinct from a role refusal", async () => {
		mocks.scopes = ["prompts:read"];
		asRole("admin");
		const res = await create();

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "Missing required scope: prompts:write",
		});
		expect(mocks.createPrompt).not.toHaveBeenCalled();
	});
});

describe("v1 PATCH /prompts/:id — the key owner's live role", () => {
	it("refuses a plain member on an organization prompt and writes nothing", async () => {
		asRole("member");
		const res = await rename();

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: {
				message:
					"Only organization admins can update organization prompts",
			},
		});
		expect(mocks.updatePrompt).not.toHaveBeenCalled();
	});

	it("refuses a plain member even with a wildcard key", async () => {
		mocks.scopes = ["*"];
		asRole("member");

		expect((await rename()).status).toBe(403);
		expect(mocks.updatePrompt).not.toHaveBeenCalled();
	});

	it("refuses a viewer at the prompt permission gate", async () => {
		asRole("viewer");

		const res = await rename();

		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({
			error: "The key's owner no longer holds the access required for prompts:write in this organization",
		});
		expect(mocks.verifyOrganizationMembership).not.toHaveBeenCalled();
		expect(mocks.updatePrompt).not.toHaveBeenCalled();
	});

	it.each(["admin", "owner"])(
		"lets an organization %s update",
		async (role) => {
			asRole(role);

			expect((await rename()).status).toBe(200);
			expect(mocks.updatePrompt).toHaveBeenCalledWith(
				expect.objectContaining({ id: "p-1", name: "Renamed" }),
			);
		},
	);

	it("still 404s a prompt outside the caller's organization before any role check", async () => {
		mocks.findPrompt.mockResolvedValue(null);
		asRole("admin");

		expect((await rename()).status).toBe(404);
		expect(mocks.verifyOrganizationMembership).not.toHaveBeenCalled();
		expect(mocks.updatePrompt).not.toHaveBeenCalled();
	});
});
