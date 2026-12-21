import type { FabricHttpClient } from "../client.js";

export interface TimeReportFilters {
	from: string;
	to: string;
	activity?:
		| "PLANNING_REQUIREMENTS"
		| "DESIGN_UX"
		| "DEVELOPMENT"
		| "CODE_REVIEW"
		| "TESTING"
		| "MEETINGS_COLLABORATION"
		| "OTHER";
	billingModel?: "FIXED_BID" | "TIME_AND_MATERIALS";
	billable?: boolean;
	userIds?: string[];
	storyIds?: string[];
}
export type TimeReportSelection = TimeReportFilters &
	(
		| { scope: "project"; projectId: string }
		| { scope: "all-accessible"; projectId?: never }
	);
type SavedFilters = TimeReportFilters & {
	scope: "project" | "all-accessible" | "mine";
	person?: "me";
};
type Minutes = {
	billableMinutes: number;
	nonBillableMinutes: number;
	totalMinutes: number;
	peopleCount: number;
};
type ReportRow = {
	id: string;
	workDate: string;
	timezone: string;
	projectId: string;
	projectName: string;
	billingModel: NonNullable<TimeReportFilters["billingModel"]>;
	userId: string | null;
	userName: string;
	activity: NonNullable<TimeReportFilters["activity"]>;
	billable: boolean;
	durationMinutes: number;
	description: string | null;
	storyId: string | null;
	storyIdentifier: string | null;
	storyTitle: string | null;
	startAt: string | null;
	stopAt: string | null;
};
type Saved = {
	id: string;
	name: string;
	visibility: "private" | "project";
	projectId: string | null;
	filters: SavedFilters;
	isFavorite: boolean;
	isMine: boolean;
};
type RequestRow = {
	id: string;
	ownerId: string;
	viewerId: string;
	ownerName: string;
	viewerName: string;
	status: "pending" | "approved" | "inactive";
	fromDate: string | null;
	allowExport: boolean;
};
type Identifier = { id: string };
type Target = { projectId: string };
type Org = { org?: string };
export class TimeReportOperations {
	constructor(protected readonly http: FabricHttpClient) {}
	private invoke<T>(path: string, input: object & Org): Promise<T> {
		const { org, ...body } = input;
		const query = org ? `?${new URLSearchParams({ org })}` : "";
		return this.http.post<T>(`/time-tracking/${path}${query}`, body, {
			retry: { maxRetries: 0 },
		});
	}
	runReport(input: TimeReportSelection & Org) {
		return this.invoke<{
			rows: ReportRow[];
			projects: (Minutes &
				Pick<
					ReportRow,
					"projectId" | "projectName" | "billingModel"
				>)[];
			totals: Minutes;
			exportableRowCount: number;
			excludedRowCount: number;
		}>("reports/run", input);
	}
	exportReportCsv(input: TimeReportSelection & Org) {
		return this.invoke<{
			csv: string;
			filename: string;
			exportedRowCount: number;
			excludedRowCount: number;
		}>("reports/export", input);
	}
	listQueries(input: { projectId?: string; cursor?: string } & Org = {}) {
		return this.invoke<{ queries: Saved[]; nextCursor: string | null }>(
			"queries/list",
			input,
		);
	}
	saveQuery(
		input: {
			name: string;
			visibility: "private" | "project";
			projectId?: string;
			filters: SavedFilters;
		} & Org,
	) {
		return this.invoke<Identifier>("queries/save", input);
	}
	removeQuery(input: Identifier & Org) {
		return this.invoke<Identifier>("queries/remove", input);
	}
	favoriteQuery(input: Identifier & { favorite: boolean } & Org) {
		return this.invoke<Identifier>("queries/favorite", input);
	}
	listAccess(input: Target & { cursor?: string } & Org) {
		return this.invoke<{
			requests: RequestRow[];
			actorId: string;
			nextCursor: string | null;
		}>("access/list", input);
	}
	findPeople(input: Target & { cursor?: string; search?: string } & Org) {
		return this.invoke<{
			people: { id: string; name: string }[];
			nextCursor: string | null;
		}>("access/people", input);
	}
	requestAccess(input: Target & { ownerId: string } & Org) {
		return this.invoke<Identifier>("access/request", input);
	}
	revokeAccess(input: Target & Identifier & Org) {
		return this.invoke<Identifier>("access/revoke", input);
	}
}
