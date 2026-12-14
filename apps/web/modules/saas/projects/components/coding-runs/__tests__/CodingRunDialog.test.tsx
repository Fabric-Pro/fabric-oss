import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { CodingRunDialog } from "../CodingRunDialog";

const f = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { codingRuns: { get: f.get, cancel: vi.fn() } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../CodingRunTimeline", () => ({ CodingRunTimeline: () => null }));

function renderDialog(
	onExpand?: (storyId: string, runId: string) => void,
	open = true,
	codingRunId = "run-1",
	client = new QueryClient(),
) {
	return render(
		<QueryClientProvider client={client}>
			<CodingRunDialog
				open={open}
				onExpand={onExpand}
				onOpenChange={() => {}}
				codingRunId={codingRunId}
				featureTitle="Add slugify"
			/>
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
});

it("describes a Loop run as the Fabric Loop's work, not a Fabric Agents session", async () => {
	f.get.mockResolvedValue({
		id: "run-1",
		provider: "LOOP",
		status: "RUNNING",
	});
	renderDialog();
	await waitFor(() =>
		expect(screen.getByText(/Follow the Fabric Loop's work/)).toBeTruthy(),
	);
	expect(screen.queryByText(/Resolve native approvals/)).toBeNull();
	expect(screen.queryByText("Fabric Agents Session")).toBeNull();
});

it("keeps the Fabric Agents wording for other runs", async () => {
	f.get.mockResolvedValue({
		id: "run-1",
		provider: "BACKGROUND_AGENTS",
		status: "RUNNING",
	});
	renderDialog();
	await waitFor(() => expect(f.get).toHaveBeenCalled());
	expect(screen.getByText(/Resolve native approvals/)).toBeTruthy();
	expect(screen.getByText("Fabric Agents Session")).toBeTruthy();
});

it("does not request a run when closed", () => {
	renderDialog(undefined, false);
	expect(f.get).not.toHaveBeenCalled();
});

it("expands the visible Loop session with its own story and run ids", async () => {
	const expand = vi.fn();
	f.get.mockResolvedValue({
		provider: "LOOP",
		id: "run-1",
		storyId: "story-1",
	});
	renderDialog(expand);
	fireEvent.click(
		await screen.findByRole("button", { name: "Open workbench" }),
	);
	expect(expand).toHaveBeenCalledWith("story-1", "run-1");
});
it("keeps private sessions out of the workbench", async () => {
	f.get.mockResolvedValue({
		provider: "LOOP",
		id: "run-1",
		storyId: "story-1",
		providerMetadata: { privateSession: true },
	});
	renderDialog(vi.fn());
	await screen.findByText("Fabric Loop");
	expect(screen.queryByRole("button", { name: "Open workbench" })).toBeNull();
});

it("skips empty ids even when opened", () => {
	renderDialog(vi.fn(), true, "");
	expect(f.get).not.toHaveBeenCalled();
});
it.each([
	{ provider: "LOOP" },
	{ provider: "BACKGROUND_AGENTS", storyId: "story" },
])("has no entry for an unsupported session %#", async (data) => {
	f.get.mockResolvedValue({ id: "run-1", ...data });
	renderDialog(vi.fn());
	await waitFor(() => expect(f.get).toHaveBeenCalled());
	expect(screen.queryByRole("button", { name: "Open workbench" })).toBeNull();
});
it("withdraws the entry after access is revoked", async () => {
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
	f.get.mockResolvedValueOnce({
		id: "run-1",
		provider: "LOOP",
		storyId: "story",
	});
	renderDialog(vi.fn(), true, "run-1", client);
	await screen.findByRole("button", { name: "Open workbench" });
	f.get.mockRejectedValueOnce(new Error("unavailable"));
	await client.invalidateQueries({ queryKey: ["codingRun"] });
	await waitFor(() =>
		expect(
			screen.queryByRole("button", { name: "Open workbench" }),
		).toBeNull(),
	);
});
