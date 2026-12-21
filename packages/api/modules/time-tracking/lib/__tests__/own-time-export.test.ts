import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	tx: {},
	access: vi.fn(),
	report: vi.fn(),
	audit: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	withTimeTrackingActor: (
		scope: unknown,
		actor: string,
		action: (tx: unknown) => unknown,
		_: undefined,
		level: string,
	) => {
		expect(scope).toMatchObject({ organizationId: "org-a" });
		expect(actor).toBe("member-a");
		expect(level).toBe("RepeatableRead");
		return action(mocks.tx);
	},
	listTimeAccessRows: mocks.access,
	loadOwnTimeExportRows: mocks.report,
}));
vi.mock("../../../../orpc/middleware/project-visibility", () => ({
	PROJECT_NOT_FOUND_MESSAGE: "Project not found",
}));
vi.mock("../report-audit", () => ({ recordTimeReportExport: mocks.audit }));

import { exportOwnTimeCsv } from "../own-time-export";

const input = { organizationId: "org-a", from: "2026-11-01", to: "2026-11-30" };
const userId = "member-a";
function access(role: string | null = "member") {
	return {
		organizationRole: role,
		projects: [
			{ id: "p-readable", ownedByCaller: true, member: null },
			{ id: "p-left", ownedByCaller: false, member: null },
			{
				id: "p-expired",
				ownedByCaller: false,
				member: {
					role: "admin",
					acceptedAt: new Date(0),
					expiresAt: new Date(1),
				},
			},
		],
	};
}
beforeEach(() => {
	vi.resetAllMocks();
	mocks.access.mockResolvedValue(access());
});
describe("own time export", () => {
	it("restricts both axes, uses a safe CSV and leaves out notes and work-item titles", async () => {
		mocks.report.mockResolvedValue({
			status: "ok",
			rows: [
				{
					workDate: "2026-11-01",
					projectName: "=SUM(1)",
					activity: "DEVELOPMENT",
					durationMinutes: 75,
					billable: true,
					description: "not exported",
					storyTitle: "also omitted",
				},
			],
		});
		const file = await exportOwnTimeCsv(input, userId, {});
		expect(mocks.access).toHaveBeenCalledWith(
			{
				organizationId: "org-a",
				userId,
				projects: {
					authoredBetween: { from: input.from, to: input.to },
				},
			},
			mocks.tx,
		);
		expect(mocks.report).toHaveBeenCalledWith(
			{
				...input,
				userId,
				projectIds: ["p-readable"],
			},
			mocks.tx,
		);
		expect(file.filename).toBe("my-time-2026-11-01-to-2026-11-30.csv");
		expect(file.csv).toContain("'=SUM(1)");
		expect(file.csv).toContain(",75,1.25,billable");
		expect(file.csv).not.toMatch(
			/description|not exported|also omitted|work_item_title/,
		);
		expect(mocks.audit).toHaveBeenCalledWith(
			{},
			expect.objectContaining({ ...input, scope: "self", rowCount: 1 }),
		);
	});
	it("refuses a former organization member before loading any time", async () => {
		mocks.access.mockResolvedValue(access(null));
		await expect(exportOwnTimeCsv(input, userId, {})).rejects.toMatchObject(
			{ code: "FORBIDDEN" },
		);
		expect(mocks.report).not.toHaveBeenCalled();
		expect(mocks.audit).not.toHaveBeenCalled();
	});
	it("returns header-only for no readable projects, never an unfiltered report", async () => {
		mocks.access.mockResolvedValue({
			organizationRole: "member",
			projects: [],
		});
		const file = await exportOwnTimeCsv(input, userId, {});
		expect(file.csv.trim().split("\r\n")).toHaveLength(1);
		expect(mocks.report).not.toHaveBeenCalled();
	});
	it("refuses an oversized export without emitting a successful audit", async () => {
		mocks.report.mockResolvedValue({
			status: "too_many_rows",
			limit: 20000,
		});
		await expect(exportOwnTimeCsv(input, userId, {})).rejects.toMatchObject(
			{ code: "BAD_REQUEST" },
		);
		expect(mocks.audit).not.toHaveBeenCalled();
	});
});
