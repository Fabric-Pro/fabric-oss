/**
 * The review inbox reads its proposals one page at a time, so a project with
 * more open proposals than any one response holds still reaches every one of
 * them, and its search reads the whole status set, not only the first page.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type FakeRow = {
	id: string;
	projectId: string;
	status: string;
	summary: string;
	proposal: unknown;
	sourceMetadata: unknown;
	changeCount: number;
	appliedChangeIndexes: number[];
	createdAt: Date;
};

type FakePageParams = {
	projectId: string;
	status?: string | readonly string[];
	cursor?: { createdAt: Date; id: string };
	ids?: readonly string[];
	limit: number;
};

const store = vi.hoisted(() => ({ rows: [] as FakeRow[] }));

function newestFirst(a: FakeRow, b: FakeRow): number {
	return (
		b.createdAt.getTime() - a.createdAt.getTime() ||
		(a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
	);
}

function readFakePage(params: FakePageParams): FakeRow[] {
	const statuses =
		typeof params.status === "string" ? [params.status] : params.status;
	const { cursor } = params;
	return store.rows
		.filter((row) => row.projectId === params.projectId)
		.filter((row) => !statuses || statuses.includes(row.status))
		.filter((row) => !params.ids || params.ids.includes(row.id))
		.filter(
			(row) =>
				!cursor ||
				row.createdAt < cursor.createdAt ||
				(row.createdAt.getTime() === cursor.createdAt.getTime() &&
					row.id < cursor.id),
		)
		.sort(newestFirst)
		.slice(0, params.limit);
}

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	searchText: vi.fn(),
	count: vi.fn(),
}));

vi.mock("../../../../../database/prisma/client", () => ({ db: {} }));
vi.mock("@repo/database", async () => {
	const changes = await import(
		"../../../../../database/prisma/queries/projects/proposal-changes"
	);
	const itemState = await import(
		"../../../../../database/prisma/queries/projects/pending-proposal-item-state"
	);
	const proposals = await import(
		"../../../../../database/prisma/queries/projects/pending-backlog-proposals"
	);
	return {
		REVIEW_INBOX_PROPOSAL_STATUSES:
			proposals.REVIEW_INBOX_PROPOSAL_STATUSES,
		computeProposalItemState: itemState.computeProposalItemState,
		readRejectedChangeIndexes: itemState.readRejectedChangeIndexes,
		readStoredProposalChanges: changes.readStoredProposalChanges,
		listProposalItemStates: async (rows: FakeRow[]) =>
			rows.map((row) =>
				itemState.computeProposalItemState({
					changeCount: row.changeCount,
					appliedChangeIndexes: row.appliedChangeIndexes,
					applicationIndexes: [],
					duplicateIndexes: [],
					rejectedChangeIndexes: itemState.readRejectedChangeIndexes(
						row.sourceMetadata,
					),
				}),
			),
		listPendingBacklogProposals: mocks.list,
		listPendingBacklogProposalSearchText: mocks.searchText,
		countPendingBacklogProposals: mocks.count,
	};
});

import { listProposalInboxPage } from "../proposal-inbox-page";

const PROJECT = "example-project";
const ROW_COUNT = 1200;
const BASE_TIME = Date.UTC(2026, 10, 1);

/**
 * 1,200 open proposals, newest first by index. Three rows share each
 * creation time, so the id breaks the tie. Every tenth row is FAILED; the
 * oldest row is the only one whose item mentions "oldest needle".
 */
function seedRows(): FakeRow[] {
	return Array.from({ length: ROW_COUNT }, (_, index) => ({
		id: `p-${String(ROW_COUNT - index).padStart(4, "0")}`,
		projectId: PROJECT,
		status: index % 10 === 0 ? "FAILED" : "PENDING",
		summary: `Proposal ${index}`,
		proposal: {
			changes: [
				{
					action: "create",
					title: {
						to:
							index === ROW_COUNT - 1
								? "Oldest needle in the inbox"
								: `Item ${index}`,
					},
				},
			],
		},
		sourceMetadata: {},
		changeCount: 1,
		appliedChangeIndexes: [],
		createdAt: new Date(BASE_TIME - Math.floor(index / 3) * 1000),
	}));
}

type Input = Parameters<typeof listProposalInboxPage>[0];

/** Every row the inbox reaches by following `nextCursor` to the end. */
async function readAllPages(input: Omit<Input, "cursor">) {
	const ids: string[] = [];
	const totals = new Set<number>();
	let cursor: string | undefined;
	let pages = 0;
	do {
		const page = await listProposalInboxPage({ ...input, cursor });
		ids.push(...page.proposals.map((row) => row.id));
		totals.add(page.total);
		cursor = page.nextCursor ?? undefined;
		pages += 1;
	} while (cursor);
	return { ids, totals, pages };
}

function expectedIds(keep: (row: FakeRow) => boolean): string[] {
	return [...store.rows]
		.filter(keep)
		.sort(newestFirst)
		.map((row) => row.id);
}

