import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PhaseIndicator } from "../orchestrator/PhaseIndicator";

afterEach(cleanup);
it("keeps startup quiet and shows actual tool and approval progress", () => {
	const { rerender } = render(<PhaseIndicator phase="routing" />);
	const thinking = screen.getByText("Thinking…");
	for (const message of [
		"Checking request details...",
		"Starting iterative execution...",
		"Analyzing request...",
	]) {
		rerender(<PhaseIndicator phase="iterating" message={message} />);
		expect(screen.getByText("Thinking…")).toBe(thinking);
	}
	rerender(
		<PhaseIndicator phase="iterating" message="Reading release notes" />,
	);
	expect(screen.getByText("Reading release notes")).toBeVisible();
	rerender(<PhaseIndicator phase="awaiting_approval" />);
	expect(screen.getByText(/Waiting for approval/)).toBeVisible();
});
it("describes internal reads without rewriting approvals or errors", () => {
	const { rerender } = render(
		<PhaseIndicator
			phase="executing_tool"
			message="Calling search_fabric_context..."
		/>,
	);
	expect(screen.getByText("Searching your sources…")).toBeVisible();
	rerender(
		<PhaseIndicator
			phase="thinking"
			message="Processing results (iteration 2)..."
		/>,
	);
	expect(screen.getByText("Reviewing results…")).toBeVisible();
	rerender(
		<PhaseIndicator
			phase="error"
			message="Calling search_fabric_context..."
		/>,
	);
	expect(screen.getByText("Calling search_fabric_context...")).toBeVisible();
});
