import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
	LoopNeedsHumanNotice,
	LoopPlanApprovalCard,
	LoopUnreachableNotice,
} from "../LoopPlanApprovalCard";

const f = vi.hoisted(() => ({ decide: vi.fn() }));
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { codingRuns: { decideLoopCheckpoint: f.decide } },
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const loop = {
	checkpoint: { id: "cp-1", stage: "plan", since: "2026-12-08T10:00:00Z" },
	risk: "medium",
	fileScope: ["src/report/export.ts"],
	criteria: [{ id: "AC-1", text: "Rows match the table" }],
	parts: [
		{ title: "Add the CSV writer", criteria: ["Rows match the table"] },
	],
	part: 0,
	unreachable: false,
};
const run = (overrides: Record<string, unknown> = {}) => ({
	id: "run-1",
	status: "AWAITING_APPROVAL",
	providerMetadata: { executionRuntime: "fabric-loop", loop },
	events: [],
	...overrides,
});

function renderCard(view = run()) {
	return render(
		<QueryClientProvider client={new QueryClient()}>
			<LoopPlanApprovalCard run={view} />
		</QueryClientProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	f.decide.mockResolvedValue({ decisionId: "x", state: "queued" });
});

it("shows the plan and approves it for the current checkpoint", async () => {
	renderCard();
	expect(screen.getByText("Add the CSV writer")).toBeTruthy();
	expect(screen.getByText("src/report/export.ts")).toBeTruthy();
	expect(screen.getByText("Risk: medium")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: /approve plan/i }));
	await waitFor(() => expect(f.decide).toHaveBeenCalledTimes(1));
	expect(f.decide.mock.calls[0]?.[0]).toMatchObject({
		id: "run-1",
		checkpointId: "cp-1",
		decision: "approve",
		note: undefined,
	});
});

it("asks for changes with a note, and keeps the answer's id on a retry", async () => {
	f.decide.mockRejectedValueOnce(new Error("Try again."));
	renderCard();
	fireEvent.click(screen.getByRole("button", { name: /ask for changes/i }));
	const send = screen.getByRole("button", { name: /send changes/i });
	expect((send as HTMLButtonElement).disabled).toBe(true);
	fireEvent.change(screen.getByLabelText(/what should change/i), {
		target: { value: "Keep the old endpoint." },
	});
	fireEvent.click(send);
	await waitFor(() => expect(f.decide).toHaveBeenCalledTimes(1));
	fireEvent.click(screen.getByRole("button", { name: /send changes/i }));
	await waitFor(() => expect(f.decide).toHaveBeenCalledTimes(2));
	const [first, second] = f.decide.mock.calls.map((call) => call[0]);
	expect(first).toMatchObject({
		decision: "revise",
		note: "Keep the old endpoint.",
	});
	expect(second.decisionId).toBe(first.decisionId);
});

it("offers no buttons once an answer is on its way", () => {
	renderCard(
		run({
			events: [
				{
					eventType: "loop_decision",
					payloadJson: {
						state: "queued",
						checkpoint: "cp-1",
						decision: "approve",
						createdAt: new Date().toISOString(),
					},
				},
			],
		}),
	);
	expect(screen.queryByRole("button", { name: /approve plan/i })).toBeNull();
	expect(screen.getByText(/sending it to the Loop/i)).toBeTruthy();
});

it.each([
	["older than 15 minutes", new Date(Date.now() - 16 * 60_000).toISOString()],
	["with no readable time", "not a date"],
])(
	"treats a queued answer %s as expired and offers the buttons again",
	(_name, createdAt) => {
		renderCard(
			run({
				events: [
					{
						eventType: "loop_decision",
						payloadJson: {
							state: "queued",
							checkpoint: "cp-1",
							decision: "approve",
							createdAt,
						},
					},
				],
			}),
		);
		expect(screen.getByText(/wasn't sent in time/i)).toBeTruthy();
		expect(
			screen.getByRole("button", { name: /approve plan/i }),
		).toBeTruthy();
	},
);

it("shows a single-part plan's criteria", () => {
	renderCard(
		run({
			providerMetadata: {
				loop: {
					...loop,
					parts: [],
					criteria: [{ id: "c1", text: "Rows match the table" }],
				},
			},
		}),
	);
	expect(screen.getByText("Rows match the table")).toBeTruthy();
});

it("asks before rejecting the plan", async () => {
	renderCard();
	fireEvent.click(screen.getByRole("button", { name: /^reject$/i }));
	expect(f.decide).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: /back/i }));
	expect(screen.getByRole("button", { name: /approve plan/i })).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: /^reject$/i }));
	fireEvent.click(screen.getByRole("button", { name: /reject plan/i }));
	await waitFor(() => expect(f.decide).toHaveBeenCalledTimes(1));
	expect(f.decide.mock.calls[0]?.[0]).toMatchObject({ decision: "reject" });
});

