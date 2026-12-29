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
