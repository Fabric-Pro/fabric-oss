import { createQueryClient } from "@shared/lib/query-client";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { LoopPlanApprovalCard } from "../LoopPlanApprovalCard";
import { LoopRunHistory } from "../LoopRunHistory";

const get = vi.hoisted(() => vi.fn());
vi.mock("@shared/lib/orpc-client", () => ({
	orpcClient: { codingRuns: { get } },
}));

const run = {
	id: "example-run",
	organizationId: "example-org",
	projectId: "example-project",
	storyId: "example-story",
	provider: "LOOP",
	providerSessionId: "item-1",
	status: "RUNNING",
	providerMetadata: { loop: { state: "reviewing" } },
};
const report = {
	state: "checked",
	changed: [],
	restricted: false,
	references: [],
	missingDecision: false,
};
const changed = {
	...run,
	loopRequirements: {
		...report,
		changed: ["story", "stack", "criteria", "decision"],
		references: [
			{ submitted: "ADR-1.v1", current: "ADR-1.v2", changed: true },
		],
		missingDecision: true,
	},
};
function mount(data = run) {
	const client = createQueryClient();
	const content = (value: typeof data) => (
		<QueryClientProvider client={client}>
			<LoopRunHistory run={value} />
		</QueryClientProvider>
	);
	const result = render(content(data));
	return (value: typeof data) => result.rerender(content(value));
}
beforeEach(() => {
	get.mockReset().mockResolvedValue(changed);
});
it("shows the affected sections for a delivered run and rechecks the original session on demand", async () => {
	mount({ ...run, status: "COMPLETED" });
	expect(
		await screen.findByText("Requirements need review"),
	).toBeInTheDocument();
	for (const s of [
		"Story or open tasks",
		"Acceptance criteria",
		"Technology stack",
		"Selected decisions",
		"ADR-1.v1",
		"ADR-1.v2",
	]) {
		expect(screen.getByText(s)).toBeInTheDocument();
	}
	expect(
		screen.getByText(/missing from the current preview/),
	).toBeInTheDocument();
	expect(get).toHaveBeenCalledWith({
		id: run.id,
		organizationId: run.organizationId,
		requirementCheck: {
			storyId: run.storyId,
			projectId: run.projectId,
			sessionId: run.providerSessionId,
		},
	});
	get.mockResolvedValueOnce({ ...run, loopRequirements: report });
	await userEvent.click(
		screen.getByRole("button", { name: "Recheck requirements" }),
	);
	expect(await screen.findByText(/Requirements match/)).toBeInTheDocument();
	expect(get).toHaveBeenCalledTimes(2);
	expect(screen.queryByText("ADR-1.v1")).toBeNull();
});
it("avoids a comparison before submission and for withheld runs", () => {
	const rerender = mount({ ...run, providerSessionId: "" });
	rerender({
		...run,
		providerMetadata: { ...run.providerMetadata, privateSession: true },
	});
	expect(get).not.toHaveBeenCalled();
	expect(screen.queryByLabelText("Submitted requirements")).toBeNull();
});
it("rechecks on settlement and drops decision versions on a permission change", async () => {
	const rerender = mount();
	await screen.findByText("ADR-1.v1");
	get.mockResolvedValueOnce({
		...run,
		loopRequirements: { ...report, restricted: true },
	});
	rerender({ ...run, status: "COMPLETED" });
	await screen.findByText(/Decision access is required/);
	expect(screen.queryByText("ADR-1.v1")).toBeNull();
	expect(screen.queryByText(/Requirements match/)).toBeNull();
});
it.each([
	{ ...changed, storyId: "another" },
	{ ...changed, providerSessionId: "another" },
	{ ...run, loopRequirements: { state: "unavailable" } },
	run,
])(
	"does not accept a mismatched or unverifiable response %#",
	async (response) => {
		get.mockResolvedValueOnce(response);
		mount();
		await screen.findByText(/Requirements could not be verified/);
		expect(screen.queryByText("ADR-1.v1")).toBeNull();
	},
);
it("hides cached results when disconnected and after a failed recheck", async () => {
	const online = vi
		.spyOn(window.navigator, "onLine", "get")
		.mockReturnValue(true);
	try {
		mount();
		await screen.findByText("ADR-1.v1");
		online.mockReturnValue(false);
		act(() => {
			window.dispatchEvent(new Event("offline"));
		});
		await screen.findByText(/Reconnect to check/);
		expect(screen.queryByText("ADR-1.v1")).toBeNull();
		get.mockRejectedValue(new Error("not visible"));
		online.mockReturnValue(true);
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() =>
			expect(
				screen.getByText(/Requirements could not be verified/),
			).toBeInTheDocument(),
		);
		expect(screen.queryByText("ADR-1.v1")).toBeNull();
	} finally {
		online.mockRestore();
	}
});

