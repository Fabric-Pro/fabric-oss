import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	create: vi.fn(),
	updateMany: vi.fn(),
	membership: vi.fn(),
}));

vi.mock("../prisma/client", () => ({
	db: {
		dataConnection: { create: mocks.create, updateMany: mocks.updateMany },
	},
	Prisma: { DbNull: "DbNull", JsonNull: "JsonNull" },
}));
vi.mock("../prisma/queries/organizations", () => ({
	getOrganizationMembership: mocks.membership,
}));
vi.mock("@repo/utils", () => ({
	encryptApiKey: (value: string) => `enc:${value}`,
	decryptApiKeyMaybe: (value: string | null) => value,
	isEncryptedApiKey: () => false,
}));

import {
	canManageDataConnections,
	createDataConnection,
	updateDataConnection,
} from "../prisma/queries/data-connections";

const tenant = { userId: "example-owner", organizationId: "example-org" };
const signIn = {
	boundWorkflowIntegrationId: "example-sign-in",
	boundProviderAccountId: "123",
};
const cleared = {
	accessToken: null,
	refreshToken: null,
	tokenExpiresAt: null,
	credentialId: null,
	credentials: "DbNull",
};

beforeEach(() => vi.resetAllMocks());

describe("writing a bound connection", () => {
	it("creates an organization-owned binding with all legacy secret fields clear", async () => {
		mocks.create.mockImplementation(async ({ data }) => ({
			id: "example-connection",
			...data,
		}));
		await createDataConnection({
			...tenant,
			provider: "GITHUB",
			name: "Example connection",
			createdBy: tenant.userId,
			signIn,
		});
		expect(mocks.create).toHaveBeenCalledWith({
			data: expect.objectContaining({
				...signIn,
				...cleared,
				userId: null,
				organizationId: tenant.organizationId,
			}),
		});
	});

	it("sets the binding and clears the existing legacy copy in one fenced update", async () => {
		mocks.updateMany.mockResolvedValue({ count: 1 });
		await updateDataConnection({
			...tenant,
			id: "example-connection",
			signIn,
			expectedSignInId: "previous-sign-in",
			data: { status: "CONNECTED" },
		});
		expect(mocks.updateMany).toHaveBeenCalledExactlyOnceWith({
			where: {
				id: "example-connection",
				organizationId: tenant.organizationId,
				boundWorkflowIntegrationId: "previous-sign-in",
			},
			data: { ...signIn, ...cleared, status: "CONNECTED" },
		});
	});

	it("fences a racing legacy credential write to unbound rows", async () => {
		mocks.updateMany.mockResolvedValue({ count: 0 });
		await expect(
			updateDataConnection({
				...tenant,
				id: "example-connection",
				data: { credentialId: "example-legacy-credential" },
			}),
		).resolves.toEqual({ count: 0 });
		expect(mocks.updateMany).toHaveBeenCalledWith({
			where: expect.objectContaining({
				boundWorkflowIntegrationId: null,
				boundProviderAccountId: null,
			}),
			data: { credentialId: "example-legacy-credential" },
		});
	});
});

describe("worker data connection manage authorization", () => {
	it.each([
		[null, false],
		[{ role: "member", organization: { deletedAt: null } }, false],
		[{ role: "owner", organization: { deletedAt: new Date() } }, false],
		[{ role: "owner", organization: { deletedAt: null } }, true],
	])(
		"checks the live membership and role in the requested organization (%j)",
		async (membership, canManage) => {
			mocks.membership.mockResolvedValue(membership);
			await expect(
				canManageDataConnections(tenant.organizationId, tenant.userId),
			).resolves.toBe(canManage);
			expect(mocks.membership).toHaveBeenCalledExactlyOnceWith(
				tenant.organizationId,
				tenant.userId,
			);
		},
	);
});
