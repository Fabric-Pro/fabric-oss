import { call } from "@orpc/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	accessDb,
	describeProjectAccess,
	grantProjectAccess,
	guest,
	installProjectRows,
	organizationId,
	otherOrganizationId,
	type ProjectTestContext,
	projectAccessQuery,
	projectId,
	projectOwner,
	projectProcedureTestExports,
} from "../../../projects/procedures/__tests__/support/project-access";

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	roster: vi.fn(),
	change: vi.fn(),
}));
vi.mock("@repo/database", async () => ({
	db: accessDb,
	grantProjectAccess,
	getOrganizationMembership: vi.fn(),
	getTenantContext: () => ({}),
	hasProjectAccess: await projectAccessQuery(),
	listPeerTimeCandidates: mocks.roster,
	listPeerTimeAccess: mocks.list,
	mutatePeerTimeAccess: mocks.change,
}));
vi.mock("../../../../orpc/procedures", () => projectProcedureTestExports());
vi.mock("../../../../lib/audit", () => ({
	resolveActor: (context: ProjectTestContext) => ({
		type: "user",
		userId: context.user.id,
	}),
}));

import { peerAccessRouter } from "../peer-access";

const scope = { organizationId, projectId };
beforeEach(() => vi.clearAllMocks());
describeProjectAccess(
	[
		{
			name: "time access roster",
			run: (context) =>
				call(peerAccessRouter.candidates, scope, { context }),
		},
		{
			name: "time access list",
			run: (context) => call(peerAccessRouter.list, scope, { context }),
		},
		{
			name: "request peer time",
			run: (context) =>
				call(
					peerAccessRouter.request,
					{ ...scope, ownerId: "example-peer" },
					{ context },
				),
		},
		{
			name: "decide peer access",
			run: (context) =>
				call(
					peerAccessRouter.decide,
					{ ...scope, id: "example-request", decision: "approve" },
					{ context },
				),
		},
		{
			name: "revoke peer access",
			run: (context) =>
				call(
					peerAccessRouter.revoke,
					{ ...scope, id: "example-request" },
					{ context },
				),
		},
	],
	() => {
		expect(mocks.list).not.toHaveBeenCalled();
		expect(mocks.roster).not.toHaveBeenCalled();
		expect(mocks.change).not.toHaveBeenCalled();
	},
);
describe("project consent procedures", () => {
	it("does not accept a host tenant switch by an invited guest", async () => {
		installProjectRows({ role: "VIEWER", localMember: false });
		await expect(
			call(peerAccessRouter.candidates, scope, { context: guest() }),
		).rejects.toMatchObject({ code: "FORBIDDEN" });
		expect(mocks.roster).not.toHaveBeenCalled();
	});
	it("rejects an organization that does not match the project before reading or writing time access", async () => {
		installProjectRows({ role: "VIEWER", localMember: true });
		const context = projectOwner();
		const mismatchedScope = {
			organizationId: otherOrganizationId,
			projectId,
		};
		await expect(
			call(peerAccessRouter.candidates, mismatchedScope, { context }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		await expect(
			call(
				peerAccessRouter.request,
				{ ...mismatchedScope, ownerId: "example-peer" },
				{ context },
			),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.roster).not.toHaveBeenCalled();
		expect(mocks.change).not.toHaveBeenCalled();
	});
	it("takes the consent giver from the authenticated context, not from input", async () => {
		installProjectRows({ role: "VIEWER", localMember: true });
		const context = projectOwner();
		mocks.change.mockResolvedValue({ id: "example-request" });
		const result = await call(
			peerAccessRouter.decide,
			{
				...scope,
				id: "example-request",
				decision: "approve",
				fromDate: "2026-12-01",
				allowExport: true,
			},
			{ context },
		);
		expect(result).toEqual({ id: "example-request" });
		expect(mocks.change).toHaveBeenCalledWith(
			expect.objectContaining({
				projectId,
				organizationId,
				op: "approve",
				allowExport: true,
			}),
			{ type: "user", userId: context.user.id },
		);
	});
});
