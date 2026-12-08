/**
 * Saving an OAuth app's client id and secret (`saveAppCredentials`) is a
 * security-relevant write: it decides which OAuth client every member's
 * connection uses. It records one audit entry per save, in the organization
 * the row was written to (`org.integration.config_updated`) or in the
 * caller's personal scope (`account.integration.config_updated`), with the
 * provider and scope only: never the client id, the secret or the ciphertext.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = await vi.hoisted(async () => {
	const { createWorkflowIntegrationStore } = await import(
		"./workflow-integration-store"
	);
	return createWorkflowIntegrationStore();
});

vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<object>()),
	db: { workflowIntegration: store.delegate },
}));

vi.mock("@repo/utils", async (importOriginal) => ({
	...(await importOriginal<object>()),
	encryptApiKey: (v: string) => `enc_${v}`,
}));

vi.mock("../../lib/oauth-providers", () => ({
	getOAuthProvider: (type: string) => ({
		type,
		name: type === "DROPBOX" ? "Dropbox" : type,
	}),
	mapOAuthToWorkflowProvider: (type: string) => type,
}));

vi.mock("../../../../orpc/procedures", () => {
	const chain: Record<string, unknown> = {};
	Object.assign(chain, {
		use: () => chain,
		route: () => chain,
		input: () => chain,
		output: () => chain,
		handler: (fn: unknown) => ({ handler: fn }),
	});
	return {
		tenantProtectedProcedure: chain,
		protectedProcedure: chain,
		publicProcedure: chain,
		requirePermission: () => ({}),
		requireInputOrgPermission: () => ({}),
		resolveOrganizationId: vi.fn(),
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
	};
});

const recordAudit = vi.hoisted(() => vi.fn());
vi.mock("../../../../lib/audit", async (importOriginal) => ({
	...(await importOriginal<object>()),
	recordAuditFromRequest: (...args: unknown[]) => recordAudit(...args),
}));

import { resolveOrganizationId } from "../../../../orpc/procedures";
import { genericOAuthProcedures } from "../../procedures/oauth";

type SaveInput = {
	provider: string;
	clientId: string;
	clientSecret: string;
	organizationId?: string | null;
};

const save = genericOAuthProcedures.saveAppCredentials as unknown as {
	handler: (args: {
		input: SaveInput;
		context: {
			user: { id: string };
			session: { id: string; activeOrganizationId: string | null };
		};
	}) => Promise<{ success: boolean }>;
};

const USER = "user-admin";
const ORG = "example-org";
const CLIENT_ID = "dropbox-app-key-123";
const CLIENT_SECRET = "dropbox-app-secret-456";

function context(activeOrganizationId: string | null) {
	return {
		user: { id: USER },
		session: { id: "session-1", activeOrganizationId },
	};
}

function input(organizationId?: string | null): SaveInput {
	return {
		provider: "DROPBOX",
		clientId: CLIENT_ID,
		clientSecret: CLIENT_SECRET,
		...(organizationId === undefined ? {} : { organizationId }),
	};
}

describe("saveAppCredentials audit", () => {
	beforeEach(() => {
		store.rows.length = 0;
		recordAudit.mockReset();
		// The real resolution: an input organization wins, an explicit null is
		// the personal scope, and an omitted one falls back to the session.
		vi.mocked(resolveOrganizationId).mockImplementation(
			(orgId, session) =>
				orgId ||
				(orgId === null
					? undefined
					: session?.activeOrganizationId || undefined),
		);
	});

	it("records org.integration.config_updated when an organization's app row is created", async () => {
		await save.handler({ input: input(ORG), context: context(ORG) });

		expect(store.rows).toHaveLength(1);
		expect(recordAudit).toHaveBeenCalledTimes(1);
		expect(recordAudit.mock.calls[0]?.[1]).toEqual({
			action: "org.integration.config_updated",
			category: "org",
			organizationId: ORG,
			resource: {
				type: "integration",
				id: "DROPBOX_OAUTH_APP",
				name: "Dropbox",
			},
			metadata: { provider: "DROPBOX", scope: "organization" },
		});
	});

	it("records the same entry when an existing app row is replaced", async () => {
		await save.handler({ input: input(ORG), context: context(ORG) });
		await save.handler({ input: input(ORG), context: context(ORG) });

		expect(store.rows).toHaveLength(1);
		expect(recordAudit).toHaveBeenCalledTimes(2);
		expect(recordAudit.mock.calls[1]?.[1]).toMatchObject({
			action: "org.integration.config_updated",
			organizationId: ORG,
		});
	});

	it("audits the session's organization when the input names none", async () => {
		await save.handler({ input: input(), context: context("org-2") });

		expect(store.rows[0]?.organizationId).toBe("org-2");
		expect(recordAudit.mock.calls[0]?.[1]).toMatchObject({
			action: "org.integration.config_updated",
			category: "org",
			organizationId: "org-2",
		});
	});

	it("records account.integration.config_updated for a personal app row", async () => {
		await save.handler({ input: input(null), context: context(ORG) });

		expect(store.rows[0]?.organizationId).toBeNull();
		expect(recordAudit.mock.calls[0]?.[1]).toEqual({
			action: "account.integration.config_updated",
			category: "account",
			organizationId: null,
			resource: {
				type: "integration",
				id: "DROPBOX_OAUTH_APP",
				name: "Dropbox",
			},
			metadata: { provider: "DROPBOX", scope: "personal" },
		});
	});

	it("never puts the client id, the secret or the stored ciphertext in the entry", async () => {
		await save.handler({ input: input(ORG), context: context(ORG) });

		expect(recordAudit).toHaveBeenCalledTimes(1);
		const entry = JSON.stringify(recordAudit.mock.calls[0]);
		expect(entry).not.toContain(CLIENT_ID);
		expect(entry).not.toContain(CLIENT_SECRET);
		expect(entry).not.toContain(store.rows[0]?.credentials ?? "unset");
	});

	it("records nothing when the row cannot be written", async () => {
		const create = store.delegate.create;
		store.delegate.create = async () => {
			throw new Error("database unavailable");
		};
		try {
			await expect(
				save.handler({ input: input(ORG), context: context(ORG) }),
			).rejects.toThrow("database unavailable");
		} finally {
			store.delegate.create = create;
		}
		expect(recordAudit).not.toHaveBeenCalled();
	});
});
