import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { parseInlineChart } from "../../../components/ai-elements/inline-chart";
import { Response } from "../../../components/ai-elements/response";

vi.mock(
	"../../../modules/saas/agents/components/FabricChat/cards/DeferredChartCard",
	() => ({ DeferredChartCard: () => <div>Interactive chart</div> }),
);
const chart = {
	title: "Orders per week",
	kind: "bar",
	points: [
		["May", 5],
		["June", 7],
	],
};
it("renders a Stella chart through the shared markdown path and exposes its actual data", () => {
	render(
		<Response>
			{`\`\`\`stella-chart\n${JSON.stringify(chart)}\n\`\`\``}
		</Response>,
	);
	expect(screen.getByText("Interactive chart")).toBeInTheDocument();
	fireEvent.click(screen.getByText("View data table"));
	expect(screen.getByRole("table", { name: chart.title })).toHaveTextContent(
		"May5June7",
	);
});
it("rejects incomplete, oversized and non-numeric output and ignores renderer overrides", () => {
	expect(parseInlineChart("{")).toBeNull();
	for (const points of [
		[],
		[["May", "5"]],
		[["May", null]],
		Array(101).fill(["May", 1]),
	]) {
		expect(
			parseInlineChart(JSON.stringify({ ...chart, points })),
		).toBeNull();
	}
	expect(
		parseInlineChart(JSON.stringify({ ...chart, kind: "html" })),
	).toBeNull();
	expect(
		parseInlineChart(JSON.stringify({ ...chart, html: "<b/>" })),
	).not.toHaveProperty("html");
});
it.each(["area", "bar", "line"])(
	"renders a %s with multiple named series and exact data",
	(kind) => {
		const input = {
			kind,
			title: "Traffic",
			series: ["Current", "Prior"],
			points: [
				["May", 1, 2],
				["June", -3, 0],
			],
		};
		render(
			<Response>{`~~~stella-chart\n${JSON.stringify(input)}\n~~~`}</Response>,
		);
		fireEvent.click(screen.getByText("View data table"));
		expect(screen.getByRole("table")).toHaveTextContent(
			"LabelCurrentPriorMay12June-30",
		);
	},
);
it("validates pie and numeric scatter data and refuses mismatched series", () => {
	expect(
		parseInlineChart(JSON.stringify({ ...chart, kind: "pie" })),
	).toBeTruthy();
	expect(
		parseInlineChart(
			JSON.stringify({ ...chart, kind: "scatter", points: [[1.5, -3]] }),
		),
	).toBeTruthy();
	for (const fields of [
		{ kind: "scatter" },
		{ kind: "pie", points: [["A", -1]] },
		{ kind: "pie", points: [["A", 0]] },
		{ series: ["A", "B"] },
		{ series: ["a", "A"], points: [["x", 1, 2]] },
		{ series: [] },
		{ series: "bad" },
	]) {
		expect(
			parseInlineChart(JSON.stringify({ ...chart, ...fields })),
		).toBeNull();
	}
});

it("keeps malformed chart data available without plotting guesses", () => {
	const data = '{"kind":"bar","title":"Orders","points":[["A",1],[["B",2]]]}';
	render(<Response>{`~~~stella-chart\n${data}\n~~~`}</Response>);
	expect(screen.queryByText("Interactive chart")).toBeNull();
	const summary = screen.getByText(/couldn’t draw this chart/);
	expect(summary.parentElement).not.toHaveAttribute("open");
	fireEvent.click(summary);
	expect(screen.getByText(data)).toBeVisible();
});
