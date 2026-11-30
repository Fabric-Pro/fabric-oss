import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";
import { registerCrossProjectDraftRoutes } from "../cross-project-draft";

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	generate: vi.fn(),
	organization: vi.fn(),
	project: vi.fn(),
}));
vi.mock("../../agents/lib/cross-project-draft", () => ({
	listCrossProjectDraftSources: mocks.list,
	generateCrossProjectDraftCommand: mocks.generate,
	crossProjectDraftRefusal: () => ({
		status: 403,
		code: "CONTEXT_ACCESS_CHANGED",
		message: "Current project membership is required.",
	}),
}));
vi.mock("@repo/database", () => ({
	db: {
		organization: { findFirst: mocks.organization },
		project: { findUnique: mocks.project },
	},
	canCreateOrganizationPrompts: vi.fn(),
	canCreateProjectInOrganization: vi.fn(),
	canExecuteOrganizationAgents: vi.fn(),
	canRunOrganizationWorkflows: vi.fn(),
	canUpdateOrganizationPrompts: vi.fn(),
	canUseOrganizationAiChat: vi.fn(),
	canUseOrganizationIntegrations: vi.fn(),
}));
vi.mock("../../users/procedures/api-keys/verify", () => ({
	verifyUserApiKey: vi.fn(),
}));

const credential: ExternalApiContext = {
	keyType: "organization",
	keyId: "example-key",
	keyPrefix: "org_example",
	userId: "example-creator",
	organizationId: "example-org",
	scopes: ["projects:read", "workspaces:read"],
};
const path = "/contexts/cross-project-draft";
const input = {
	projectIds: ["example-a", "example-b"],
	prompt: "Draft an announcement.",
};

function app(context = credential) {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", context);
		await next();
	});
	registerCrossProjectDraftRoutes(app);
	return app;
}

function generate(context = credential, query = "", body: unknown = input) {
	return app(context).request(path + query, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.list.mockResolvedValue({
		projects: [],
		nextOffset: null,
		maxProjects: 6,
	});
	mocks.generate.mockResolvedValue({ text: "Example draft", sources: [] });
	mocks.organization.mockResolvedValue({ id: "example-org" });
	mocks.project.mockResolvedValue({ name: "Example project" });
});

describe("REST cross-project draft adapters", () => {
	it("checks declared project scope before querying sources", async () => {
		const response = await app({ ...credential, scopes: [] }).request(
			`${path}/sources`,
		);
		expect(response.status).toBe(403);
		expect(await response.text()).toContain(
			"Missing required scope: projects:read",
		);
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("requires Workspace scope for implicit linked-document generation", async () => {
		const response = await generate({
			...credential,
			scopes: ["projects:read"],
		});
		expect(response.status).toBe(403);
		expect(await response.text()).toContain(
			"Missing required scope: workspaces:read",
		);
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("invokes the shared live owner and project gate for wildcard keys", async () => {
		mocks.generate.mockRejectedValue(
			new Error("Revoked project membership"),
		);
		const response = await generate({ ...credential, scopes: ["*"] });
		expect(response.status).toBe(403);
		expect(mocks.generate).toHaveBeenCalledWith(
			{ userId: "example-creator", organizationId: "example-org" },
			input,
			{ abortSignal: expect.any(AbortSignal) },
		);
		expect(await response.json()).toMatchObject({
			error: { code: "CONTEXT_ACCESS_CHANGED" },
		});
	});

	it("rejects a project-bound credential through the canonical tenant resolver", async () => {
		const response = await generate({
			...credential,
			keyType: "oauth",
			boundProjectId: "example-a",
		});
		expect(response.status).toBe(403);
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("refuses a fixed credential naming a different organization", async () => {
		mocks.organization.mockResolvedValue(null);
		const response = await generate(credential, "?org=another-org");
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			error: { code: "TENANT_MISMATCH" },
		});
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("rejects personal context on both organization-only routes", async () => {
		expect((await app().request(`${path}/sources?personal=1`)).status).toBe(
			400,
		);
		expect((await generate(credential, "?personal=1")).status).toBe(400);
		expect(mocks.list).not.toHaveBeenCalled();
		expect(mocks.generate).not.toHaveBeenCalled();
	});

	it("returns the v1 envelope and disables caching for source catalogs and drafts", async () => {
		const sources = await app().request(
			`${path}/sources?search=Example&offset=100`,
		);
		expect(sources.status).toBe(200);
		expect(mocks.list).toHaveBeenCalledWith(
			{ userId: "example-creator", organizationId: "example-org" },
			{ search: "Example", offset: "100" },
		);
		expect(sources.headers.get("cache-control")).toBe("private, no-store");
		const draft = await generate();
		expect(draft.headers.get("cache-control")).toBe("private, no-store");
		expect(await draft.json()).toEqual({
			data: { text: "Example draft", sources: [] },
		});
	});

	it("bounds the request body before model work", async () => {
		const response = await generate(credential, "", {
			...input,
			prompt: "x".repeat(41 * 1024),
		});
		expect(response.status).toBe(413);
		expect(mocks.generate).not.toHaveBeenCalled();
	});
});
