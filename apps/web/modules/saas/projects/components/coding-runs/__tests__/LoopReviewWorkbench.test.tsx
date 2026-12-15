import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
	LoopReviewWorkbench,
	loopPullRequestUrl,
} from "../LoopReviewWorkbench";
import { LoopRunHistory } from "../LoopRunHistory";

const head = "b".repeat(40);
const base = "a".repeat(40);
const run = {
	repositoryOwner: "acme",
	repositoryName: "app",
	pullRequestNumber: 7,
	pullRequestUrl: "https://github.com/acme/app/pull/7",
	providerMetadata: {
		loop: {
			head,
			base,
			fileScope: ["src/orders.ts"],
			criteria: [
				{
					id: "AC1",
					text: "Export",
					checks: [
						{ command: "bun test", cwd: ".", timeoutSeconds: 20 },
					],
				},
			],
		},
	},
	loopEvidence: {
		head,
		summary: { total: 1, verified: 0 },
		checks: [{ name: "CI", ok: true, state: "skipped" }],
		criteria: [],
		findings: [
			{ source: "reviewer", evidence: "Check export", state: "open" },
		],
	},
};
it("identifies a builder snapshot without implying it has been reviewed", () => {
	render(
		<LoopReviewWorkbench
			inWorkbench
			run={{
				...run,
				status: "RUNNING",
				loopEvidence: {
					head,
					summary: { total: 1, verified: 0 },
					criteria: [{ id: "AC1", status: "claimed" }],
					findings: [],
					checks: [],
				},
			}}
		/>,
	);
	expect(screen.getByText("Claimed by the builder")).toBeTruthy();
	const snapshot = screen.getByText(head.slice(0, 12)).closest("p");
	expect(snapshot?.textContent).not.toMatch(/reviewed/i);
	expect(snapshot?.textContent).toContain("Snapshot");
	expect(screen.queryByText(/Next · Human review/)).toBeNull();
});

it("separates planned scope, review results, frozen comparison and live changes", () => {
	render(<LoopReviewWorkbench run={run} />);
	expect(screen.getByText(/Evidence for/)).toBeTruthy();
	expect(screen.getByRole("button", { name: "Copy follow-up" })).toBeTruthy();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Guide" }), {
		button: 0,
	});
	expect(screen.getByText("bun test")).toBeTruthy();
	expect(screen.getByText("src/orders.ts")).toBeTruthy();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Diff" }), {
		button: 0,
	});
	expect(screen.getByText(/Compare build commits/).getAttribute("href")).toBe(
		`https://github.com/acme/app/compare/${base}...${head}`,
	);
	expect(screen.getByText(/View current PR files/).getAttribute("href")).toBe(
		`${run.pullRequestUrl}/files`,
	);
});
it("refuses a different repo, stale evidence and non-commit comparisons", () => {
	for (const pullRequestUrl of [
		`${run.pullRequestUrl}0`,
		`${run.pullRequestUrl}?open`,
		run.pullRequestUrl.replace("acme", "someone"),
	]) {
		expect(loopPullRequestUrl({ ...run, pullRequestUrl })).toBeNull();
	}
	render(
		<LoopReviewWorkbench
			run={{
				...run,
				providerMetadata: {
					loop: { head: base, base: "c".repeat(40) },
				},
			}}
		/>,
	);
	expect(screen.getByText(/No evidence matches/)).toBeTruthy();
	expect(screen.queryByText(/Check export/)).toBeNull();
	expect(screen.getByText(/Previous results/).textContent).toContain(
		"CI skipped",
	);
	expect(screen.getByText(head.slice(0, 12))).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Copy follow-up" })).toBeNull();
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Diff" }), {
		button: 0,
	});
	expect(screen.queryByText(/Compare build/)).toBeNull();
});
it("keeps a private run out of the review pane", () => {
	const { container } = render(
		<LoopReviewWorkbench
			run={{ ...run, providerMetadata: { privateSession: true } }}
		/>,
	);
	expect(container.textContent).toBe("");
});

it("keeps the live files action for older agents and hides unbound proof", () => {
	const { rerender } = render(
		<LoopReviewWorkbench
			run={{ ...run, providerMetadata: { loop: { head: null } } }}
		/>,
	);
	expect(screen.queryByText(/Check export/)).toBeNull();
	rerender(
		<LoopReviewWorkbench
			run={{ ...run, providerMetadata: { loop: { head } } }}
		/>,
	);
	fireEvent.mouseDown(screen.getByRole("tab", { name: "Diff" }), {
		button: 0,
	});
	expect(screen.queryByText(/Compare build/)).toBeNull();
	expect(screen.getByText(/View current PR files/)).toBeTruthy();
});

it("shows the runner's scheduled CI wait without exposing host output or stale estimates", () => {
	const loop = {
		state: "checking",
		waitingFor: "CI is still running (host output)",
		nextCheckAt: Date.parse("2099-03-04T05:06:07Z"),
	};
	const item = { id: "run", status: "RUNNING", providerMetadata: { loop } };
	const { rerender } = render(<LoopRunHistory run={item} />);
	expect(screen.getByText(/Waiting for CI/)).toBeTruthy();
	expect(screen.getByText(/05:06:07 UTC/)).toBeTruthy();
	expect(screen.queryByText(/host output/)).toBeNull();
	rerender(
		<LoopRunHistory
			run={{
				...item,
				providerMetadata: { loop: { ...loop, nextCheckAt: undefined } },
			}}
		/>,
	);
	expect(screen.queryByText(/Next check/)).toBeNull();
	rerender(<LoopRunHistory run={{ ...item, status: "COMPLETED" }} />);
	expect(screen.queryByText(/Waiting for CI/)).toBeNull();
});

it("expires a CI estimate on screen and cancels the previous timer on reschedule", () => {
	vi.useFakeTimers();
	try {
		const start = Date.parse("2030-03-04T05:06:00Z");
		vi.setSystemTime(start);
		const history = (offset: number) => {
			const loop = {
				state: "checking",
				waitingFor: "CI is still running",
				nextCheckAt: start + offset,
			};
			return (
				<LoopRunHistory
					run={{
						id: "run",
						status: "RUNNING",
						providerMetadata: { loop },
					}}
				/>
			);
		};
		const { rerender, unmount } = render(history(-1));
		expect(screen.queryByText(/Next check/)).toBeNull();
		rerender(history(1000));
		expect(screen.getByRole("time").getAttribute("datetime")).toBe(
			"2030-03-04T05:06:01.000Z",
		);
		rerender(history(2000));
		expect(vi.getTimerCount()).toBe(1);
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.getByRole("time").textContent).toMatch(/05:06:02 UTC/);
		act(() => vi.advanceTimersByTime(1000));
		expect(screen.queryByRole("time")).toBeNull();
		expect(screen.getByText(/Waiting for CI results/)).toBeTruthy();
		rerender(history(3000));
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});
