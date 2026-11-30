import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findConnection: vi.fn(),
	findByProvider: vi.fn(),
	findSignIn: vi.fn(),
	findOwnSignIn: vi.fn(),
	findMember: vi.fn(),
	update: vi.fn(),
	delete: vi.fn(),
	schedule: vi.fn(),
	upsertResource: vi.fn(),
	clear: vi.fn(),
	job: vi.fn(),
	start: vi.fn(),
	audit: vi.fn(),
	routes: new Map<string, (request: unknown) => Promise<unknown>>(),
}));

vi.mock("../../../../orpc/procedures", () => {
	const procedure = {
		use: () => procedure,
		route: ({ method, path }: { method: string; path: string }) => ({
			input: () => ({
				handler: (fn: (request: unknown) => Promise<unknown>) => {
					mocks.routes.set(`${method} ${path}`, fn);
					return fn;
				},
			}),
		}),
	};
	return {
		tenantProtectedProcedure: procedure,
		Permissions: new Proxy({}, { get: (_target, key) => key }),
		requireInputOrgPermission: vi.fn(),
		resolveOrganizationId: (id: string) => id,
	};
});

vi.mock("@repo/database", async () => {
	const { z } = await import("zod");
	return {
		db: {
			member: { findUnique: mocks.findMember },
			workflowIntegration: {
				findUnique: mocks.findSignIn,
				findFirst: mocks.findOwnSignIn,
			},
			syncedResource: {
				findMany: vi.fn(async () => []),
				deleteMany: mocks.clear,
			},
			workspaceDocument: { findMany: vi.fn(async () => []) },
		},
		createDataConnection: vi.fn(),
		getDataConnectionById: mocks.findConnection,
		getDataConnectionByProvider: mocks.findByProvider,
		updateDataConnection: mocks.update,
		deleteDataConnection: mocks.delete,
		createSyncJob: mocks.job,
		getSyncJobs: vi.fn(async () => []),
		getSyncJobById: vi.fn(),
		updateSyncJob: vi.fn(),
		getSyncedResources: vi.fn(),
		upsertSyncedResource: mocks.upsertResource,
		upsertSyncSchedule: mocks.schedule,
		DataConnectionStatusSchema: z.string(),
		SyncFrequencySchema: z.string(),
		SyncJobTypeSchema: z.string(),
		ResourceSyncStatusSchema: z.string(),
	};
});

vi.mock("@repo/temporal", () => ({
	getTemporalClient: vi.fn(async () => ({
		workflow: { start: mocks.start },
	})),
	isTemporalAvailable: vi.fn(async () => true),
}));
vi.mock("@repo/integrations/gitlab", () => ({
	findUsableGitLabConnection: vi.fn(),
}));
vi.mock("../../../integrations/lib/gitlab-request-tenant", () => ({
	authorizeGitLabTenant: vi.fn(),
}));
vi.mock("../../../organizations/lib/membership", () => ({
	verifyOrganizationMembership: vi.fn(async () => true),
}));
vi.mock("../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.audit,
}));

vi.mock("@repo/utils", async (original) => ({
	...(await original<typeof import("@repo/utils")>()),
	decryptApiKey: (value: string) => value,
}));

import "../delete";
import "../link-workflow-integration";
import "../resources";
import "../schedule";
import "../sync";
import "../update";

const org = "example-org";
const owner = "example-owner";
const manager = "example-manager";
const connectionId = "example-connection";
const base = "/data-connections/:id";
const personalProviders = [
	"GITHUB",
	"GMAIL",
	"GOOGLE_DRIVE",
	"MICROSOFT_365",
	"TEAMS",
];

function seed(
	provider: string,
	bound = true,
	config?: Record<string, unknown>,
) {
	const connection = {
		id: connectionId,
		provider,
		organizationId: org,
		status: "CONNECTED",
		config,
		createdBy: manager,
		boundWorkflowIntegrationId: bound ? "example-sign-in" : null,
		boundProviderAccountId: bound ? "123" : null,
		schedules: [{ frequency: "HOURLY" }],
	};
	const signIn = {
		id: "example-sign-in",
		provider:
			provider === "TEAMS" || provider === "MICROSOFT_365"
				? "MICROSOFT_GRAPH"
				: provider,
		organizationId: org,
		userId: owner,
		workflowId: null,
		isActive: true,
		name: "Example sign-in",
		settings: { oderId: "123", login: "example" },
		credentials: JSON.stringify({ access_token: "example-oauth-token" }),
	};
	mocks.findConnection.mockResolvedValue(connection);
	mocks.findByProvider.mockResolvedValue(connection);
	mocks.findSignIn.mockResolvedValue(signIn);
	mocks.findOwnSignIn.mockResolvedValue(signIn);
	return signIn;
}

