import { createFabricMcpServer } from "@fabricorg/sdk-mcp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildTimeCommand } from "../src/commands/time/index.js";

const client = vi.hoisted(() => vi.fn());
const f = vi.hoisted(() => ({
	saveQuery: vi.fn(),
	exportReportCsv: vi.fn(),
	report: vi.fn(),
	requestAccess: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({
	getClient: client,
}));
vi.mock("../src/lib/context.js", () => ({
	resolveContext: () => ({ slug: "example" }),
}));
beforeEach(() => {
	vi.resetAllMocks();
	client.mockReturnValue({ timeTracking: f });
});
afterEach(() => vi.restoreAllMocks());
it("writes only the exported CSV on stdout and tells the user about view-only entries on stderr", async () => {
	const stdout = vi
		.spyOn(process.stdout, "write")
		.mockImplementation(() => true);
	const stderr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation(() => true);
	f.exportReportCsv.mockResolvedValue({
		csv: "hours\n1",
		exportedRowCount: 1,
		excludedRowCount: 2,
	});
	await buildTimeCommand().parseAsync(
		[
			"report",
			"export",
			"--all-accessible",
			"--from",
			"2026-11-01",
			"--to",
			"2026-11-07",
		],
		{ from: "user" },
	);
	expect(f.exportReportCsv).toHaveBeenCalledWith(
		expect.objectContaining({
			scope: "all-accessible",
			from: "2026-11-01",
			to: "2026-11-07",
			org: "example",
		}),
	);
	expect(stdout).toHaveBeenCalledExactlyOnceWith("hours\n1");
	expect(stderr).toHaveBeenCalledExactlyOnceWith(
		"2 view-only rows not exported.\n",
	);
});
it("offers request and report tools for matching client operations, but never a consent tool", async () => {
	const server = createFabricMcpServer({
		fabric: {
			integrations: { list: async () => [] },
			timeTracking: {
				exportOwnCsv: vi.fn(),
				exportReportCsv: f.exportReportCsv,
				requestAccess: f.requestAccess,
			},
		},
	});
	const tools = (
		server as unknown as {
			_registeredTools: Record<
				string,
				{ handler: (input: object) => Promise<unknown> }
			>;
		}
	)._registeredTools;
	expect(Object.keys(tools)).not.toContain("fabric_approve_time_access");
	f.requestAccess.mockResolvedValue({ id: "requested" });
	await tools.fabric_request_time_access.handler({
		ownerId: "owner",
		projectId: "p",
	});
	expect(f.requestAccess).toHaveBeenCalledWith({
		ownerId: "owner",
		projectId: "p",
	});
	f.exportReportCsv.mockResolvedValue({ csv: "date\n", excludedRowCount: 5 });
	expect(
		await tools.fabric_export_time_report.handler({
			scope: "all-accessible",
			from: "2026-11-01",
			to: "2026-11-07",
		}),
	).toMatchObject({
		content: [{ text: expect.stringContaining('"excludedRowCount":5') }],
	});
});

it("reports startup failures to stderr without contaminating report output", async () => {
	client.mockImplementationOnce(() => {
		throw new Error("Configuration unavailable");
	});
	const stdout = vi
		.spyOn(process.stdout, "write")
		.mockImplementation(() => true);
	const stderr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new Error(`Exit ${code}`);
	});
	await expect(
		buildTimeCommand().parseAsync(["queries", "list"], { from: "user" }),
	).rejects.toThrow("Exit 1");
	expect(stderr).toHaveBeenCalledExactlyOnceWith(
		"✗ Configuration unavailable\n",
	);
	expect(stdout).not.toHaveBeenCalled();
});

it("saves one person or work item per filter, but keeps report filters multi-select", async () => {
	const command = buildTimeCommand();
	const save = command.commands
		.find((c) => c.name() === "queries")
		?.commands.find((c) => c.name() === "save");
	const run = command.commands
		.find((c) => c.name() === "report")
		?.commands.find((c) => c.name() === "run");
	for (const option of ["--person", "--work-item"]) {
		expect(save?.options.find((o) => o.long === option)?.variadic).not.toBe(
			true,
		);
		expect(run?.options.find((o) => o.long === option)?.variadic).toBe(
			true,
		);
	}
	vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	f.saveQuery.mockResolvedValue({ id: "r" });
	await command.parseAsync(
		[
			"queries",
			"save",
			"Review",
			"--scope",
			"project",
			"--project",
			"p1",
			"--from",
			"2026-11-01",
			"--to",
			"2026-11-01",
			"--person",
			"u1",
			"--work-item",
			"s1",
		],
		{ from: "user" },
	);
	expect(f.saveQuery).toHaveBeenCalledWith(
		expect.objectContaining({
			filters: expect.objectContaining({
				userIds: ["u1"],
				storyIds: ["s1"],
			}),
		}),
	);
});