it("lists what the Loop couldn't meet while it needs a person", () => {
	const { container, rerender } = render(
		<LoopNeedsHumanNotice run={run()} />,
	);
	expect(container.textContent).toBe("");
	rerender(
		<LoopNeedsHumanNotice
			run={run({
				status: "AWAITING_REVIEW",
				providerMetadata: {
					loop: {
						...loop,
						state: "needs_human",
						unmet: ["Rows match the table"],
					},
				},
			})}
		/>,
	);
	expect(screen.getByText(/needs a person/i)).toBeTruthy();
	expect(screen.getByText("Rows match the table")).toBeTruthy();
});

it("offers the buttons again after a refused answer, saying why", () => {
	renderCard(
		run({
			events: [
				{
					eventType: "loop_decision",
					payloadJson: {
						state: "refused",
						checkpoint: "cp-1",
						decision: "approve",
						reason: "The Loop refused the token.",
						createdAt: "2026-12-08T10:01:00Z",
					},
				},
			],
		}),
	);
	expect(screen.getByText(/The Loop refused the token/)).toBeTruthy();
	expect(screen.getByRole("button", { name: /approve plan/i })).toBeTruthy();
});

it("shows the plan without buttons once the run has moved on", () => {
	renderCard(run({ status: "RUNNING" }));
	expect(screen.getByText("Add the CSV writer")).toBeTruthy();
	expect(screen.queryByRole("button", { name: /approve plan/i })).toBeNull();
});

it("speaks of the plan in the past once the run has finished", () => {
	const { rerender } = renderCard(run({ status: "RUNNING" }));
	expect(screen.getByText("What the Fabric Loop is building.")).toBeTruthy();
	for (const status of ["COMPLETED", "FAILED", "CANCELLED"]) {
		rerender(
			<QueryClientProvider client={new QueryClient()}>
				<LoopPlanApprovalCard run={run({ status })} />
			</QueryClientProvider>,
		);
		expect(screen.getByText("What the Fabric Loop planned.")).toBeTruthy();
		expect(
			screen.queryByText("What the Fabric Loop is building."),
		).toBeNull();
	}
});

it("says when the Loop server can't be reached", () => {
	const { container, rerender } = render(
		<LoopUnreachableNotice run={run()} />,
	);
	expect(container.textContent).toBe("");
	rerender(
		<LoopUnreachableNotice
			run={run({
				providerMetadata: { loop: { ...loop, unreachable: true } },
			})}
		/>,
	);
	expect(
		screen.getByText(/can't reach this run's Loop server/i),
	).toBeTruthy();
});

it("shows command, directory, timeout and judgement-only criteria before approval", () => {
	renderCard(
		run({
			providerMetadata: {
				loop: {
					...loop,
					criteria: [
						{
							id: "AC-1",
							text: "Exports",
							checks: [
								{
									command: "bun test report",
									cwd: "app",
									timeoutSeconds: 30,
								},
							],
						},
						{ id: "AC-2", text: "Readable" },
					],
				},
			},
		}),
	);
	expect(screen.getByText("bun test report")).toBeTruthy();
	expect(screen.getByText("app")).toBeTruthy();
	expect(screen.getByText(/Timeout 30s/)).toBeTruthy();
	expect(screen.getByText("Reviewer judgement only")).toBeTruthy();
});

it("allows the original checkpoint contract only on explicitly identified legacy runs", () => {
	renderCard(
		run({
			legacyLoopPlan: true,
			providerMetadata: { loop: { ...loop, criteria: [] } },
		}),
	);
	expect(
		(
			screen.getByRole("button", {
				name: /approve plan/i,
			}) as HTMLButtonElement
		).disabled,
	).toBe(false);
});
it("prevents approval when the server plan could not be read", () => {
	renderCard(run({ providerMetadata: { loop: { ...loop, criteria: [] } } }));
	expect(
		(
			screen.getByRole("button", {
				name: /approve plan/i,
			}) as HTMLButtonElement
		).disabled,
	).toBe(true);
	expect(screen.getByText(/could not read the plan/)).toBeTruthy();
});

it("shows a fallback switch on a delegated item", () => {
	renderCard(
		run({
			providerMetadata: {
				loop: { ...loop, recovery: { fallback: true } },
			},
		}),
	);
	expect(screen.getByText(/fallback connection/)).toBeTruthy();
});
