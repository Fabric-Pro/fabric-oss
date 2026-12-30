import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StellaResponse } from "../StellaResponse";

vi.mock(
	"../../../../../../../components/ai-elements/deferred-response",
	() => ({
		DeferredResponse: ({ children }: { children: string }) => (
			<div>{children}</div>
		),
	}),
);
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
it("shows words within a batch and flushes the complete Markdown immediately when done", () => {
	const answer = "One two three four five";
	const view = render(<StellaResponse streaming>{answer}</StellaResponse>);
	expect(view.container.textContent).toBe("One ");
	act(() => vi.advanceTimersByTime(36));
	expect(view.container.textContent).toBe("One two ");
	const complete = `${answer} **six**`;
	view.rerender(<StellaResponse streaming>{complete}</StellaResponse>);
	act(() => vi.advanceTimersByTime(36));
	expect(view.container.textContent).toBe("One two three ");
	view.rerender(<StellaResponse>{complete}</StellaResponse>);
	expect(view.container.textContent).toBe(complete);
	expect(vi.getTimerCount()).toBe(0);
});
it("replaces retries without leaking old text or leaving pending updates on unmount", () => {
	const view = render(
		<StellaResponse streaming>Old stale answer</StellaResponse>,
	);
	view.rerender(<StellaResponse streaming>New answer</StellaResponse>);
	expect(view.container.textContent).toBe("New ");
	act(() => vi.advanceTimersByTime(36));
	expect(view.container.textContent).toBe("New answer");
	view.rerender(
		<StellaResponse streaming>New answer more text</StellaResponse>,
	);
	view.unmount();
	expect(vi.getTimerCount()).toBe(0);
});
it("shows catch-up text and reduced-motion replies without timers", () => {
	const large = "some more words ".repeat(60);
	const view = render(<StellaResponse streaming>{large}</StellaResponse>);
	expect(view.container.textContent).toBe(large);
	vi.stubGlobal("matchMedia", () => ({ matches: true }));
	view.rerender(
		<StellaResponse streaming>Instant whole answer</StellaResponse>,
	);
	expect(view.container.textContent).toBe("Instant whole answer");
	expect(vi.getTimerCount()).toBe(0);
});
it("paces a large mid-answer burst while keeping emoji and links intact", () => {
	const view = render(<StellaResponse streaming>Start </StellaResponse>);
	const text = `Start ${"Example 👩‍💻 https://example.com ".repeat(30)}`;
	view.rerender(<StellaResponse streaming>{text}</StellaResponse>);
	act(() => vi.advanceTimersByTime(36));
	const partial = view.container.textContent ?? "";
	expect(partial.length).toBeGreaterThan(10);
	expect(partial.length).toBeLessThan(text.length);
	expect(text.startsWith(partial)).toBe(true);
	expect(partial.endsWith(" ")).toBe(true);
	view.rerender(<StellaResponse>{text}</StellaResponse>);
	expect(view.container.textContent).toBe(text);
	expect(vi.getTimerCount()).toBe(0);
});
it("holds incomplete visuals even while the lazy markdown bundle loads", () => {
	const open = "See below.\n\n```mermaid\nflowchart TD\nA -->";
	const view = render(<StellaResponse streaming>{open}</StellaResponse>);
	expect(view.container.textContent).toContain("Preparing diagram");
	expect(view.container.textContent).not.toContain("flowchart");
	const closed = `${open} B\n\`\`\``;
	view.rerender(<StellaResponse streaming>{closed}</StellaResponse>);
	expect(view.container.textContent).toBe(closed);
});

it("paints the first words without a timer when the stream opens empty", () => {
	const view = render(<StellaResponse streaming>{""}</StellaResponse>);
	view.rerender(
		<StellaResponse streaming>One two three four five</StellaResponse>,
	);
	expect(view.container.textContent).toBe("One ");
});

it("reveals a dozen buffered words individually and catches up before the next burst", () => {
	const words =
		"one two three four five six seven eight nine ten eleven twelve".split(
			" ",
		);
	const view = render(
		<StellaResponse streaming>{words.join(" ")}</StellaResponse>,
	);
	for (let count = 1; count <= words.length; count++) {
		expect(view.container.textContent?.trim()).toBe(
			words.slice(0, count).join(" "),
		);
		act(() => vi.advanceTimersByTime(36));
	}
	expect(vi.getTimerCount()).toBe(0);
});
