import { Command } from "commander";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerDashboardCommands } from "../src/commands/context/dashboard.js";
import { printError, printOutput } from "../src/lib/output.js";

const m = vi.hoisted(() => ({
	dashboardStatus: vi.fn(),
	dashboardDraft: vi.fn(),
	client: vi.fn(),
}));
vi.mock("../src/lib/client.js", () => ({ getClient: m.client }));
vi.mock("../src/lib/output.js", () => ({
	printError: vi.fn(),
	printOutput: vi.fn(),
}));
async function run(...args: string[]) {
	const command = new Command("context");
	command.exitOverride().configureOutput({ writeErr: () => {} });
	registerDashboardCommands(command);
	await command.parseAsync(["dashboard", ...args], { from: "user" });
}
beforeEach(() => {
	vi.resetAllMocks();
	m.client.mockReturnValue({ withoutContext: () => ({ contexts: m }) });
});
describe("fabric context dashboard", () => {
	it.each(["report", "requirements"])(
		"selects a private %s using --kind",
		async (kind) => {
			m.dashboardDraft.mockResolvedValue({ status: "reconnect" });
			await run("draft", "--project", "example-project", "--kind", kind);
			expect(m.dashboardDraft).toHaveBeenCalledWith("example-project", {
				org: undefined,
				kind,
			});
			expect(printOutput).toHaveBeenCalledWith(
				{ status: "reconnect" },
				{ format: "json" },
			);
		},
	);
	it("rejects invalid draft kinds before selecting a client", async () => {
		await expect(
			run("draft", "--project", "example-project", "--kind", "export"),
		).rejects.toMatchObject({ code: "commander.invalidArgument" });
		expect(m.client).not.toHaveBeenCalled();
	});
	it.each(["status", "draft"] as const)(
		"prints %s for the explicitly selected project",
		async (name) => {
			m.dashboardStatus.mockResolvedValue({ status: "available" });
			m.dashboardDraft.mockResolvedValue({ status: "reconnect" });
			await run(
				name,
				"--project",
				"example-project",
				"--org",
				"example-org",
			);
			expect(m.client).toHaveBeenCalledWith({
				project: "example-project",
				timeoutMs: 45_000,
			});
			expect(
				name === "status" ? m.dashboardStatus : m.dashboardDraft,
			).toHaveBeenCalledWith("example-project", { org: "example-org" });
			expect(printOutput).toHaveBeenCalledWith(
				expect.objectContaining({ status: expect.any(String) }),
				{ format: "json" },
			);
		},
	);
	it("surfaces a sign-in refusal without printing a draft", async () => {
		m.dashboardDraft.mockRejectedValue(
			new Error("Sign in for this project."),
		);
		await run("draft", "--project", "example-project");
		expect(printError).toHaveBeenCalledWith("Sign in for this project.", 1);
		expect(printOutput).not.toHaveBeenCalled();
	});
});
