import { ORPCError } from "@orpc/client";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";

const mocks = vi.hoisted(() => ({
	permissions: vi.fn(),
	access: vi.fn(),
	organization: vi.fn(),
	search: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	db: { organization: { findFirst: mocks.organization } },
	hasProjectAccess: mocks.access,
	resolveUserOrganization: vi.fn(),
	canCreateOrganizationPrompts: vi.fn(),
	canCreateProjectInOrganization: vi.fn(),
	canExecuteOrganizationAgents: vi.fn(),
	canRunOrganizationWorkflows: vi.fn(),
	canUpdateOrganizationPrompts: vi.fn(),
	canUseOrganizationAiChat: vi.fn(),
	canUseOrganizationIntegrations: vi.fn(),
}));
vi.mock("../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: mocks.permissions,
}));
vi.mock("../../projects/procedures/search-settings", () => ({
	searchProjectSettings: mocks.search,
}));

import { registerProjectSettingsRoutes } from "../project-settings";

const PROJECT = "project_example";
const ORG = "org_example";
let credential: ExternalApiContext | undefined;

function app() {
	const routes = new Hono<{ Variables: ExternalApiVariables }>();
	routes.use("*", async (c, next) => {
		if (credential) {
			c.set("externalApiContext", credential);
		}
		await next();
	});
	registerProjectSettingsRoutes(routes);
	return routes;
}

function request(
	body: unknown = { query: "give a teammate access" },
	query = "",
	projectId = PROJECT,
) {
	return app().request(`/projects/${projectId}/settings/search${query}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	credential = {
		keyType: "organization",
		keyId: "key_example",
		keyPrefix: "org_example",
		userId: "user_example",
		organizationId: ORG,
		scopes: ["projects:read"],
	};
	mocks.permissions.mockResolvedValue({
		organizationId: ORG,
		source: "project-member",
		permissions: ["project:settings:read"],
	});
	mocks.access.mockResolvedValue(true);
	mocks.organization.mockResolvedValue({ id: ORG });
	mocks.search.mockResolvedValue({
		results: [{ id: "members", label: "Members" }],
	});
});

describe("v1 settings search scope and project binding", () => {
	it("uses the key's current actor and authorized host for the shared query", async () => {
		const response = await request();
		expect(response.status).toBe(200);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(await response.json()).toEqual({
			data: { results: [{ id: "members", label: "Members" }] },
		});
		expect(mocks.search).toHaveBeenCalledWith(
			{
				projectId: PROJECT,
				organizationId: ORG,
				query: "give a teammate access",
			},
			"user_example",
		);
	});

	it("refuses a missing scope before project or model work", async () => {
		if (credential) {
			credential.scopes = [];
		}
		expect((await request()).status).toBe(403);
		expect(mocks.permissions).not.toHaveBeenCalled();
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it("rechecks the wildcard key creator's current permission", async () => {
		if (credential) {
			credential.scopes = ["*"];
		}
		mocks.permissions.mockResolvedValue({
			organizationId: ORG,
			source: "project-member",
			permissions: [],
		});
		expect((await request()).status).toBe(403);
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it.each(["?personal=1", "?org=other-org"])(
		"refuses a different requested tenant %s",
		async (query) => {
			mocks.organization.mockResolvedValue({ id: "org_other" });
			expect((await request(undefined, query)).status).toBe(
				query.includes("personal") ? 403 : 404,
			);
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);

	it("hides an organization key's cross-tenant project", async () => {
		mocks.permissions.mockResolvedValue({
			organizationId: "org_other",
			source: "project-member",
			permissions: ["project:settings:read"],
		});
		expect((await request()).status).toBe(404);
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it("allows an invited guest's project-bound credential only for its project", async () => {
		if (credential) {
			credential.keyType = "oauth";
			credential.boundProjectId = PROJECT;
		}
		expect((await request()).status).toBe(200);
		mocks.search.mockClear();
		expect((await request(undefined, "", "project_other")).status).toBe(
			404,
		);
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it("hides a project whose membership was revoked", async () => {
		mocks.access.mockResolvedValue(false);
		expect((await request()).status).toBe(404);
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it("answers an inaccessible legacy personal project as a missing project", async () => {
		mocks.permissions.mockResolvedValue({
			organizationId: null,
			source: "none",
			isVisible: false,
			permissions: [],
		});
		expect((await request()).status).toBe(404);
		expect(mocks.search).not.toHaveBeenCalled();
	});

	it.each([
		{ query: "" },
		{ query: "   " },
		{ query: "x".repeat(501) },
		{ query: "settings", organizationId: "org_other" },
	])(
		"rejects invalid or scope-spoofing input before the shared call",
		async (body) => {
			expect((await request(body)).status).toBe(400);
			expect(mocks.search).not.toHaveBeenCalled();
		},
	);

	it("distinguishes an empty successful response from provider unavailability", async () => {
		mocks.search.mockResolvedValueOnce({ results: [] });
		expect(await (await request()).json()).toEqual({
			data: { results: [] },
		});
		mocks.search.mockRejectedValueOnce(
			new ORPCError("SERVICE_UNAVAILABLE"),
		);
		const response = await request();
		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({
			error: { message: "Settings search is unavailable." },
		});
	});

	it("refuses an oversized request body before the shared call", async () => {
		expect((await request({ query: "x".repeat(5000) })).status).toBe(413);
		expect(mocks.search).not.toHaveBeenCalled();
	});
});
