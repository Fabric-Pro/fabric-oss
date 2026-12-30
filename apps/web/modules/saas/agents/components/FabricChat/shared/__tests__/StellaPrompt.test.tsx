import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StellaPrompt } from "../StellaPrompt";
import { evidenceMessage } from "./project-evidence-fixture";

vi.mock(
	"../../../../../../../components/ai-elements/deferred-response",
	() => ({
		DeferredResponse: ({ children }: { children: string }) => (
			<p>{children}</p>
		),
	}),
);
afterEach(cleanup);
it("shows short prompts without a disclosure", () => {
	render(<StellaPrompt>Hello</StellaPrompt>);
	expect(screen.getByText("Hello")).toBeVisible();
	expect(screen.queryByRole("button")).toBeNull();
});
it.each(["A".repeat(450), "Line\n".repeat(10)])(
	"can read the original long prompt without leaving chat",
	(text) => {
		const prompt = `${text}Finish.`;
		render(<StellaPrompt>{prompt}</StellaPrompt>);
		const toggle = screen.getByRole("button", {
			name: "Show full prompt",
			expanded: false,
		});
		fireEvent.click(toggle);
		expect(
			screen.getByRole("button", { name: "Show less", expanded: true }),
		).toBe(toggle);
		expect(screen.getByText(/Finish/).textContent).toBe(prompt);
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
	},
);
it.each([true, false])(
	"keeps instructions collapsed with the task and notes visible (pending %s)",
	async (pending) => {
		const { findPromptStarter, starterDraft } = await import(
			"@saas/prompts/lib/prompt-starters"
		);
		const starter = findPromptStarter("meeting");
		if (!starter) {
			throw Error("missing starter");
		}
		const full = starterDraft(starter, "Keep the current design.");
		render(<StellaPrompt pending={pending}>{full}</StellaPrompt>);
		expect(screen.getByText(starter.name)).toBeVisible();
		expect(screen.getByText("Keep the current design.")).toBeVisible();
		expect(screen.queryByText(/Work in this chat only/)).toBeNull();
		fireEvent.click(
			screen.getByRole("button", { name: "Show full prompt" }),
		);
		expect(screen.getByText(/Work in this chat only/).textContent).toEqual(
			full,
		);
	},
);

it("limits long meeting notes until the reader asks for the full message", async () => {
	const { findPromptStarter, starterDraft } = await import(
		"@saas/prompts/lib/prompt-starters"
	);
	const starter = findPromptStarter("meeting");
	if (!starter) {
		throw Error("missing starter");
	}
	const full = starterDraft(
		starter,
		`First decision\n${"More notes. ".repeat(100)}Last decision`,
	);
	render(<StellaPrompt>{full}</StellaPrompt>);
	expect(screen.getByText(/First decision/)).toBeVisible();
	expect(screen.queryByText(/Last decision/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "Show full prompt" }));
	expect(screen.getByText(/Last decision/).textContent).toEqual(full);
});
it("retains edits even if the prompt looks like a starter", async () => {
	const { promptStarters } = await import(
		"@saas/prompts/lib/prompt-starters"
	);
	const text = `${promptStarters[0]?.content}\nSpecific exception`;
	render(<StellaPrompt>{text}</StellaPrompt>);
	fireEvent.click(screen.getByRole("button", { name: "Show full prompt" }));
	expect(screen.getByText(/Specific exception/).textContent).toBe(text);
});

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
it.each([true, false])(
	"shows only the question and expandable sources in the transcript (pending %s)",
	(pending) => {
		render(
			<StellaPrompt pending={pending}>{evidenceMessage}</StellaPrompt>,
		);
		expect(screen.getByText("What changed?")).toBeVisible();
		expect(screen.queryByText("Check pickup")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /Review notes/ }));
		expect(screen.getByText("Check pickup")).toBeVisible();
		expect(
			screen.queryByRole("button", { name: "removeEvidence" }),
		).toBeNull();
	},
);
