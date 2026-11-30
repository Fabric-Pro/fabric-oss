import { Permissions } from "@repo/permissions";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ExternalApiContext,
	ExternalApiVariables,
} from "../../external-api/types";

const mocks = vi.hoisted(() => ({
	access: vi.fn(),
	visible: vi.fn(),
	org: vi.fn(),
	list: vi.fn(),
	dismiss: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	db: { organization: { findFirst: mocks.org } },
	hasProjectAccess: mocks.visible,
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
vi.mock("../../../lib/effective-project-permissions", () => ({
	resolveEffectiveProjectPermissions: mocks.access,
}));
vi.mock("../../projects/lib/implementation-candidates", () => ({
	listImplementationCandidates: mocks.list,
	dismissImplementationCandidate: mocks.dismiss,
}));

import { registerImplementationCandidateRoutes } from "../implementation-candidates";

const context: ExternalApiContext = {
	keyType: "organization",
	keyId: "key",
	keyPrefix: "org_example",
	userId: "user",
	organizationId: "org",
	scopes: ["*"],
};
const path = "/projects/project/implementation-candidates";
const evidence = {
	mergeCommitSha: "a".repeat(40),
	mergedAt: "2026-11-20T12:00:00.123Z",
};

function app(overrides: Partial<ExternalApiContext> = {}) {
	const app = new Hono<{ Variables: ExternalApiVariables }>();
	app.use("*", async (c, next) => {
		c.set("externalApiContext", { ...context, ...overrides });
		await next();
	});
	registerImplementationCandidateRoutes(app);
	return app;
}
const dismiss = (
	overrides: Partial<ExternalApiContext> = {},
	body: object = evidence,
) =>
	app(overrides).request(`${path}/candidate/dismiss`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

beforeEach(() => {
	vi.resetAllMocks();
	mocks.access.mockResolvedValue({
		organizationId: "org",
		permissions: [Permissions.STORY_READ, Permissions.STORY_UPDATE],
	});
	mocks.visible.mockResolvedValue(true);
	mocks.org.mockResolvedValue({ id: "org" });
	mocks.list.mockResolvedValue({ candidates: [] });
	mocks.dismiss.mockResolvedValue({ dismissed: false });
});

describe("implementation candidate HTTP transport", () => {
	it("checks credential scopes before the project and data reads", async () => {
		const response = await app({ scopes: ["projects:read"] }).request(path);
		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			error: "Missing required scope: features:read",
		});
		expect(mocks.access).not.toHaveBeenCalled();
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("keeps wildcard credentials subject to the actor's current write permission", async () => {
		mocks.access.mockResolvedValue({
			organizationId: "org",
			permissions: [Permissions.STORY_READ],
		});
		expect((await dismiss()).status).toBe(403);
		expect(mocks.dismiss).not.toHaveBeenCalled();
	});

	it("admits an invited project reader and passes the hosting organization", async () => {
		expect(
			(
				await app({
					keyType: "personal",
					organizationId: undefined,
				}).request(path)
			).status,
		).toBe(200);
		expect(mocks.list).toHaveBeenCalledWith(
			{ projectId: "project", organizationId: "org" },
			"user",
		);
	});

	it("refuses another project's bound login before loading the project", async () => {
		expect(
			(
				await app({
					keyType: "oauth",
					boundProjectId: "other",
				}).request(path)
			).status,
		).toBe(404);
		expect(mocks.access).not.toHaveBeenCalled();
	});

	it("refuses a foreign key host and a null hosting organization", async () => {
		expect(
			(await app({ organizationId: "other" }).request(path)).status,
		).toBe(404);
		mocks.access.mockResolvedValue({
			organizationId: null,
			permissions: [Permissions.STORY_READ],
		});
		expect((await app().request(path)).status).toBe(403);
		expect(mocks.list).not.toHaveBeenCalled();
	});

	it("preserves timestamp precision, stale no-op and the API-key audit actor", async () => {
		const response = await dismiss();
		expect(await response.json()).toEqual({ data: { dismissed: false } });
		expect(mocks.dismiss).toHaveBeenCalledWith(
			{
				projectId: "project",
				organizationId: "org",
				candidateId: "candidate",
				mergeCommitSha: evidence.mergeCommitSha,
				mergedAt: new Date(evidence.mergedAt),
			},
			"user",
			expect.objectContaining({
				actor: { type: "api_key", userId: "user" },
			}),
		);
	});

	it("rejects an invalid timestamp or an injected tenant before mutation", async () => {
		expect(
			(await dismiss({}, { ...evidence, mergedAt: "yesterday" })).status,
		).toBe(400);
		expect(
			(await dismiss({}, { ...evidence, organizationId: "other" }))
				.status,
		).toBe(400);
		expect(mocks.dismiss).not.toHaveBeenCalled();
	});
});
