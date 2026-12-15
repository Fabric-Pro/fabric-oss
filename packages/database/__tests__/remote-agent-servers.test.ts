import { beforeEach, expect, it, vi } from "vitest";
import {
	createLoopServer,
	createRemoteAgentServer,
	getLoopNotifyConfiguration,
	getLoopServerBinding,
	getRemoteAgentServerForActor,
	getRemoteAgentServerSecret,
	listRemoteAgentServers,
} from "../prisma/queries/projects/remote-agent-servers";

const f = vi.hoisted(() => ({
	findUnique: vi.fn(),
	findFirst: vi.fn(),
	findMany: vi.fn(),
	create: vi.fn(),
	decrypt: vi.fn(() => "example-decrypted-secret"),
	encrypt: vi.fn(() => "example-ciphertext"),
}));
vi.mock("../prisma/client", () => ({ db: { projectRemoteAgentServer: f } }));
vi.mock("@repo/utils", () => ({
	encryptApiKey: f.encrypt,
	decryptApiKey: f.decrypt,
}));
beforeEach(() => vi.clearAllMocks());
const target = {
	connectionId: "example-connection",
	projectId: "example-project",
	organizationId: "example-org",
	userId: "example-owner",
	url: "https://agents.example.com",
	profileId: "example-profile",
};

it("scopes selectable connections to this project and this owner or its team", async () => {
	const row = {
		kind: "FABRIC_LOOP",
		url: "https://loop-relay.invalid",
		createdAt: new Date(0),
	};
	f.findMany.mockResolvedValueOnce([
		{ ...row, loopRelayPolledAt: null },
		{ ...row, loopRelayPolledAt: new Date() },
	]);
	expect(
		await listRemoteAgentServers("example-project", "example-owner"),
	).toEqual([
		{ kind: row.kind, url: row.url, dormant: true },
		{ kind: row.kind, url: row.url, lastContactAt: expect.any(String) },
	]);
	expect(f.findMany).toHaveBeenCalledWith(
		expect.objectContaining({
			where: {
				projectId: "example-project",
				isActive: true,
				kind: { in: ["SESSIONS_BRIDGE"] },
				OR: [{ userId: "example-owner" }, { scope: "TEAM" }],
			},
		}),
	);
	await getRemoteAgentServerForActor(
		"other-connection",
		"example-project",
		"example-owner",
	);
	expect(f.findFirst).toHaveBeenCalledWith(
		expect.objectContaining({
			where: expect.objectContaining({
				id: "other-connection",
				projectId: "example-project",
				isActive: true,
			}),
		}),
	);
});
it("encrypts service credentials and excludes ciphertext from the returned projection", async () => {
	await createRemoteAgentServer({
		projectId: "example-project",
		userId: "example-owner",
		name: "Example",
		scope: "PRIVATE",
		url: target.url,
		profileId: target.profileId,
		secret: "synthetic-service-secret",
	});
	const args = f.create.mock.calls[0][0];
	expect(args.data.secret).toBeUndefined();
	expect(args.data.encryptedSecret).toBe("example-ciphertext");
	expect(args.select.encryptedSecret).toBeUndefined();
});
it.each([
	{ url: "https://changed.example.com" },
	{ profileId: "changed-profile" },
	{ scope: "PRIVATE", userId: "another-owner" },
	{ kind: "FABRIC_LOOP" },
	{ encryptedSecret: null },
])(
	"refuses changed endpoint, profile, or private owner before decrypting %j",
	async (change) => {
		f.findFirst.mockResolvedValue({
			...target,
			scope: "PRIVATE",
			kind: "SESSIONS_BRIDGE",
			isActive: true,
			encryptedSecret: "ciphertext",
			...change,
		});
		await expect(getRemoteAgentServerSecret(target)).rejects.toThrow(
			"binding changed",
		);
		expect(f.decrypt).not.toHaveBeenCalled();
	},
);
it("lets cleanup observe a disconnected connection but rejects new admission", async () => {
	f.findFirst.mockResolvedValue({
		...target,
		scope: "PRIVATE",
		kind: "SESSIONS_BRIDGE",
		isActive: false,
		encryptedSecret: "ciphertext",
	});
	await expect(getRemoteAgentServerSecret(target)).resolves.toBe(
		"example-decrypted-secret",
	);
	await expect(getRemoteAgentServerSecret(target, true)).rejects.toThrow();
	expect(f.findFirst.mock.calls[0][0].where.project.organizationId).toBe(
		"example-org",
	);
});

