"use client";

import { memo, useId } from "react";
import type { ChartArtifact } from "../../modules/saas/agents/components/FabricChat/cards/chart-artifact";
import { DeferredChartCard } from "../../modules/saas/agents/components/FabricChat/cards/DeferredChartCard";

type InlineChart = {
	title: string;
	kind: ChartArtifact["chartType"];
	series: string[];
	points: [string | number, ...number[]][];
};

function label(value: unknown): value is string {
	return (
		typeof value === "string" &&
		Boolean(value.trim()) &&
		value.length <= 100
	);
}

// Values only. Never accept renderer options, URLs or object keys from a model.
export function parseInlineChart(code: string): InlineChart | null {
	if (code.length > 16000) {
		return null;
	}
	try {
		const raw = JSON.parse(code);
		if (
			!raw ||
			typeof raw.title !== "string" ||
			!raw.title.trim() ||
			raw.title.length > 140 ||
			!["line", "area", "bar", "pie", "scatter"].includes(raw.kind) ||
			!Array.isArray(raw.points) ||
			!raw.points.length ||
			raw.points.length > 100
		) {
			return null;
		}
		const series =
			raw.series === undefined
				? [raw.kind === "scatter" ? "Y" : "Value"]
				: raw.series;
		if (
			!Array.isArray(series) ||
			!series.length ||
			series.length > 5 ||
			!series.every(label) ||
			new Set(series.map((name) => name.trim().toLowerCase())).size !==
				series.length ||
			(series.length > 1 && ["pie", "scatter"].includes(raw.kind))
		) {
			return null;
		}
		let total = 0;
		for (const row of raw.points) {
			if (
				!Array.isArray(row) ||
				row.length !== 1 + series.length ||
				!(raw.kind === "scatter"
					? Number.isFinite(row[0])
					: label(row[0])) ||
				!row.slice(1).every(Number.isFinite)
			) {
				return null;
			}
			if (raw.kind === "pie") {
				if (row[1] < 0) {
					return null;
				}
				total += row[1];
			}
		}
		if (raw.kind === "pie" && (!total || !Number.isFinite(total))) {
			return null;
		}
		return { title: raw.title, kind: raw.kind, series, points: raw.points };
	} catch {
		return null;
	}
}

export const InlineChart = memo(function InlineChart({
	chart,
}: {
	chart: InlineChart;
}) {
	const id = useId();
	const fields = chart.series.map((_, i) =>
		i === 0 ? "value" : `value${i + 1}`,
	);
	const axis = chart.kind === "scatter" ? "X" : "Label";
	const artifact: ChartArtifact = {
		type: "chart",
		id,
		chartType: chart.kind,
		data: chart.points.map(([label, ...values]) => ({
			label,
			...Object.fromEntries(fields.map((field, i) => [field, values[i]])),
		})),
		config: {
			xAxis: "label",
			yAxis: fields,
			title: chart.title,
			seriesLabels: chart.series,
			showLegend: fields.length > 1 || chart.kind === "pie",
		},
	};
	return (
		<figure className="my-4 min-w-0">
			<DeferredChartCard artifact={artifact} />
			<details className="mt-2 text-sm">
				<summary className="cursor-pointer text-muted-foreground hover:text-foreground">
					View data table
				</summary>
				<section
					aria-label="Scrollable table"
					// biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll wide tables.
					tabIndex={0}
					className="focus-visible:ring-2 focus-visible:ring-ring overflow-x-auto"
				>
					<table className="mt-2 w-full text-left">
						<caption className="sr-only">{chart.title}</caption>
						<thead>
							<tr>
								<th scope="col">{axis}</th>
								{chart.series.map((name) => (
									<th
										key={name}
										scope="col"
										className="pl-3 text-right"
									>
										{name}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="divide-y divide-border">
							{chart.points.map(([label, ...values], i) => (
								<tr key={`${label}-${i}`}>
									<th
										scope="row"
										className="py-1 font-normal [overflow-wrap:anywhere]"
									>
										{label}
									</th>
									{values.map((value, j) => (
										<td
											key={fields[j]}
											className="pl-3 text-right tabular-nums"
										>
											{value}
										</td>
									))}
								</tr>
							))}
						</tbody>
					</table>
				</section>
			</details>
		</figure>
	);
});
