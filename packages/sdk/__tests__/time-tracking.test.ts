import { expect, it, vi } from "vitest";
import { createFabric } from "../src/index.js";

it("exports the signed-in user's dates and selected organization without an author selector", async () => {
	const file = { filename: "my-time.csv", csv: "work_date\r\n" };
	const fetch = vi.fn<typeof globalThis.fetch>(
		async () =>
			new Response(JSON.stringify({ data: file }), {
				headers: { "Content-Type": "application/json" },
			}),
	);
	const sdk = createFabric({
		apiKey: "example",
		baseUrl: "https://example.test",
		fetch,
	});
	expect(
		await sdk.timeTracking.exportOwnCsv({
			from: "2026-11-01",
			to: "2026-11-30",
			org: "example",
		}),
	).toEqual(file);
	const url = new URL(String(fetch.mock.calls[0][0]));
	expect(url.pathname).toBe("/api/v1/time-tracking/entries/csv");
	expect(Object.fromEntries(url.searchParams)).toEqual({
		from: "2026-11-01",
		to: "2026-11-30",
		org: "example",
	});
});

it("uses server-bound identity on report and access operations", async () => {
	const fetch = vi.fn<typeof globalThis.fetch>(
		async () => new Response(JSON.stringify({ data: { id: "r" } })),
	);
	const time = createFabric({
		baseUrl: "https://example.test",
		apiKey: "example",
		fetch,
	}).timeTracking;
	await time.requestAccess({
		projectId: "project",
		ownerId: "owner",
		org: "selected",
	});
	await time.exportReportCsv({
		scope: "all-accessible",
		from: "2026-11-01",
		to: "2026-11-07",
		org: "selected",
	});
	expect(
		fetch.mock.calls.map(([url, init]) => [
			new URL(String(url)).pathname,
			new URL(String(url)).search,
			JSON.parse(String(init?.body)),
		]),
	).toEqual([
		[
			"/api/v1/time-tracking/access/request",
			"?org=selected",
			{ projectId: "project", ownerId: "owner" },
		],
		[
			"/api/v1/time-tracking/reports/export",
			"?org=selected",
			{ scope: "all-accessible", from: "2026-11-01", to: "2026-11-07" },
		],
	]);
});

it("returns the inactive request status on the existing peer list contract", async () => {
	const request = {
		id: "r1",
		ownerId: "o1",
		viewerId: "v1",
		ownerName: "Owner",
		viewerName: "Viewer",
		status: "inactive" as const,
		fromDate: null,
		allowExport: false,
	} satisfies Awaited<
		ReturnType<
			ReturnType<typeof createFabric>["timeTracking"]["listAccess"]
		>
	>["requests"][number];
	const data = { requests: [request], actorId: "v1", nextCursor: null };
	const fetch = vi.fn<typeof globalThis.fetch>(
		async () => new Response(JSON.stringify({ data })),
	);
	const time = createFabric({
		baseUrl: "https://example.test",
		apiKey: "example",
		fetch,
	}).timeTracking;
	expect(await time.listAccess({ projectId: "p1" })).toEqual(data);
	expect(new URL(String(fetch.mock.calls[0][0])).pathname).toBe(
		"/api/v1/time-tracking/access/list",
	);
});
