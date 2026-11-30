import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildViewedRun, type ViewedRun } from "../../lib/run-steps";
import type { WorkflowNode } from "../../lib/types";
import { StepInspector } from "../editor/StepInspector";

const { mockViewedExecution } = vi.hoisted(() => ({
	mockViewedExecution: vi.fn(),
}));

vi.mock("../../lib/run-queries", () => ({
	useViewedExecution: mockViewedExecution,
}));

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string, values?: { runId: string }) => {
		const labels: Record<string, string> = {
			stepOutput: "Step output",
			rawOutput: "Raw output",
			rawStepOutput: "Raw step output",
			draftConfiguration: "Current draft configuration",
			loadingRunOutput: "Loading run output…",
			runOutputUnavailable: "Could not load run output.",
			noStepOutput: "No output is available for this step.",
			recordedRunOutput: "Recorded output from run {runId}",
			priorRunOutput: "Output from prior run {runId}",
			recordedRunOutputHint:
				"This output can reflect earlier settings. Run the workflow to get output for your current draft.",
		};
		return (labels[key] ?? key).replace("{runId}", values?.runId ?? "");
	},
}));
vi.mock("../NodeConfigEditor", () => ({
	NodeConfigEditor: () => (
		<label>
			Draft prompt
			<textarea defaultValue="Current draft" />
		</label>
	),
}));
const node: WorkflowNode = {
	id: "ai-step",
	type: "ai-generate-text",
	position: { x: 0, y: 0 },
	data: { label: "Generate text", config: {} },
};
function view(output: unknown, error: string | null = null): ViewedRun {
	return {
		shortId: "run-1234",
		outputStatus: "ready",
		steps: new Map([
			[
				node.id,
				{
					status: error ? "FAILED" : "COMPLETED",
					duration: 250,
					output,
					error,
				},
			],
		]),
	};
}
const props = { node, onBack: vi.fn(), onUpdate: vi.fn(), onDelete: vi.fn() };
describe("step execution results", () => {
	beforeEach(() => {
		mockViewedExecution.mockReset();
	});

	it("shows the latest run beside editable settings after the step is renamed", () => {
		mockViewedExecution.mockReturnValue({
			data: {
				execution: {
					id: "latest-run",
					logs: [
						{
							nodeId: node.id,
							nodeType: node.type,
							status: "COMPLETED",
							output: "Recorded value",
						},
					],
				},
			},
			isError: false,
		});
		const draft = {
			...node,
			data: { ...node.data, label: "Renamed step" },
		};
		const { rerender } = render(
			<StepInspector
				{...props}
				node={draft}
				viewedRun={null}
				latestRunId="latest-run"
				organizationId="example-org"
			/>,
		);
		expect(mockViewedExecution).toHaveBeenCalledWith(
			"latest-run",
			"example-org",
		);
		expect(
			screen.getByText("Output from prior run latest-r"),
		).toBeVisible();
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			"Recorded value",
		);
		expect(
			screen.getByRole("textbox", { name: "Draft prompt" }),
		).toBeVisible();
		expect(
			screen.getByText(/This output can reflect earlier settings/),
		).toBeVisible();

		rerender(
			<StepInspector
				{...props}
				node={{ ...draft, type: "http-request" }}
				viewedRun={null}
				latestRunId="latest-run"
				organizationId="example-org"
			/>,
		);
		expect(screen.queryByText("Recorded value")).not.toBeInTheDocument();
		expect(
			screen.getByText("No output is available for this step."),
		).toBeVisible();
	});

	it("uses the explicit run even if the latest run has a different ID", () => {
		render(
			<StepInspector
				{...props}
				latestRunId="latest-run"
				viewedRun={view("Selected history result")}
			/>,
		);
		expect(mockViewedExecution).not.toHaveBeenCalled();
		expect(
			screen.getByText("Recorded output from run run-1234"),
		).toBeVisible();
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			"Selected history result",
		);
	});

	it("distinguishes loading and failure of the recent runs list from no output", () => {
		const { rerender } = render(
			<StepInspector
				{...props}
				viewedRun={null}
				latestRunStatus="loading"
			/>,
		);
		expect(screen.getByRole("status")).toHaveTextContent(
			"Loading run output",
		);
		rerender(
			<StepInspector
				{...props}
				viewedRun={null}
				latestRunStatus="unavailable"
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Could not load run output.",
		);
		expect(mockViewedExecution).not.toHaveBeenCalled();
	});

	it("puts readable AI output first and keeps draft configuration collapsed", () => {
		render(
			<StepInspector
				{...props}
				viewedRun={view({ text: "FABRIC GENERATED VERIFIED" })}
			/>,
		);
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			"FABRIC GENERATED VERIFIED",
		);
		expect(
			screen.getByRole("textbox", { name: "Draft prompt" }),
		).not.toBeVisible();
		expect(
			screen.getByText("Current draft configuration").closest("details"),
		).not.toHaveAttribute("open");
		expect(
			screen.queryByRole("button", { name: "Delete step" }),
		).not.toBeInTheDocument();
		fireEvent.click(screen.getByText("Current draft configuration"));
		expect(
			screen.getByRole("textbox", { name: "Draft prompt" }),
		).toBeVisible();
	});
	it("keeps full raw output available without wrapping the answer in JSON", () => {
		render(
			<StepInspector
				{...props}
				viewedRun={view({ text: "A readable answer", tokens: 12 })}
			/>,
		);
		expect(screen.getByLabelText("Step output").textContent).toBe(
			"A readable answer",
		);
		fireEvent.click(screen.getByText("Raw output"));
		expect(screen.getByLabelText("Raw step output")).toHaveTextContent(
			'"tokens": 12',
		);
	});
	it("shows a failed step's error before collapsed configuration", () => {
		render(
			<StepInspector
				{...props}
				viewedRun={view(
					null,
					"AI request failed: No AI provider configured.",
				)}
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"No AI provider configured",
		);
		expect(
			screen.getByText("No output is available for this step."),
		).toBeVisible();
		expect(
			screen.getByText("Current draft configuration").closest("details"),
		).not.toHaveAttribute("open");
	});
	it("shows an explicit empty state for a step that completed without output", () => {
		render(<StepInspector {...props} viewedRun={view(null)} />);
		expect(
			screen.getByText("No output is available for this step."),
		).toBeVisible();
		expect(screen.queryByLabelText("Step output")).not.toBeInTheDocument();
	});
	it("ignores the previous execution while another run loads or fails to load", () => {
		const previousExecution = {
			id: "previous-run",
			logs: [
				{ nodeId: node.id, status: "COMPLETED", output: "Old value" },
			],
		};
		const { rerender } = render(
			<StepInspector
				{...props}
				viewedRun={buildViewedRun(
					"previous-run",
					previousExecution,
					false,
				)}
			/>,
		);
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			"Old value",
		);
		rerender(
			<StepInspector
				{...props}
				viewedRun={buildViewedRun("next-run", previousExecution, false)}
			/>,
		);
		expect(screen.getByRole("status")).toHaveTextContent(
			"Loading run output",
		);
		expect(screen.queryByText("Old value")).not.toBeInTheDocument();
		expect(
			screen.queryByText("No output is available for this step."),
		).not.toBeInTheDocument();
		rerender(
			<StepInspector
				{...props}
				viewedRun={buildViewedRun("next-run", undefined, true)}
			/>,
		);
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Could not load run output.",
		);
		expect(
			screen.queryByText("No output is available for this step."),
		).not.toBeInTheDocument();
		const nextExecution = {
			id: "next-run",
			logs: [
				{ nodeId: node.id, status: "COMPLETED", output: "New value" },
			],
		};
		rerender(
			<StepInspector
				{...props}
				viewedRun={buildViewedRun("next-run", nextExecution, false)}
			/>,
		);
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			"New value",
		);
	});
	it("shows only the selected node's output when two nodes share a label", () => {
		const run = view({ text: "First step result" });
		const { rerender } = render(
			<StepInspector {...props} viewedRun={run} />,
		);
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			"First step result",
		);
		rerender(
			<StepInspector
				{...props}
				node={{ ...node, id: "another-step" }}
				viewedRun={run}
			/>,
		);
		expect(
			screen.getByText("No output is available for this step."),
		).toBeVisible();
		expect(screen.queryByText("First step result")).not.toBeInTheDocument();
	});
	it("preserves editable configuration and deletion when back in editing mode", () => {
		render(<StepInspector {...props} viewedRun={null} />);
		expect(mockViewedExecution).not.toHaveBeenCalled();
		expect(
			screen.getByText("No output is available for this step."),
		).toBeVisible();
		expect(
			screen.getByRole("textbox", { name: "Draft prompt" }),
		).toBeVisible();
		fireEvent.click(screen.getByRole("button", { name: "Delete step" }));
		expect(props.onDelete).toHaveBeenCalledWith(node.id);
	});
	it("shows structured outputs for non-text actions", () => {
		render(
			<StepInspector
				{...props}
				node={{ ...node, type: "http-request" }}
				viewedRun={view({ status: 200, data: { ok: true } })}
			/>,
		);
		expect(screen.getByLabelText("Step output")).toHaveTextContent(
			'"ok": true',
		);
	});
});
