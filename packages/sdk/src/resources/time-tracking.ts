import { TimeReportOperations } from "./time-reports.js";

export class TimeTrackingResource extends TimeReportOperations {
	/** Work dates are inclusive. An export covers at most 31 days in one organization. */
	exportOwnCsv(input: {
		from: string;
		to: string;
		org?: string;
	}): Promise<{ filename: string; csv: string }> {
		const params = new URLSearchParams({ from: input.from, to: input.to });
		if (input.org) {
			params.set("org", input.org);
		}
		return this.http.get(`/time-tracking/entries/csv?${params}`);
	}
}
