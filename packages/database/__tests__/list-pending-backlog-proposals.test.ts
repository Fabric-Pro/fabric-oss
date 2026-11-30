import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("../prisma/client", () => ({ db: { pendingBacklogProposal: mocks } }));

import {
	listPendingBacklogProposalSearchText,
	listPendingBacklogProposals,
	REVIEW_INBOX_PROPOSAL_STATUSES,
} from "../prisma/queries/projects/pending-backlog-proposals";

const NEWEST_FIRST = [{ createdAt: "desc" }, { id: "desc" }];

describe("listPendingBacklogProposals", () => {
	beforeEach(() => {
		mocks.findMany.mockReset().mockResolvedValue([]);
	});

	it("reads one page of the review set, newest first", async () => {
		await listPendingBacklogProposals({
			projectId: "project-1",
			status: REVIEW_INBOX_PROPOSAL_STATUSES,
			limit: 51,
		});

		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					projectId: "project-1",
					status: { in: [...REVIEW_INBOX_PROPOSAL_STATUSES] },
				},
				orderBy: NEWEST_FIRST,
				take: 51,
			}),
		);
	});

	it("starts strictly after the cursor row, the id breaking a creation-time tie", async () => {
		const createdAt = new Date("2026-11-01T10:00:00.000Z");
		await listPendingBacklogProposals({
			projectId: "project-1",
			status: "FAILED",
			cursor: { createdAt, id: "p-9" },
			limit: 10,
		});

		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					projectId: "project-1",
					status: "FAILED",
					OR: [
						{ createdAt: { lt: createdAt } },
						{ createdAt, id: { lt: "p-9" } },
					],
				},
				take: 10,
			}),
		);
	});

	it("reads only the named rows", async () => {
		await listPendingBacklogProposals({
			projectId: "project-1",
			ids: ["p-1", "p-2"],
			limit: 2,
		});

		expect(mocks.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { projectId: "project-1", id: { in: ["p-1", "p-2"] } },
			}),
		);
	});
});

describe("listPendingBacklogProposalSearchText", () => {
	beforeEach(() => {
		mocks.findMany.mockReset().mockResolvedValue([]);
	});

	it("reads the searched text in page order, without the source metadata", async () => {
		await listPendingBacklogProposalSearchText({
			projectId: "project-1",
			status: ["PENDING"],
			limit: 200,
		});

		expect(mocks.findMany).toHaveBeenCalledWith({
			where: { projectId: "project-1", status: { in: ["PENDING"] } },
			select: {
				id: true,
				createdAt: true,
				summary: true,
				proposal: true,
			},
			orderBy: NEWEST_FIRST,
			take: 200,
		});
	});
});