function call(
	route: string,
	userId: string,
	input: Record<string, unknown> = {},
) {
	const handler = mocks.routes.get(route);
	if (!handler) {
		throw new Error(`Missing route ${route}`);
	}
	return handler({
		context: {
			user: { id: userId },
			session: { activeOrganizationId: org },
		},
		input: { id: connectionId, organizationId: org, ...input },
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.findMember.mockResolvedValue({ organization: { deletedAt: null } });
	mocks.update.mockResolvedValue({ count: 1 });
	mocks.delete.mockResolvedValue({ count: 1 });
	mocks.job.mockResolvedValue({ id: "example-job" });
});

describe.each(personalProviders)("%s data connection", (provider) => {
	beforeEach(() => seed(provider));

	const operations = [
		["sync", `POST ${base}/sync`, { type: "FULL" }, mocks.start],
		["change config", `PATCH ${base}`, { config: {} }, mocks.update],
		[
			"include resource",
			`POST ${base}/resources/:externalId/include`,
			{ externalId: "example-resource" },
			mocks.upsertResource,
		],
		[
			"exclude resource",
			`POST ${base}/resources/:externalId/exclude`,
			{ externalId: "example-resource" },
			mocks.upsertResource,
		],
		[
			"relink",
			"POST /data-connections/link-workflow",
			{ provider, name: "Example connection" },
			mocks.update,
		],
	] as const;

	it.each(operations)(
		"only the sign-in owner may %s",
		async (_name, route, input, effect) => {
			await expect(call(route, manager, input)).rejects.toMatchObject({
				code: "FORBIDDEN",
				data: { reason: "OWNER_REQUIRED" },
			});
			expect(effect).not.toHaveBeenCalled();
			await expect(call(route, owner, input)).resolves.toBeDefined();
			expect(effect).toHaveBeenCalledOnce();
		},
	);

	it("does not infer the legacy owner from the creator", async () => {
		seed(provider, false);
		await expect(
			call(`POST ${base}/sync`, manager, { type: "FULL" }),
		).rejects.toMatchObject({
			data: { reason: "NEEDS_RECONNECT" },
		});
		expect(mocks.job).not.toHaveBeenCalled();
	});

	it.each([
		["create or update", `PUT ${base}/schedule`],
		["enable", `POST ${base}/schedule/resume`],
	])(
		"refuses to %s a schedule, including for the owner",
		async (_name, route) => {
			await expect(
				call(route, owner, { isActive: true, frequency: "HOURLY" }),
			).rejects.toMatchObject({
				data: { reason: "SCHEDULE_NOT_SUPPORTED" },
			});
			expect(mocks.schedule).not.toHaveBeenCalled();
		},
	);

	it("allows a manager to pause, delete, and clear the index", async () => {
		await call(`PATCH ${base}`, manager, { status: "PAUSED" });
		await call(`POST ${base}/schedule/pause`, manager);
		await call(`POST ${base}/sync/clear`, manager);
		await call(`DELETE ${base}`, manager);
		expect(mocks.update).toHaveBeenCalledWith(
			expect.objectContaining({ data: { status: "PAUSED" } }),
		);
		expect(mocks.schedule).toHaveBeenCalledWith(
			expect.objectContaining({ isActive: false }),
		);
		expect(mocks.clear).toHaveBeenCalledOnce();
		expect(mocks.delete).toHaveBeenCalledOnce();
	});
});

it.each(["SLACK", "NOTION"])(
	"lets a manager sync and relink a %s connection",
	async (provider) => {
		seed(provider);
		await call(`POST ${base}/sync`, manager, { type: "FULL" });
		const result = await call(
			"POST /data-connections/link-workflow",
			manager,
			{
				provider,
				name: "Example connection",
			},
		);
		expect(result).toMatchObject({ connection: { id: connectionId } });
		expect(result).not.toHaveProperty(
			"connection.boundWorkflowIntegrationId",
		);
		expect(result).not.toHaveProperty("connection.boundProviderAccountId");
		expect(mocks.start).toHaveBeenCalledOnce();
		expect(mocks.update).toHaveBeenCalledWith(
			expect.objectContaining({
				signIn: {
					boundWorkflowIntegrationId: "example-sign-in",
					boundProviderAccountId: "123",
				},
			}),
		);
		expect(mocks.audit).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				action: "org.integration.connected",
				resource: { type: "data_connection", id: connectionId },
			}),
		);
	},
);

