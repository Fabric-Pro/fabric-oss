import { ORPCError } from "@orpc/server";
import {
	Permissions,
	requireInputOrgPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import {
	accessibleTimeReportInputSchema,
	exportAccessibleTimeReport,
	readAccessibleTimeReport,
} from "../lib/accessible-report";

const report = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.PROJECT_READ, {
			requireOrganization: true,
		}),
	)
	.input(accessibleTimeReportInputSchema)
	.use(async ({ context, next }, input) => {
		context.resHeaders?.set("Cache-Control", "private, no-store");
		if (input.organizationId !== context.session.activeOrganizationId) {
			throw new ORPCError("FORBIDDEN", {
				message:
					"Select this organization before running a time query.",
			});
		}
		return next();
	});

export const accessibleReportProcedure = report
	.route({
		method: "GET",
		path: "/time-tracking/reports/accessible",
		tags: ["Time tracking"],
		summary: "Run a time query against currently accessible entries",
	})
	.handler(({ input, context }) =>
		readAccessibleTimeReport(input, context.user.id),
	);

export const exportAccessibleReportCsvProcedure = report
	.route({
		method: "GET",
		path: "/time-tracking/reports/accessible/csv",
		tags: ["Time tracking"],
		summary: "Export time query results with current CSV permission",
	})
	.handler(({ input, context }) =>
		exportAccessibleTimeReport(input, context.user.id, context),
	);
