import { db, type Prisma } from "../../client";
import { MAX_TIME_REPORT_ROWS } from "./time-report";
import { workDateFromDb, workDateToDb } from "./work-date";

/** Notes, work-item snapshots and other people's entries never leave the database for this export. */
export async function loadOwnTimeExportRows(
	input: {
		organizationId: string;
		userId: string;
		projectIds: readonly string[];
		from: string;
		to: string;
	},
	client: Pick<Prisma.TransactionClient, "timeEntry"> = db,
) {
	const rows = await client.timeEntry.findMany({
		where: {
			organizationId: input.organizationId,
			userId: input.userId,
			projectId: { in: [...input.projectIds] },
			project: { organizationId: input.organizationId, deletedAt: null },
			workDate: {
				gte: workDateToDb(input.from),
				lte: workDateToDb(input.to),
			},
		},
		select: {
			workDate: true,
			project: { select: { name: true } },
			activity: true,
			durationMinutes: true,
			billable: true,
		},
		orderBy: [{ workDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
		take: MAX_TIME_REPORT_ROWS + 1,
	});
	if (rows.length > MAX_TIME_REPORT_ROWS) {
		return {
			status: "too_many_rows",
			limit: MAX_TIME_REPORT_ROWS,
		} as const;
	}
	return {
		status: "ok",
		rows: rows.map(({ project, workDate, ...entry }) => ({
			...entry,
			projectName: project.name,
			workDate: workDateFromDb(workDate),
		})),
	} as const;
}