const loopTarget = {
	kind: "FABRIC_LOOP" as const,
	connectionId: "example-loop",
	projectId: "example-project",
	organizationId: "example-org",
	userId: "example-owner",
	url: "https://loop.example.com",
};
const loopRow = {
	kind: "FABRIC_LOOP",
	isActive: true,
	url: loopTarget.url,
	scope: "PRIVATE",
	userId: "example-owner",
	credentialId: "example-credential",
};

it("keeps a Loop server's token out of the row: a credential id and an encrypted notify secret", async () => {
	await createLoopServer({
		projectId: "example-project",
		userId: "example-owner",
		name: "Loop",
		scope: "PRIVATE",
		url: loopTarget.url,
		credentialId: "example-credential",
		notifySecret: "synthetic-notify-secret",
	});
	const args = f.create.mock.calls[0][0];
	expect(args.data).toMatchObject({
		kind: "FABRIC_LOOP",
		credentialId: "example-credential",
		encryptedNotifySecret: "example-ciphertext",
	});
	expect(args.data.notifySecret).toBeUndefined();
	expect(args.data.encryptedSecret).toBeUndefined();
	expect(args.select.encryptedNotifySecret).toBeUndefined();
	expect(args.select.credentialId).toBeUndefined();
});

it("resolves a pinned Loop server to its credential id, scoped by project and organization", async () => {
	f.findFirst.mockResolvedValue(loopRow);
	await expect(getLoopServerBinding(loopTarget)).resolves.toMatchObject({
		credentialId: "example-credential",
		scope: "PRIVATE",
	});
	expect(f.findFirst.mock.calls[0][0].where).toMatchObject({
		id: "example-loop",
		projectId: "example-project",
		project: { organizationId: "example-org" },
	});
});

it.each([
	{ kind: "SESSIONS_BRIDGE" },
	{ url: "https://changed.example.com" },
	{ userId: "another-owner" },
	{ credentialId: null },
])("refuses a Loop binding that changed %j", async (change) => {
	f.findFirst.mockResolvedValue({ ...loopRow, ...change });
	await expect(getLoopServerBinding(loopTarget)).rejects.toThrow();
});

it("lets reads and cancels use a disconnected Loop server but not admission", async () => {
	f.findFirst.mockResolvedValue({ ...loopRow, isActive: false });
	await expect(getLoopServerBinding(loopTarget)).resolves.toBeTruthy();
	await expect(getLoopServerBinding(loopTarget, true)).rejects.toThrow();
});

it("refuses a Loop binding without its organization", async () => {
	await expect(
		getLoopServerBinding({ ...loopTarget, organizationId: "" }),
	).rejects.toThrow("incomplete");
	expect(f.findFirst).not.toHaveBeenCalled();
});

it.each([
	null,
	{ kind: "SESSIONS_BRIDGE" },
	{ isActive: false },
	{ encryptedNotifySecret: null },
	{ project: { organizationId: null } },
])("gives the notification route nothing for %j", async (change) => {
	f.findUnique.mockResolvedValue(
		change === null
			? null
			: {
					id: "example-loop",
					kind: "FABRIC_LOOP",
					isActive: true,
					projectId: "example-project",
					encryptedNotifySecret: "ciphertext",
					project: { organizationId: "example-org" },
					...change,
				},
	);
	await expect(
		getLoopNotifyConfiguration("example-loop"),
	).resolves.toBeNull();
});

it("reports dormant relay connections consistently when starting work", async () => {
	f.findFirst.mockResolvedValueOnce({
		kind: "FABRIC_LOOP",
		url: "https://loop-relay.invalid",
		createdAt: new Date(0),
		loopRelayPolledAt: null,
	});
	expect(
		await getRemoteAgentServerForActor(
			"example-connection",
			"example-project",
			"example-owner",
		),
	).toEqual({
		kind: "FABRIC_LOOP",
		url: "https://loop-relay.invalid",
		dormant: true,
	});
});