it("places the warning once before the plan action regardless of pane order", async () => {
	const approval = {
		...run,
		status: "AWAITING_APPROVAL",
		providerMetadata: {
			loop: {
				checkpoint: { stage: "plan", id: "plan-4" },
				criteria: [{ id: "A", text: "Export data" }],
			},
		},
	};
	render(
		<QueryClientProvider client={createQueryClient()}>
			<LoopPlanApprovalCard run={approval} />
			<LoopRunHistory run={approval} />
		</QueryClientProvider>,
	);
	const warning = await screen.findByText("Requirements need review");
	expect(screen.getAllByLabelText("Submitted requirements")).toHaveLength(1);
	const button = screen.getByRole("button", { name: /approve plan/i });
	expect(
		warning.compareDocumentPosition(button) &
			Node.DOCUMENT_POSITION_FOLLOWING,
	).toBeTruthy();
	expect(get).toHaveBeenCalledTimes(1);
});

it("does not flash a cached match while a quick reconnect is still being verified on a closed run", async () => {
	const online = vi
		.spyOn(window.navigator, "onLine", "get")
		.mockReturnValue(true);
	const delayed = Promise.withResolvers<typeof changed>();
	try {
		mount({ ...run, status: "COMPLETED" });
		await screen.findByText("ADR-1.v1");
		online.mockReturnValue(false);
		act(() => {
			window.dispatchEvent(new Event("offline"));
		});
		await screen.findByText(/Reconnect to check/);
		get.mockImplementation(() => delayed.promise);
		online.mockReturnValue(true);
		act(() => {
			window.dispatchEvent(new Event("online"));
		});
		await waitFor(() => expect(get.mock.calls.length).toBeGreaterThan(1));
		expect(screen.queryByText("ADR-1.v1")).toBeNull();
		delayed.resolve({
			...changed,
			loopRequirements: {
				...changed.loopRequirements,
				references: [],
				changed: [],
				missingDecision: false,
			},
		});
		await screen.findByText(/Requirements match/);
	} finally {
		online.mockRestore();
	}
});
it("ignores progress renders, checks active runs once per minute and stops after settlement", async () => {
	vi.useFakeTimers();
	try {
		const rerender = mount();
		async function advance(ms: number) {
			await act(async () => {
				await vi.advanceTimersByTimeAsync(ms);
			});
		}
		await advance(1);
		for (let i = 0; i < 19; i++) {
			rerender({ ...run });
			await advance(3000);
		}
		expect(get).toHaveBeenCalledTimes(1);
		await advance(3100);
		expect(get).toHaveBeenCalledTimes(2);
		rerender({ ...run, status: "COMPLETED" });
		await advance(10);
		expect(get).toHaveBeenCalledTimes(3);
		await advance(120000);
		expect(get).toHaveBeenCalledTimes(3);
	} finally {
		vi.useRealTimers();
	}
});
it("rechecks on focus and switches sessions without keeping an old reference", async () => {
	const rerender = mount();
	await screen.findByText("ADR-1.v1");
	get.mockResolvedValueOnce({
		...run,
		loopRequirements: {
			...report,
			references: [
				{ submitted: "ADR-1.v1", current: "ADR-1.v1", changed: true },
			],
		},
	});
	try {
		act(() => {
			focusManager.setFocused(false);
			focusManager.setFocused(true);
		});
		await screen.findByText(/Text changed/);
		const next = { ...run, id: "next", providerSessionId: "item-2" };
		get.mockResolvedValue({ ...next, loopRequirements: report });
		rerender(next);
		expect(screen.queryByText("ADR-1.v1")).toBeNull();
		await screen.findByText(/Requirements match/);
		expect(get).toHaveBeenLastCalledWith(
			expect.objectContaining({
				id: "next",
				requirementCheck: expect.objectContaining({
					sessionId: "item-2",
				}),
			}),
		);
	} finally {
		focusManager.setFocused(undefined);
	}
});
it("retains the history check until an approval snapshot is available", async () => {
	mount({
		...run,
		status: "AWAITING_APPROVAL",
		providerMetadata: {} as typeof run.providerMetadata,
	});
	await screen.findByText("Requirements need review");
});
