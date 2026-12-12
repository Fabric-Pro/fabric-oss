import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { LoopReadinessPanel } from "../LoopReadinessPanel";

const f = vi.hoisted(() => ({ readiness: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { codingRuns: { remoteServers: { readiness: f.readiness } } },
}));

function renderPanel(
	props: Partial<Parameters<typeof LoopReadinessPanel>[0]> = {},
) {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<LoopReadinessPanel
				projectId="example-project"
				serverId="example-loop"
				{...props}
			/>
		</QueryClientProvider>,
	);
}

beforeEach(() => vi.clearAllMocks());

it("reads nothing until Check, then shows what needs attention with each fix", async () => {
	f.readiness.mockResolvedValue({
		available: true,
		ready: false,
		checks: [
			{
				id: "enabled",
				status: "error",
				title: "Loop",
				detail: "Off in this workspace",
				fix: "fabric-cli loop on",
			},
			{
				id: "agents:builder",
				status: "warning",
				title: "Builder",
				detail: "only its fallback agent can run",
			},
			{ id: "sandbox", status: "ok", title: "Sandbox", detail: "bwrap" },
		],
	});
	renderPanel({ repo: "acme/app" });
	expect(screen.getByText("Readiness not checked yet")).toBeTruthy();
	expect(f.readiness).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: /Check/ }));
	expect(await screen.findByText("Needs attention (1)")).toBeTruthy();
	expect(f.readiness).toHaveBeenCalledWith(
		expect.objectContaining({ id: "example-loop", repo: "acme/app" }),
	);
	expect(screen.getByText("fabric-cli loop on")).toBeTruthy();
	expect(screen.getByText(/only its fallback agent can run/)).toBeTruthy();
	expect(screen.queryByText(/bwrap/)).toBeNull();
});

it("reads at once when asked to, and says Ready, an older server, or a read that failed after connecting", async () => {
	f.readiness.mockResolvedValueOnce({
		available: true,
		ready: true,
		checks: [],
	});
	const ready = renderPanel({ auto: true });
	expect(await screen.findByText("Ready")).toBeTruthy();
	ready.unmount();
	f.readiness.mockResolvedValueOnce({ available: false });
	const older = renderPanel({ auto: true });
	expect(await screen.findByText(/an older version/)).toBeTruthy();
	older.unmount();
	f.readiness.mockRejectedValueOnce(new Error("relay timed out"));
	renderPanel({ auto: true, afterConnect: true });
	expect(
		await screen.findByText("Connected; press Check to see readiness"),
	).toBeTruthy();
});

it("says a failed Check, never the earlier Ready it can no longer stand behind", async () => {
	f.readiness.mockResolvedValueOnce({
		available: true,
		ready: true,
		checks: [],
	});
	renderPanel({ auto: true });
	expect(await screen.findByText("Ready")).toBeTruthy();
	f.readiness.mockRejectedValueOnce(
		new Error("The server refused Fabric's token: reconnect the server."),
	);
	fireEvent.click(screen.getByRole("button", { name: /Check/ }));
	expect(
		await screen.findByText(
			"The server refused Fabric's token: reconnect the server.",
		),
	).toBeTruthy();
	expect(screen.queryByText("Ready")).toBeNull();
});

it("says why a Check failed after a read on connecting failed, never 'press Check' again", async () => {
	f.readiness.mockRejectedValue(
		new Error(
			"This server's token may not use acme/app: pair the server again with it.",
		),
	);
	renderPanel({ auto: true, afterConnect: true, repo: "acme/app" });
	expect(
		await screen.findByText("Connected; press Check to see readiness"),
	).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: /Check/ }));
	expect(
		await screen.findByText(
			"This server's token may not use acme/app: pair the server again with it.",
		),
	).toBeTruthy();
});
