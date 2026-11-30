import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createDocumentGeneratorChatHeader } from "../DocumentGeneratorChatHeader";

const { setOpen } = vi.hoisted(() => ({ setOpen: vi.fn() }));

vi.mock("@copilotkit/react-ui", () => ({
	useChatContext: () => ({ setOpen }),
}));

it("closes the assistant from its header without changing the conversation", () => {
	const onNewConversation = vi.fn();
	const onOpenHistory = vi.fn();
	const Header = createDocumentGeneratorChatHeader({
		onNewConversation,
		onOpenHistory,
	});

	render(<Header />);
	fireEvent.click(
		screen.getByRole("button", { name: "Close the AI Assistant panel" }),
	);

	expect(setOpen).toHaveBeenCalledExactlyOnceWith(false);
	expect(onNewConversation).not.toHaveBeenCalled();
	expect(onOpenHistory).not.toHaveBeenCalled();
});
