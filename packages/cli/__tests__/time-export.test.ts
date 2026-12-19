import { createFabricMcpServer } from "@fabricorg/sdk-mcp";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildTimeCommand } from "../src/commands/time/index.js";

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("../src/lib/client.js", () => ({
	getClient: () => ({ timeTracking: { exportOwnCsv: run } }),
}));
vi.mock("../src/lib/context.js", () => ({
	resolveContext: () => ({ slug: "example" }),
}));

const inputs = { from: "2026-11-01", to: "2026-11-30", org: "example" };
const file = { filename: "my-time.csv", csv: "work_date\r\n" };
beforeEach(() => {
	run.mockReset().mockResolvedValue(file);
});
afterEach(() => {
	vi.restoreAllMocks();
});

it("writes only the returned CSV to stdout", async () => {
	const output = vi
		.spyOn(process.stdout, "write")
		.mockImplementation(() => true);
	await buildTimeCommand().parseAsync(
		[
			"export",
			"--from",
			inputs.from,
			"--to",
			inputs.to,
			"--org",
			inputs.org,
		],
		{ from: "user" },
	);
	expect(run).toHaveBeenCalledWith(inputs);
	expect(output).toHaveBeenCalledExactlyOnceWith(file.csv);
});

it("registers the MCP tool only for an SDK that supports the operation", async () => {
	const create = (supported: boolean) => {
		const server = createFabricMcpServer({
			fabric: {
				integrations: { list: async () => [] },
				...(supported ? { timeTracking: { exportOwnCsv: run } } : {}),
			},
		});
		return (
			server as unknown as {
				_registeredTools: Record<
					string,
					{
						handler: (
							args: typeof inputs,
						) => Promise<{ structuredContent: typeof file }>;
					}
				>;
			}
		)._registeredTools;
	};
	expect(create(false)).not.toHaveProperty("fabric_export_my_time");
	const tool = create(true).fabric_export_my_time;
	expect(await tool.handler(inputs)).toMatchObject({
		structuredContent: file,
	});
	expect(run).toHaveBeenCalledWith(inputs);
});
