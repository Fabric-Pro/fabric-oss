import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { CodingRunDialog } from "../CodingRunDialog";

const f = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { codingRuns: { get: f.get, cancel: vi.fn() } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../CodingRunTimeline", () => ({ CodingRunTimeline: () => null }));

function renderDialog() {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<CodingRunDialog
				open
				onOpenChange={() => {}}
				codingRunId="run-1"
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
