import {
	cleanup,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { StellaReplyFooter } from "../StellaReplyFooter";

vi.mock("../AnsweredByModel", () => ({ AnsweredByModel: () => null }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it("copies only the final markdown and resets confirmation on a different answer", async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	vi.stubGlobal("navigator", { clipboard: { writeText } });
	const { rerender } = render(<StellaReplyFooter />);
	expect(screen.queryByRole("button")).toBeNull();
	rerender(<StellaReplyFooter answer="**The final answer**" />);
	fireEvent.click(screen.getByRole("button", { name: "Copy answer" }));
	expect(await screen.findByRole("button", { name: "Copied" })).toBeVisible();
	expect(writeText).toHaveBeenCalledExactlyOnceWith("**The final answer**");
	rerender(<StellaReplyFooter answer="Another answer" />);
	expect(screen.getByRole("button", { name: "Copy answer" })).toBeEnabled();
});
it("keeps the copy action available when browser clipboard access is denied", async () => {
	vi.stubGlobal("navigator", {
		clipboard: {
			writeText: vi.fn().mockRejectedValue(new Error("Blocked")),
		},
	});
	render(<StellaReplyFooter answer="Some text" />);
	fireEvent.click(screen.getByRole("button", { name: "Copy answer" }));
	await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
	expect(screen.getByRole("button", { name: "Copy answer" })).toBeEnabled();
});
