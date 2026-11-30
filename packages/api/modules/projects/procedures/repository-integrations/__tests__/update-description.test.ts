import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetProjectRepoIntegration = vi.fn();
const mockIntegrationUpdate = vi.fn();
const mockLogRepoIntegrationActivity = vi.fn();
const mockRecordAuditFromRequest = vi.fn();
const capturedPermissions: unknown[] = [];
let capturedInputSchema: any;

vi.mock("@repo/database", () => ({
	db: {
		projectRepositoryIntegration: {
			update: (...args: unknown[]) => mockIntegrationUpdate(...args),
		},
	},
	getProjectRepoIntegration: (...args: unknown[]) =>
		mockGetProjectRepoIntegration(...args),
	logRepoIntegrationActivity: (...args: unknown[]) =>
		mockLogRepoIntegrationActivity(...args),
}));

vi.mock("../../../../../lib/audit", () => ({
	recordAuditFromRequest: (...args: unknown[]) =>
		mockRecordAuditFromRequest(...args),
}));

vi.mock("../../../../../orpc/procedures", () => {
	const builder: Record<string, unknown> = {};
	builder.use = () => builder;
	builder.route = () => builder;
	builder.input = (schema: unknown) => {
		capturedInputSchema = schema;
		return builder;
	};
	builder.output = () => builder;
	builder.handler = (fn: unknown) => ({ handler: fn });
	return {
		tenantProtectedProcedure: builder,
		resolveOrganizationId: (orgId: string | null | undefined) =>
			orgId ?? null,
		Permissions: new Proxy({}, { get: (_t, p) => String(p) }),
		requirePermission: () => (c: unknown) => c,
		requireInputOrgPermission: () => (c: unknown) => c,
		requireProjectPermission: (permission: unknown) => {
			capturedPermissions.push(permission);
			return (c: unknown) => c;
		},
	};
});

type Handler = (args: {
	input: Record<string, unknown>;
	context: {
		user: { id: string; name: string };
		session: { id: string };
	};
}) => Promise<{ integration: Record<string, unknown> }>;

async function loadHandler(): Promise<Handler> {
	const mod = await import("../update-description");
	return (
		mod.updateRepoIntegrationDescriptionProcedure as unknown as {
			handler: Handler;
		}
	).handler;
}

function makeIntegration(overrides: Record<string, unknown> = {}) {
	return {
		id: "int-1",
		projectId: "p1",
		provider: "GITHUB",
		repositoryOwner: "example-org",
		repositoryName: "my-repo",
		defaultBranch: "main",
		description: "Old summary",
		...overrides,
	};
}

describe("updateRepoIntegrationDescriptionProcedure", () => {
	const dummyUser = { id: "u1", name: "Alice" };
	const dummySession = { id: "s1" };

	beforeEach(() => {
		vi.clearAllMocks();
		capturedPermissions.length = 0;
	});

	it("registers PROJECT_SETTINGS_EDIT permission check", async () => {
		await loadHandler();
		expect(capturedPermissions).toContain("PROJECT_SETTINGS_EDIT");
	});

	it("updates description, logs activity, and records audit event", async () => {
		const handler = await loadHandler();
		const existing = makeIntegration({ description: "Old summary" });
		mockGetProjectRepoIntegration.mockResolvedValue(existing);
		mockIntegrationUpdate.mockResolvedValue({
			id: "int-1",
			description: "Customer-facing storefront API",
		});

		const result = await handler({
			input: {
				projectId: "p1",
				integrationId: "int-1",
				description: "  Customer-facing storefront API  ",
			},
			context: { user: dummyUser, session: dummySession },
		});

		expect(result.integration.description).toBe(
			"Customer-facing storefront API",
		);
		expect(mockIntegrationUpdate).toHaveBeenCalledWith({
			where: { id: "int-1" },
			data: { description: "Customer-facing storefront API" },
			select: { id: true, description: true },
		});
		expect(mockLogRepoIntegrationActivity).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId: "p1",
				integrationId: "int-1",
				metadata: {
					action: "update_description",
					previousDescription: "Old summary",
					newDescription: "Customer-facing storefront API",
				},
			}),
		);
		expect(mockRecordAuditFromRequest).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				action: "org.integration.updated",
				metadata: {
					previousDescription: "Old summary",
					newDescription: "Customer-facing storefront API",
				},
			}),
		);
	});

	it("clears description to null when empty string is passed", async () => {
		const handler = await loadHandler();
		mockGetProjectRepoIntegration.mockResolvedValue(makeIntegration());
		mockIntegrationUpdate.mockResolvedValue({
			id: "int-1",
			description: null,
		});

		const result = await handler({
			input: {
				projectId: "p1",
				integrationId: "int-1",
				description: "   ",
			},
			context: { user: dummyUser, session: dummySession },
		});

		expect(result.integration.description).toBeNull();
		expect(mockIntegrationUpdate).toHaveBeenCalledWith(
			expect.objectContaining({ data: { description: null } }),
		);
	});

	it("throws NOT_FOUND when integration does not exist", async () => {
		const handler = await loadHandler();
		mockGetProjectRepoIntegration.mockResolvedValue(null);

		await expect(
			handler({
				input: {
					projectId: "p1",
					integrationId: "missing",
					description: "API",
				},
				context: { user: dummyUser, session: dummySession },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("throws CONFLICT when expectedPreviousDescription does not match", async () => {
		const handler = await loadHandler();
		mockGetProjectRepoIntegration.mockResolvedValue(
			makeIntegration({ description: "Changed by someone else" }),
		);

		await expect(
			handler({
				input: {
					projectId: "p1",
					integrationId: "int-1",
					description: "New",
					expectedPreviousDescription: "Old summary",
				},
				context: { user: dummyUser, session: dummySession },
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("rejects multi-line text and descriptions over 200 characters", async () => {
		await loadHandler();
		expect(
			capturedInputSchema.safeParse({
				projectId: "p1",
				integrationId: "int-1",
				description: "Line 1\nLine 2",
			}).success,
		).toBe(false);
		expect(
			capturedInputSchema.safeParse({
				projectId: "p1",
				integrationId: "int-1",
				description: "a".repeat(201),
			}).success,
		).toBe(false);
		expect(
			capturedInputSchema.safeParse({
				projectId: "p1",
				integrationId: "int-1",
				description: "a".repeat(200),
			}).success,
		).toBe(true);
	});
});
