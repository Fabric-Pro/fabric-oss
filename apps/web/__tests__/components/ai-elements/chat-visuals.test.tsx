import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Response } from "../../../components/ai-elements/response";
import { normalizeTextToMarkdown } from "../../../components/ai-elements/text-normalizer";
import { fencedMarkdown } from "../../../components/ai-elements/visual-fences";

it("keeps literal data and code intact and normalizes only prose", () => {
	const payload = '~~~stella-chart\n{"title":"A “quote” — text"}\n~~~';
	expect(normalizeTextToMarkdown(`• One\n${payload}\n• Two`)).toBe(
		`- One\n${payload}\n- Two`,
	);
	expect(fencedMarkdown(payload, (t) => t, false, true)).toBe(
		"Preparing chart…",
	);
	expect(
		fencedMarkdown(
			"~~~mermaid\nflowchart TD\nA-->B",
			(t) => t,
			false,
			true,
		),
	).not.toContain("A-->B");
	const nested = "~~~~text\n```mermaid\n~~~\n~~~~";
	expect(fencedMarkdown(nested, (t) => t, true)).toBe(nested);
	expect(normalizeTextToMarkdown("~~~stella-chart\n{", true)).toBe(
		"_Preparing chart…_",
	);
});
it.each([
	"flowchart TD\nA[Plan] --> B[Build]",
	"sequenceDiagram\nAlice->>Bob: Hello",
	"classDiagram\nOrder --> Product",
	"stateDiagram-v2\n[*] --> Open",
	"erDiagram\nCUSTOMER ||--o{ ORDER : places",
	"xychart-beta\nx-axis [A, B]\ny-axis 0 --> 10\nbar [3,6]",
])("renders an isolated Beautiful Mermaid image for %s", async (code) => {
	render(<Response>{`~~~mermaid\n${code}\n~~~`}</Response>);
	const img = await screen.findByRole(
		"img",
		{ name: "Mermaid diagram" },
		{ timeout: 5000 },
	);
	const svg = decodeURIComponent(img.getAttribute("src") ?? "");
	expect(svg).toContain("<svg");
	expect(svg).toContain("<text");
	expect(svg).not.toMatch(/@import|<script|<foreignObject/i);
	fireEvent.click(screen.getByRole("button", { name: /Expand/ }));
	expect(screen.getByRole("dialog")).toBeVisible();
});
it("shows a placeholder then source for unsafe directives without injection", async () => {
	const code = "~~~mermaid\n%%{init: {}}%%\nflowchart TD\nA --> B";
	const view = render(<Response streaming>{code}</Response>);
	expect(screen.getByText("Preparing diagram…")).toBeVisible();
	expect(screen.queryByRole("img")).toBeNull();
	view.rerender(<Response>{`${code}\n~~~`}</Response>);
	expect(await screen.findByText(/Couldn’t draw/)).toBeVisible();
	expect(screen.queryByRole("img")).toBeNull();
	expect(view.container.querySelector("script")).toBeNull();
});

it.each(["", "plaintext"])(
	"holds a partial %s diagram until the closing fence",
	(lang) => {
		const text = `~~~${lang}\nflowchart TD\nA -->`;
		expect(fencedMarkdown(text, (t) => t, true)).toBe(
			"_Preparing diagram…_",
		);
		expect(fencedMarkdown(`${text} B\n~~~`, (t) => t, true)).toBe(
			`${text} B\n~~~`,
		);
		expect(fencedMarkdown(`${text} B\n~~~`, (t) => t, false, true)).toBe(
			"Preparing diagram…",
		);
	},
);
it("names the image from the model's accessible description", async () => {
	render(
		<Response>
			{
				"~~~mermaid\nflowchart LR\naccTitle: Review precedes release\nReview --> Release\n~~~"
			}
		</Response>,
	);
	expect(
		await screen.findByRole("img", { name: "Review precedes release" }),
	).toBeVisible();
});
