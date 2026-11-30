import {
	defaultFailureConverter,
	defaultPayloadConverter,
} from "@temporalio/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	discoverResources,
	fetchResourceDocuments,
	scheduleNextSync,
	testConnection,
} from "../src/activities/connector-sync";
import { resolveConnectorSyncConnection } from "../src/activities/connector-sync/lib/connection-credential";

const mocks = vi.hoisted(() => ({
	connection: vi.fn(),
	metadata: vi.fn(),
	manage: vi.fn(),
	member: vi.fn(),
	signIn: vi.fn(),
	schedule: vi.fn(),
	activityInfo: vi.fn(),
	fetch: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	canManageDataConnections: mocks.manage,
	db: {
		dataConnection: { findFirst: mocks.connection },
		workflowIntegration: { findUnique: mocks.signIn },
		member: { findUnique: mocks.member },
	},
	getDataConnectionSyncMetadata: mocks.metadata,
	upsertSyncSchedule: mocks.schedule,
}));
vi.mock("@repo/ai", () => ({}));
vi.mock("@repo/rag", () => ({}));
vi.mock("@repo/utils", async (actual) => ({
	...(await actual<typeof import("@repo/utils")>()),
	decryptApiKey: (value: string) => value,
}));
vi.mock("@temporalio/activity", async (actual) => ({
	...(await actual<typeof import("@temporalio/activity")>()),
	activityInfo: mocks.activityInfo,
}));

const connectorId = "example-connection";
const organizationId = "example-org";
const owner = "example-owner";
const manager = "example-manager";
const providers = ["GITHUB", "GMAIL", "GOOGLE_DRIVE", "MICROSOFT_365", "TEAMS"];

function seed(provider: string, bound = true) {
	mocks.connection.mockResolvedValue({
		id: connectorId,
		provider,
		config: {},
		boundWorkflowIntegrationId: bound ? "example-sign-in" : null,
		boundProviderAccountId: bound ? "123" : null,
		accessToken: "example-stored-copy",
		refreshToken: null,
		credentials: null,
		credentialId: null,
	});
	mocks.metadata.mockResolvedValue({ id: connectorId, provider });
	mocks.signIn.mockResolvedValue({
		id: "example-sign-in",
		provider:
			provider === "TEAMS" || provider === "MICROSOFT_365"
				? "MICROSOFT_GRAPH"
				: provider,
		organizationId,
		userId: owner,
		name: "Example sign-in",
		workflowId: null,
		isActive: true,
		settings: { oderId: "123" },
		credentials: JSON.stringify({
			access_token: "example-live-token",
			expires_in: 3600,
			token_obtained_at: new Date().toISOString(),
		}),
	});
}

beforeEach(() => {
	vi.resetAllMocks();
	mocks.activityInfo.mockReturnValue({
		workflowType: "connectorSyncWorkflow",
	});
	mocks.manage.mockResolvedValue(true);
	mocks.member.mockResolvedValue({ organization: { deletedAt: null } });
	vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe.each(providers)("%s data connection", (provider) => {
	const input = { connectorId, organizationId, provider, userId: owner };
	beforeEach(() => seed(provider));

	it.each([
		["test", () => testConnection({ ...input, userId: manager })],
		["discover", () => discoverResources({ ...input, userId: manager })],
		[
			"fetch",
			() =>
				fetchResourceDocuments({
					...input,
					userId: manager,
					syncType: "full",
					resource: {
						id: "example-resource",
						name: "Example",
						type: "folder",
					},
					batchSize: 1,
				}),
		],
	] as const)(
		"refuses another manager before %s contacts the provider",
		async (_name, call) => {
			await expect(call()).rejects.toMatchObject({
				details: [{ reason: "OWNER_REQUIRED" }],
				nonRetryable: true,
			});
			expect(mocks.fetch).not.toHaveBeenCalled();
		},
	);

	it("lets an attended owner resolve the exact sign-in", async () => {
		await expect(
			resolveConnectorSyncConnection(input),
		).resolves.toMatchObject({
			credentials: { accessToken: "example-live-token" },
		});
		expect(mocks.signIn).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "example-sign-in" } }),
		);
		expect(mocks.manage).toHaveBeenCalledWith(organizationId, owner);
		expect(mocks.connection).toHaveBeenCalledOnce();
	});

	it("refuses a scheduled run with the owner's user id and records no next schedule", async () => {
		mocks.activityInfo.mockReturnValue({
			workflowType: "connectorScheduledSyncWorkflow",
		});
		await expect(testConnection(input)).rejects.toMatchObject({
			details: [{ reason: "SCHEDULE_NOT_SUPPORTED" }],
		});
		expect(mocks.signIn).not.toHaveBeenCalled();
		expect(mocks.fetch).not.toHaveBeenCalled();
		await scheduleNextSync({
			...input,
			syncType: "incremental",
			scheduledAt: new Date().toISOString(),
		});
		expect(mocks.schedule).not.toHaveBeenCalled();
	});

	it("refuses an unbound row even if a legacy token exists", async () => {
		seed(provider, false);
		const log = vi.spyOn(console, "info").mockImplementation(() => {});
		try {
			await expect(testConnection(input)).rejects.toMatchObject({
				details: [{ reason: "NEEDS_RECONNECT" }],
			});
			expect(mocks.fetch).not.toHaveBeenCalled();
			expect(mocks.signIn).not.toHaveBeenCalled();
			expect(log).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
		}
	});
});

