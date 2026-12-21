import { ORPCError } from "@orpc/server";
import { z } from "zod";
import {
	Permissions,
	requireInputOrgPermission,
	tenantProtectedProcedure,
} from "../../../orpc/procedures";
import { exportOwnTimeCsv } from "../lib/own-time-export";
import { listTimeEntriesInputSchema } from "../lib/own-time-range";

export const exportOwnTimeCsvProcedure = tenantProtectedProcedure
	.use(
		requireInputOrgPermission(Permissions.PROJECT_READ, {
			requireOrganization: true,
		}),
	)
	.route({
		method: "GET",
		path: "/time-tracking/entries/csv",
		tags: ["Time tracking"],
		summary:
			"Export your time on readable projects for up to 31 work dates",
	})
	.input(listTimeEntriesInputSchema)
	.output(z.object({ filename: z.string(), csv: z.string() }))
	.handler(({ input, context }) => {
		context.resHeaders?.set("Cache-Control", "private, no-store");
		if (input.organizationId !== context.session.activeOrganizationId) {
			throw new ORPCError("FORBIDDEN", {
				message: "Select this organization before exporting time.",
			});
		}
		return exportOwnTimeCsv(input, context.user.id, context);
	});
