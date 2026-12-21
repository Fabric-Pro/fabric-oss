import {
	loadAccessibleTimeReportRows,
	summarizeTimeReport,
} from "@repo/database";
import { z } from "zod";
import type {
	AuditRequestContext,
	RecordAuditFromRequestInput,
} from "../../../lib/audit";
import { recordTimeReportExport } from "./report-audit";
import { buildTimeReportCsv, timeReportFilename } from "./report-csv";
import {
	organizationReportFiltersObject,
	projectReportFiltersObject,
	REPORT_RANGE_ERROR,
	reportRangeWithinCap,
	serializeTimeReport,
	timeReportLimitError,
} from "./report-input";

const query = organizationReportFiltersObject
	.omit({ projectIds: true })
	.extend({
		storyIds: projectReportFiltersObject.shape.storyIds,
	});
export const accessibleTimeReportInputSchema = z
	.discriminatedUnion("scope", [
		query
			.extend({
				scope: z.literal("project"),
				projectId: projectReportFiltersObject.shape.projectId,
			})
			.strict(),
		query.extend({ scope: z.literal("all-accessible") }).strict(),
	])
	.refine(reportRangeWithinCap, REPORT_RANGE_ERROR);

type Input = z.infer<typeof accessibleTimeReportInputSchema>;

async function queryRows(input: Input, userId: string) {
	const result = await loadAccessibleTimeReportRows(input, userId);
	if (result.status === "too_many_rows") {
		throw timeReportLimitError(result.limit);
	}
	return result.rows;
}

export async function readAccessibleTimeReport(input: Input, userId: string) {
	const rows = await queryRows(input, userId);
	const exportableRowCount = rows.reduce(
		(count, row) => count + Number(row.canExport),
		0,
	);
	return {
		...serializeTimeReport(summarizeTimeReport(rows)),
		exportableRowCount,
		excludedRowCount: rows.length - exportableRowCount,
	};
}

export async function exportAccessibleTimeReport(
	input: Input,
	userId: string,
	request: AuditRequestContext,
	actor?: RecordAuditFromRequestInput["actor"],
) {
	const visible = await queryRows(input, userId);
	const rows = visible.filter((row) => row.canExport);
	const result = {
		filename: timeReportFilename({
			from: input.from,
			to: input.to,
			projectName:
				input.scope === "project" ? rows[0]?.projectName : undefined,
		}),
		csv: buildTimeReportCsv({ rows }),
		exportedRowCount: rows.length,
		excludedRowCount: visible.length - rows.length,
	};
	recordTimeReportExport(request, {
		organizationId: input.organizationId,
		scope: "accessible",
		projectId:
			input.scope === "project" ? visible[0]?.projectId : undefined,
		from: input.from,
		to: input.to,
		filters: {},
		rowCount: rows.length,
		actor,
	});
	return result;
}
