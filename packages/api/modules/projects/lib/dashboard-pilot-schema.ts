import { z } from "zod";

export const dashboardDraftKindSchema = z.enum([
	"summary",
	"report",
	"requirements",
]);
export type DashboardDraftKind = z.infer<typeof dashboardDraftKindSchema>;
export const dashboardDraftOptionsSchema = z.strictObject({
	kind: dashboardDraftKindSchema.default("summary"),
});
