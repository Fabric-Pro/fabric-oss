/**
 * The chat composer grows with its text up to 200px and only scrolls past
 * that. Before this, the default variant kept its two-row height, so a long
 * prompt scrolled inside a sliver of a text box.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@ui/components/tooltip";
import { describe, expect, it, vi } from "vitest";
import { ChatInput } from "../ChatInput";
import { useStellaDraft } from "../use-stella-draft";
import { evidenceMessage } from "./project-evidence-fixture";

vi.mock("next-intl", () => ({
	useTranslations: () => (key: string) => key,
}));

const { mentionStub } = vi.hoisted(() => ({
	mentionStub: () => ({
		setSearchQuery: vi.fn(),
		isOpen: false,
		setIsOpen: vi.fn(),
		selectedIndex: 0,
		setSelectedIndex: vi.fn(),
		results: [],
		isLoading: false,
		selectItem: vi.fn(),
		handleKeyDown: vi.fn(() => false),
	}),
}));

vi.mock("../../../../hooks/useFileMention", () => ({
	useFileMention: mentionStub,
}));
vi.mock("../../../../hooks/useStoryMention", () => ({
	useStoryMention: mentionStub,
}));
vi.mock("../../../../hooks/useUserMention", () => ({
	useUserMention: mentionStub,
}));
vi.mock("../../../../hooks/useTemplateMention", () => ({
	useTemplateMention: () => ({
		...mentionStub(),
		selectedTemplates: [],
		mergedInstructions: null,
		mergedIntegrationIds: [],
		mergedMcpConfigIds: [],
		mergedFabricToolIds: [],
		selectTemplate: vi.fn(),
		removeTemplate: vi.fn(),
	}),
}));

// jsdom does no layout, so scrollHeight is always 0. Model it the way a
// browser does once height is "auto": the larger of the text's line count and
// the textarea's rows (two when unset), so a variant switch changes it too.
const LINE_HEIGHT = 24;
Object.defineProperty(HTMLTextAreaElement.prototype, "scrollHeight", {
	configurable: true,
	get(this: HTMLTextAreaElement) {
		const lines = this.value.split("\n").length;
		return (
			Math.max(lines, Number(this.getAttribute("rows") ?? 2)) *
			LINE_HEIGHT
		);
	},
});

function ui(value: string, variant: "default" | "hero") {
	return (
		<TooltipProvider>
			<ChatInput
				value={value}
				onChange={vi.fn()}
				onSend={vi.fn()}
				variant={variant}
			/>
		</TooltipProvider>
	);
}

function renderInput(value: string, variant: "default" | "hero" = "default") {
	const { rerender } = render(ui(value, variant));
	return {
		textarea: screen.getByRole("textbox") as HTMLTextAreaElement,
		rerender: (next: string, nextVariant = variant) =>
			rerender(ui(next, nextVariant)),
	};
}

const LONG_TEXT = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n");

describe("ChatInput textarea auto-size", () => {
	it("grows the default variant to fit its text without scrolling", () => {
		const { textarea } = renderInput("one\ntwo\nthree\nfour");

		expect(textarea.style.height).toBe(`${4 * LINE_HEIGHT}px`);
		expect(textarea.style.overflowY).toBe("hidden");
	});

	it("caps the height at 200px and scrolls beyond it", () => {
		const { textarea } = renderInput(LONG_TEXT);

		expect(textarea.style.height).toBe("200px");
		expect(textarea.style.overflowY).toBe("auto");
	});

	it("shrinks back once the text is cleared after sending", () => {
		const { textarea, rerender } = renderInput(LONG_TEXT);
		rerender("");

		expect(textarea.style.height).toBe(`${LINE_HEIGHT}px`);
		expect(textarea.style.overflowY).toBe("hidden");
	});

	it("still sizes the hero variant from one line", () => {
		const { textarea } = renderInput("", "hero");

		expect(textarea.style.height).toBe(`${LINE_HEIGHT}px`);
		expect(textarea.style.overflowY).toBe("hidden");
	});

	it("starts the default variant one line tall too, so the text sits level with the buttons", () => {
		const { textarea, rerender } = renderInput("", "hero");
		rerender("", "default");

		expect(textarea).toHaveAttribute("rows", "1");
		expect(textarea.style.height).toBe(`${LINE_HEIGHT}px`);
	});
});
it("discloses options on demand and keeps active context visible", () => {
	const send = vi.fn();
	const remove = vi.fn();
	const editPrompt = vi.fn();
	const view = (pin: boolean) => (
		<TooltipProvider>
			<ChatInput
				variant="hero"
				pinHeader={pin}
				modelPickerSlot={<button type="button">Model</button>}
				headerSlot={<button type="button">Chat tools</button>}
				starter={{
					name: "Review",
					question: "What changed?",
					prompt: "Full instructions",
					remove,
					editPrompt,
				}}
				value=""
				onChange={vi.fn()}
				onSend={send}
			/>
		</TooltipProvider>
	);
	const { rerender } = render(view(false));
	expect(screen.queryByRole("button", { name: "Chat tools" })).toBeNull();
	expect(screen.getByRole("button", { name: "Model" })).toBeVisible();
	const options = screen.getByRole("button", { name: "Options" });
	fireEvent.click(options);
	expect(screen.getByRole("button", { name: "Chat tools" })).toBeVisible();
	fireEvent.click(options);
	rerender(view(true));
	expect(screen.getByRole("button", { name: "Chat tools" })).toBeVisible();
	expect(send).not.toHaveBeenCalled();
	fireEvent.keyDown(screen.getByRole("textbox", { name: "What changed?" }), {
		key: "Enter",
	});
	expect(send).toHaveBeenCalledOnce();
	fireEvent.click(screen.getByText("Instructions"));
	fireEvent.click(screen.getByRole("button", { name: "Edit full prompt" }));
	expect(editPrompt).toHaveBeenCalledOnce();
	expect(screen.getByRole("textbox")).toHaveFocus();
	fireEvent.click(screen.getByRole("button", { name: "Remove starter" }));
	expect(remove).toHaveBeenCalledOnce();
	expect(screen.getByRole("textbox")).toHaveFocus();
});

it("does not offer an empty options panel and lets long drawer questions wrap", () => {
	const props = {
		value: "",
		onChange: vi.fn(),
		onSend: vi.fn(),
		headerSlot: <div />,
		hasHeaderContent: false,
	};
	const { rerender } = render(
		<TooltipProvider>
			<ChatInput {...props} variant="hero" />
		</TooltipProvider>,
	);
	expect(screen.queryByRole("button", { name: "Options" })).toBeNull();
	const starter = {
		name: "Diagnose",
		prompt: "Prompt",
		question:
			"What did you expect the software to do, and what happened instead?",
		remove: vi.fn(),
		editPrompt: vi.fn(),
	};
	rerender(
		<TooltipProvider>
			<ChatInput {...props} starter={starter} />
		</TooltipProvider>,
	);
	expect(screen.getByText(starter.question)).toBeVisible();
});

it("waits for meeting notes or a transcript before starting an empty chat", () => {
	const send = vi.fn();
	const attach = vi.fn();
	const view = (value: string, needsMeetingNotes = true) => (
		<TooltipProvider>
			<ChatInput
				variant="hero"
				starter={{
					name: "Extract meeting decisions",
					question: "Where are the notes?",
					prompt: "Prompt",
					remove: vi.fn(),
					editPrompt: vi.fn(),
				}}
				value={value}
				onSend={send}
				onChange={vi.fn()}
				needsMeetingNotes={needsMeetingNotes}
				onAttachClick={attach}
			/>
		</TooltipProvider>
	);
	const { rerender } = render(view(" "));
	const field = screen.getByRole("textbox", { name: /Paste meeting notes/ });
	expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
	fireEvent.keyDown(field, { key: "Enter" });
	expect(send).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: "Attach transcript" }));
	expect(attach).toHaveBeenCalledOnce();
	rerender(view("We agreed to ship."));
	expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
	rerender(view("", false));
	expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
});

it.each(["default", "hero"] as const)(
	"keeps project evidence separate from the editable %s question",
	(variant) => {
		const send = vi.fn();
		function Composer() {
			const draft = useStellaDraft(evidenceMessage);
			return (
				<TooltipProvider>
					<ChatInput
						variant={variant}
						value={draft.notes}
						evidence={draft.evidence}
						onChange={draft.editNotes}
						onSend={() => send(draft.input)}
					/>
				</TooltipProvider>
			);
		}
		render(<Composer />);
		const field = screen.getByRole("textbox");
		expect(field).toHaveValue("What changed?");
		expect(screen.queryByText("Check pickup")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /Review notes/ }));
		expect(screen.getByText("Check pickup")).toBeVisible();
		expect(screen.getByText(/example.ts:42/)).toBeVisible();
		expect(screen.queryByRole("img")).toBeNull();
		const ask = (value: string) => {
			fireEvent.change(field, { target: { value } });
			fireEvent.keyDown(field, { key: "Enter" });
		};
		ask(" ");
		ask("x".repeat(100000));
		expect(screen.getByRole("alert")).toBeVisible();
		expect(send).not.toHaveBeenCalled();
		ask("Review this");
		expect(send).toHaveBeenCalledWith(
			evidenceMessage.replace("What changed?", "Review this"),
		);
		fireEvent.click(screen.getByRole("button", { name: "removeEvidence" }));
		expect(field).toHaveFocus();
		expect(field).toHaveValue("Review this");
		fireEvent.keyDown(field, { key: "Enter" });
		expect(send).toHaveBeenLastCalledWith("Review this");
	},
);