describe.each(["SLACK", "NOTION"])("%s shared data connection", (provider) => {
	const input = { connectorId, organizationId, provider, userId: manager };

	it("uses the current token for a manager even with a stale copy on the row", async () => {
		seed(provider);
		await expect(
			resolveConnectorSyncConnection(input),
		).resolves.toMatchObject({
			credentials: { accessToken: "example-live-token" },
		});
	});

	it("uses the legacy copy and logs one line without credentials", async () => {
		seed(provider, false);
		const log = vi.spyOn(console, "info").mockImplementation(() => {});
		try {
			await expect(
				resolveConnectorSyncConnection(input),
			).resolves.toMatchObject({
				credentials: { accessToken: "example-stored-copy" },
			});
			expect(log).toHaveBeenCalledExactlyOnceWith(
				"Reading legacy data connection credentials",
				{
					provider,
					connectionId: connectorId,
				},
			);
			expect(mocks.signIn).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
		}
	});
});

it("refuses a starter without manage permission before any provider call", async () => {
	seed("NOTION");
	mocks.manage.mockResolvedValue(false);
	await expect(
		testConnection({
			connectorId,
			organizationId,
			provider: "NOTION",
			userId: manager,
		}),
	).rejects.toMatchObject({
		type: "CONNECTOR_SYNC_CONNECTION_NOT_AUTHORIZED",
	});
	expect(mocks.manage).toHaveBeenCalledExactlyOnceWith(
		organizationId,
		manager,
	);
	expect(mocks.connection).not.toHaveBeenCalled();
	expect(mocks.fetch).not.toHaveBeenCalled();
});

it("rechecks the starter's manage permission after credential resolution", async () => {
	seed("NOTION");
	mocks.manage.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
	await expect(
		testConnection({
			connectorId,
			organizationId,
			provider: "NOTION",
			userId: manager,
		}),
	).rejects.toMatchObject({
		type: "CONNECTOR_SYNC_CONNECTION_NOT_AUTHORIZED",
	});
	expect(mocks.signIn).toHaveBeenCalledOnce();
	expect(mocks.fetch).not.toHaveBeenCalled();
});

it("keeps the reason code through Temporal failure serialization", async () => {
	seed("NOTION");
	mocks.signIn.mockResolvedValue(null);
	const error = await testConnection({
		connectorId,
		organizationId,
		provider: "NOTION",
		userId: manager,
	}).catch((failure: unknown) => failure);
	const wrapped = {
		message: "Activity task failed",
		activityFailureInfo: { activityType: { name: "testConnection" } },
		cause: defaultFailureConverter.errorToFailure(
			error,
			defaultPayloadConverter,
		),
	};
	expect(
		defaultFailureConverter.failureToError(
			wrapped,
			defaultPayloadConverter,
		),
	).toMatchObject({
		cause: {
			details: [{ reason: "MISSING_SIGN_IN" }],
			nonRetryable: true,
		},
	});
	expect(mocks.fetch).not.toHaveBeenCalled();
});
