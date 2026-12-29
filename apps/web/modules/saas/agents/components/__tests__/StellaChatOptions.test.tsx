import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StellaChatOptions } from "../StellaChatOptions";

afterEach(cleanup);
function open(
	locked = false,
	busy = false,
	engine: "research" | "direct" | "orchestrator" = "orchestrator",
) {
	const props = {
		engine,
		locked,
		busy,
		reasoning: "balanced" as const,
		onResearchChange: vi.fn(),
		onReasoningChange: vi.fn(),
	};
	render(<StellaChatOptions {...props} />);
	fireEvent.click(screen.getByRole("button", { name: "Chat options" }));
	return props;
}
it("makes research a deliberate task without asking for a chat engine", () => {
	const props = open();
	expect(screen.queryByRole("combobox", { name: "Response" })).toBeNull();
	const research = screen.getByRole("switch", { name: "Deep research" });
	expect(research).not.toBeChecked();
	fireEvent.click(research);
	expect(props.onResearchChange).toHaveBeenCalledWith(true);
});
it.each(["direct", "orchestrator"] as const)(
	"keeps reasoning available in an existing %s chat",
	(engine) => {
		open(true, false, engine);
		expect(screen.queryByRole("switch")).toBeNull();
		expect(
			screen.getByRole("combobox", { name: "Reasoning" }),
		).toBeEnabled();
	},
);
it("locks options during a turn", () => {
	open(false, true);
	expect(screen.getByRole("switch")).toBeDisabled();
	expect(screen.getByRole("combobox")).toBeDisabled();
});
it("can return to a regular chat before starting research", () => {
	const props = open(false, false, "research");
	const research = screen.getByRole("switch");
	expect(research).toBeChecked();
	fireEvent.click(research);
	expect(props.onResearchChange).toHaveBeenCalledWith(false);
	expect(screen.queryByRole("combobox")).toBeNull();
});
it("omits empty settings in a saved research thread", () => {
	render(
		<StellaChatOptions
			engine="research"
			locked
			busy={false}
			reasoning="balanced"
			onResearchChange={vi.fn()}
			onReasoningChange={vi.fn()}
		/>,
	);
	expect(screen.queryByRole("button", { name: "Chat options" })).toBeNull();
});
