import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	favoriteQuery,
	listSavedQueries,
	removeQuery,
	saveQuery,
	saveQueryInput,
} from "../saved-queries";

const d = vi.hoisted(() => ({
	insertSavedTimeQuery: vi.fn(),
	deleteSavedTimeQuery: vi.fn(),
	setSavedTimeQueryFavorite: vi.fn(),
	listSavedTimeQueries: vi.fn(),
	audit: vi.fn(),
}));
vi.mock("@repo/database", () => d);
vi.mock("../../../../lib/audit", () => ({ recordAuditFromRequest: d.audit }));

const id = "f26ab690-cf84-4ba0-8832-651c88884cbc";
const actor = "sample-owner";
const organizationId = "example-org";
const projectId = "example-project";
const request = { user: { id: actor, email: "dev@example.com" } };
const query = {
	name: "Work this week",
	visibility: "project" as const,
	projectId,
	organizationId,
	filters: {
		scope: "project" as const,
		from: "2026-12-01",
		to: "2026-12-07",
	},
};
beforeEach(() => vi.resetAllMocks());
describe("saved time queries", () => {
	it.each([
		{ filters: { ...query.filters, rows: [{}] } },
		{ filters: { ...query.filters, canExport: true } },
		{ filters: { ...query.filters, person: "example-other" } },
		{ filters: { ...query.filters, userIds: ["example-other"] } },
		{ filters: { ...query.filters, storyIds: ["example-story"] } },
		{ filters: { ...query.filters, scope: "all-accessible" } },
		{ filters: { ...query.filters, from: "2024-12-01" } },
		{ filters: { ...query.filters, to: "2026-11-30" } },
		{ userId: "not-the-owner" },
		{ projectId: undefined },
	])("rejects an invalid or unsafe shared definition", (override) => {
		expect(
			saveQueryInput.safeParse({ ...query, ...override }).success,
		).toBe(false);
	});
	it("stores @Me unresolved and audits the ID without names or filters", async () => {
		d.insertSavedTimeQuery.mockResolvedValue({ status: "created", id });
		const q = {
			...query,
			filters: { ...query.filters, person: "me" as const },
		};
		await expect(saveQuery(actor, q, request)).resolves.toEqual({ id });
		expect(d.insertSavedTimeQuery).toHaveBeenCalledWith(
			{ organizationId, userId: actor },
			{ name: query.name, projectId, shared: true, filters: q.filters },
		);
		expect(d.audit).toHaveBeenCalledOnce();
		const payload = JSON.stringify(d.audit.mock.calls[0]?.[1]);
		expect(payload).not.toContain(q.name);
		expect(payload).not.toContain(q.filters.from);
	});
	it("allows specific filters on private definitions without exposing them in shared ones", () => {
		const q = {
			...query,
			visibility: "private",
			filters: {
				...query.filters,
				userIds: ["example-other"],
				storyIds: ["example-story"],
			},
		};
		expect(saveQueryInput.safeParse(q).success).toBe(true);
		expect(
			saveQueryInput.safeParse({
				...q,
				filters: { ...q.filters, person: "me" },
			}).success,
		).toBe(false);
	});
	it("does not claim success or emit a success audit if visibility or ownership was lost", async () => {
		d.setSavedTimeQueryFavorite.mockResolvedValue(null);
		d.deleteSavedTimeQuery.mockResolvedValue(null);
		await expect(
			favoriteQuery(
				actor,
				{ organizationId, id, favorite: true },
				request,
			),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(
			removeQuery(actor, { organizationId, id }, request),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(d.audit).not.toHaveBeenCalled();
	});
	it("rejects duplicate names rather than overwriting another saved query", async () => {
		d.insertSavedTimeQuery.mockResolvedValue({ status: "duplicate" });
		await expect(saveQuery(actor, query, request)).rejects.toMatchObject({
			code: "CONFLICT",
		});
	});
	it("returns a cursor only when more visible definitions exist", async () => {
		const row = {
			id,
			name: "Mine",
			projectId: null,
			shared: false,
			isFavorite: true,
			isMine: true,
			filters: { ...query.filters, scope: "mine" },
		};
		d.listSavedTimeQueries
			.mockResolvedValueOnce(Array(201).fill(row))
			.mockResolvedValueOnce([row]);
		const page = await listSavedQueries(actor, { organizationId });
		expect(page.queries).toHaveLength(200);
		expect(page.nextCursor).toBe(id);
		expect(
			(await listSavedQueries(actor, { organizationId, cursor: id }))
				.nextCursor,
		).toBeNull();
		expect(d.listSavedTimeQueries).toHaveBeenLastCalledWith(
			{ userId: actor, organizationId },
			undefined,
			id,
		);
	});
});