it.each([
	{ credentials: { access_token: "example-copy" } },
	{ credentialId: "example-legacy-credential" },
])(
	"refuses a legacy credential in PATCH for a bound connection",
	async (input) => {
		seed("NOTION");
		await expect(
			call(`PATCH ${base}`, manager, input),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.update).not.toHaveBeenCalled();
	},
);

it("refuses a relink that lost the binding comparison and emits no audit event", async () => {
	seed("GITHUB", false);
	mocks.update.mockResolvedValueOnce({ count: 0 });
	await expect(
		call("POST /data-connections/link-workflow", manager, {
			provider: "GITHUB",
			name: "Example connection",
		}),
	).rejects.toMatchObject({ code: "CONFLICT" });
	expect(mocks.audit).not.toHaveBeenCalled();
});

describe("relink after deletion of the recorded sign-in", () => {
	const input = { provider: "GITHUB", name: "Example connection" };

	it("binds a replacement for the same provider account and keeps config", async () => {
		const signIn = seed("GITHUB", true, { owner: "example" });
		mocks.findSignIn.mockResolvedValue(null);
		mocks.findOwnSignIn.mockResolvedValue({
			...signIn,
			id: "replacement-sign-in",
		});

		await expect(
			call("POST /data-connections/link-workflow", owner, input),
		).resolves.toMatchObject({
			connection: { config: { owner: "example" } },
		});
		expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				expectedSignInId: "example-sign-in",
				signIn: {
					boundWorkflowIntegrationId: "replacement-sign-in",
					boundProviderAccountId: "123",
				},
				data: {
					name: input.name,
					status: "CONNECTED",
					lastSyncError: null,
				},
			}),
		);
	});

	it("refuses a replacement for a different provider account with repair instructions", async () => {
		const signIn = seed("GITHUB");
		mocks.findSignIn.mockResolvedValue(null);
		mocks.findOwnSignIn.mockResolvedValue({
			...signIn,
			id: "replacement-sign-in",
			settings: { oderId: "456" },
		});
		await expect(
			call("POST /data-connections/link-workflow", owner, input),
		).rejects.toMatchObject({
			code: "PRECONDITION_FAILED",
			data: { reason: "REMOVED_SIGN_IN_ACCOUNT_REQUIRED" },
			message:
				"The sign-in this connection used was removed. Reconnect with the same provider account, or delete the connection and set it up again.",
		});
		expect(mocks.update).not.toHaveBeenCalled();
		expect(mocks.audit).not.toHaveBeenCalled();
	});

	it("refuses an existing recorded row outside the organization even when the account matches", async () => {
		const signIn = seed("GITHUB");
		mocks.findSignIn.mockResolvedValue({
			...signIn,
			organizationId: "other-org",
		});
		mocks.findOwnSignIn.mockResolvedValue({
			...signIn,
			id: "replacement-sign-in",
		});
		await expect(
			call("POST /data-connections/link-workflow", owner, input),
		).rejects.toMatchObject({ data: { reason: "MISSING_SIGN_IN" } });
		expect(mocks.update).not.toHaveBeenCalled();
	});
});

it("refuses a PAT-only GitHub sign-in before binding", async () => {
	const signIn = seed("GITHUB", false);
	mocks.findOwnSignIn.mockResolvedValue({
		...signIn,
		credentials: JSON.stringify({ GITHUB_TOKEN: "example-pat" }),
	});
	await expect(
		call("POST /data-connections/link-workflow", owner, {
			provider: "GITHUB",
			name: "Example connection",
		}),
	).rejects.toMatchObject({
		code: "PRECONDITION_FAILED",
		data: { reason: "OAUTH_SIGN_IN_REQUIRED" },
		message:
			"This sign-in cannot be used for search and sync. Reconnect through OAuth.",
	});
	expect(mocks.update).not.toHaveBeenCalled();
	expect(mocks.audit).not.toHaveBeenCalled();
});
