import { call } from "@orpc/server";
import type { TimeReportRow } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ load: vi.fn(), audit: vi.fn() }));
vi.mock("@repo/database", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/database")>()),
	loadAccessibleTimeReportRows: mocks.load,
}));
vi.mock("../../../../lib/audit", () => ({
	recordAuditFromRequest: mocks.audit,
}));
vi.mock("../../../../orpc/procedures", async () => {
	const { os } = await import("@orpc/server");
	const { Permissions } = await import("@repo/permissions");
	return {
		Permissions,
		tenantProtectedProcedure: os.$context<{
			user: { id: string };
			session: { activeOrganizationId: string | null };
			resHeaders: Headers;
		}>(),
		requireInputOrgPermission: (
			permission: string,
			options: { requireOrganization: boolean },
		) => {
			if (
				permission !== Permissions.PROJECT_READ ||
				!options.requireOrganization
			) {
				throw new Error("Expected an organization-bound reader");
			}
			return os.middleware(({ next }) => next());
		},
	};
});

import {
	accessibleReportProcedure,
	exportAccessibleReportCsvProcedure,
} from "../accessible-report";

const context = {
	user: { id: "viewer" },
	session: { activeOrganizationId: "one" },
	resHeaders: new Headers(),
};
const input = {
	scope: "project" as const,
	projectId: "p",
	organizationId: "one",
	from: "2026-01-01",
	to: "2026-01-31",
};
const entry: TimeReportRow = {
	id: "x",
	workDate: "2026-01-02",
	timezone: "UTC",
	projectId: "p",
	projectName: "Example",
	billingModel: "TIME_AND_MATERIALS",
	userId: "one",
	userName: "Allowed",
	activity: "DEVELOPMENT",
	billable: true,
	durationMinutes: 50,
	description: null,
	storyId: null,
	storyIdentifier: null,
	storyTitle: null,
	startAt: null,
	stopAt: null,
};

beforeEach(() => {
	vi.clearAllMocks();
	mocks.load.mockResolvedValue({
		status: "ok",
		rows: [
			{ ...entry, canExport: true },
			{
				...entry,
				id: "y",
				durationMinutes: 10,
				userId: "two",
				userName: "View only",
				canExport: false,
			},
		],
	});
});

describe("time query procedures", () => {
	it("returns visible timesheets and totals; export counts only eligible rows", async () => {
		const report = await call(accessibleReportProcedure, input, {
			context,
		});
		expect(report.rows).toHaveLength(2);
		expect(report.totals.totalMinutes).toBe(60);
		expect(report.exportableRowCount).toBe(1);
		expect(report.excludedRowCount).toBe(1);
		const download = await call(exportAccessibleReportCsvProcedure, input, {
			context,
		});
		expect(download.exportedRowCount).toBe(1);
		expect(download.excludedRowCount).toBe(1);
		expect(download.csv).toContain("Allowed");
		expect(download.csv).not.toContain("View only");
		expect(mocks.load).toHaveBeenNthCalledWith(2, input, "viewer");
		expect(mocks.audit).toHaveBeenCalledOnce();
		expect(context.resHeaders.get("Cache-Control")).toBe(
			"private, no-store",
		);
	});
	it.each([null, "two"])(
		"rejects an absent or different active organization (%s)",
		async (activeOrganizationId) => {
			const opts = {
				context: { ...context, session: { activeOrganizationId } },
			};
			await expect(
				call(accessibleReportProcedure, input, opts),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			await expect(
				call(exportAccessibleReportCsvProcedure, input, opts),
			).rejects.toMatchObject({ code: "FORBIDDEN" });
			expect(mocks.load).not.toHaveBeenCalled();
			expect(mocks.audit).not.toHaveBeenCalled();
		},
	);
	it("requires explicit valid scope and bounded dates, never infers all accessible", async () => {
		for (const replacement of [
			{ scope: undefined },
			{ projectId: undefined },
			{ scope: "all-accessible" },
			{ to: "2027-01-02" },
		]) {
			await expect(
				call(
					accessibleReportProcedure,
					{ ...input, ...replacement } as typeof input,
					{ context },
				),
			).rejects.toMatchObject({ code: "BAD_REQUEST" });
		}
		expect(mocks.load).not.toHaveBeenCalled();
	});
	it("reruns permissions at download time; no stale CSV or cached grant", async () => {
		await call(accessibleReportProcedure, input, { context });
		mocks.load.mockResolvedValue({ status: "ok", rows: [] });
		const result = await call(exportAccessibleReportCsvProcedure, input, {
			context,
		});
		expect(result.exportedRowCount).toBe(0);
		expect(result.csv).not.toContain("Allowed");
	});
	it("fails rather than returning truncated totals or a partial CSV", async () => {
		mocks.load.mockResolvedValue({ status: "too_many_rows", limit: 20000 });
		await expect(
			call(exportAccessibleReportCsvProcedure, input, { context }),
		).rejects.toMatchObject({ code: "BAD_REQUEST" });
		expect(mocks.audit).not.toHaveBeenCalled();
	});
});
