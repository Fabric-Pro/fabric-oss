import { ORPCError } from "@orpc/server";
import {
	listTimeAccessRows,
	loadOwnTimeExportRows,
	withTimeTrackingActor,
} from "@repo/database";
import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";
import { buildCsv } from "@repo/utils/csv";
import {
	formatDecimalHours,
	TIME_ACTIVITY_LABELS,
} from "@repo/utils/time-tracking";
import type {
	AuditRequestContext,
	RecordAuditFromRequestInput,
} from "../../../lib/audit";
import { projectsWithPermission } from "./project-access";
import { recordTimeReportExport } from "./report-audit";
import { timeReportLimitError } from "./report-input";

export async function exportOwnTimeCsv(
	input: { organizationId: string; from: string; to: string },
	userId: string,
	request: AuditRequestContext,
	actor?: RecordAuditFromRequestInput["actor"],
) {
	const { organizationId, from, to } = input;
	const result = await withTimeTrackingActor(
		input,
		userId,
		async (tx) => {
			const access = await listTimeAccessRows(
				{
					organizationId,
					userId,
					projects: { authoredBetween: { from, to } },
				},
				tx,
			);
			if (
				!hasPermission(
					resolveOrgPermissions(access.organizationRole),
					Permissions.PROJECT_READ,
				)
			) {
				throw new ORPCError("FORBIDDEN");
			}
			const projectIds = projectsWithPermission(
				access,
				Permissions.PROJECT_READ,
				new Date(),
			).map((p) => p.id);
			return projectIds.length === 0
				? { status: "ok" as const, rows: [] }
				: await loadOwnTimeExportRows(
						{
							organizationId,
							userId,
							projectIds,
							from,
							to,
						},
						tx,
					);
		},
		undefined,
		"RepeatableRead",
	);
	if (result.status === "too_many_rows") {
		throw timeReportLimitError(result.limit);
	}
	const { rows } = result;
	// This is a timesheet, not an export of free-form notes or work-item titles.
	const csv = buildCsv(
		[
			"work_date",
			"project",
			"activity",
			"duration_minutes",
			"duration_hours",
			"billable",
		],
		rows.map((row) => [
			row.workDate,
			row.projectName,
			TIME_ACTIVITY_LABELS[row.activity],
			row.durationMinutes,
			formatDecimalHours(row.durationMinutes),
			row.billable ? "billable" : "non-billable",
		]),
	);
	recordTimeReportExport(request, {
		scope: "self",
		organizationId,
		from,
		to,
		filters: {},
		rowCount: rows.length,
		actor,
	});
	return { filename: `my-time-${from}-to-${to}.csv`, csv };
}