beforeEach(() => {
	store.rows = seedRows();
	mocks.list
		.mockReset()
		.mockImplementation(async (params: FakePageParams) =>
			readFakePage(params),
		);
	mocks.searchText
		.mockReset()
		.mockImplementation(async (params: FakePageParams) =>
			readFakePage(params).map(
				({ id, createdAt, summary, proposal }) => ({
					id,
					createdAt,
					summary,
					proposal,
				}),
			),
		);
	mocks.count
		.mockReset()
		.mockImplementation(
			async (projectId: string, status: readonly string[]) =>
				store.rows.filter(
					(row) =>
						row.projectId === projectId &&
						status.includes(row.status),
				).length,
		);
});

describe("listProposalInboxPage", () => {
	it("pages through more than 1,000 review rows without missing or repeating one", async () => {
		const { ids, totals, pages } = await readAllPages({
			projectId: PROJECT,
			limit: 100,
		});

		expect(ids).toHaveLength(ROW_COUNT);
		expect(new Set(ids).size).toBe(ROW_COUNT);
		expect(ids).toEqual(expectedIds(() => true));
		expect(pages).toBe(12);
		expect([...totals]).toEqual([ROW_COUNT]);
	});

	it("returns 50 rows by default with the badge's total and a next cursor", async () => {
		const page = await listProposalInboxPage({ projectId: PROJECT });

		expect(page.proposals).toHaveLength(50);
		expect(page.total).toBe(ROW_COUNT);
		expect(page.nextCursor).toEqual(expect.any(String));
		expect(mocks.count).toHaveBeenCalledWith(PROJECT, [
			"PENDING",
			"APPROVED",
			"APPLYING",
			"FAILED",
		]);
	});

	it("reaches every Failed proposal, including those older than the newest 1,000 rows", async () => {
		const { ids, totals } = await readAllPages({
			projectId: PROJECT,
			status: ["FAILED"],
			limit: 25,
		});

		const failed = expectedIds((row) => row.status === "FAILED");
		expect(ids).toEqual(failed);
		expect(ids).toHaveLength(120);
		expect([...totals]).toEqual([120]);
		expect(ids).toContain("p-0010");
	});

	it("continues after the previous page's last row was deleted", async () => {
		const first = await listProposalInboxPage({
			projectId: PROJECT,
			limit: 10,
		});
		const lastId = first.proposals.at(-1)?.id;
		store.rows = store.rows.filter((row) => row.id !== lastId);

		const next = await listProposalInboxPage({
			projectId: PROJECT,
			limit: 10,
			cursor: first.nextCursor ?? undefined,
		});

		expect(next.proposals.map((row) => row.id)).toEqual(
			expectedIds(() => true).slice(9, 19),
		);
	});

	it("search finds the oldest proposal and reads only the matching row in full", async () => {
		const page = await listProposalInboxPage({
			projectId: PROJECT,
			query: "  OLDEST needle ",
		});

		expect(page.proposals.map((row) => row.id)).toEqual(["p-0001"]);
		expect(page.nextCursor).toBeNull();
		expect(mocks.list).toHaveBeenCalledTimes(1);
		expect(mocks.list).toHaveBeenCalledWith(
			expect.objectContaining({ ids: ["p-0001"], limit: 1 }),
		);
	});

	it("search pages through every match across the whole set", async () => {
		const { ids } = await readAllPages({
			projectId: PROJECT,
			query: "item 1",
			limit: 50,
		});

		const matches = expectedIds((row) =>
			JSON.stringify(row.proposal).toLowerCase().includes('"item 1'),
		);
		expect(matches.length).toBeGreaterThan(300);
		expect(ids).toEqual(matches);
	});

	it("search keeps the status filter", async () => {
		const { ids } = await readAllPages({
			projectId: PROJECT,
			status: ["FAILED"],
			query: "item 11",
		});

		expect(ids).toEqual(
			expectedIds(
				(row) =>
					row.status === "FAILED" &&
					JSON.stringify(row.proposal).includes('"Item 11'),
			),
		);
		expect(ids.length).toBeGreaterThan(0);
	});

	it("search does not match an item that was already applied", async () => {
		const oldest = store.rows.find((row) => row.id === "p-0001");
		if (!oldest) {
			throw new Error("seed is missing the oldest row");
		}
		oldest.appliedChangeIndexes = [0];

		const page = await listProposalInboxPage({
			projectId: PROJECT,
			query: "oldest needle",
		});

		expect(page.proposals).toEqual([]);
		expect(page.nextCursor).toBeNull();
	});

	it.each([
		"not-a-cursor",
		":p-0001",
		"99999999999999999:p-0001",
		"9999999999999:",
	])("rejects the malformed cursor %s as a bad request", async (cursor) => {
		await expect(
			listProposalInboxPage({ projectId: PROJECT, cursor }),
		).rejects.toMatchObject({
			code: "BAD_REQUEST",
			message: "Invalid cursor",
		});
		expect(mocks.list).not.toHaveBeenCalled();
	});
});
