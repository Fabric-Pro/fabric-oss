import { z } from "zod";
import type { LoopEvidenceView } from "./loop-runs";

// An approved check must opt in explicitly. Display only the typed sample,
// never unstructured output or instructions from the reviewer.
const marker = "FABRIC_OUTCOME_V1 ";
const words = (max: number) =>
	z
		.string()
		.trim()
		.min(1)
		.max(max)
		.regex(/^[\p{L}\p{M}\p{N} ,.'’()-]+$/u);
const example = z
	.strictObject({
		caption: words(64),
		first: z.number().int().nonnegative().max(999999999),
		second: z.number().int().nonnegative().max(999999999),
		firstLabel: words(20),
		secondLabel: words(20),
		description: words(140),
	})
	.refine(
		(value) =>
			value.first + value.second > 0 &&
			value.firstLabel !== value.secondLabel,
	);

export function outcomeExample(view: LoopEvidenceView) {
	if (
		view.unlinked ||
		view.criteria.length !== view.summary.total ||
		new Set(view.criteria.map((c) => c.id)).size !== view.criteria.length ||
		view.criteria.some(
			(c) => c.status !== "verified" && c.status !== "judged",
		)
	) {
		return null;
	}
	const checks = view.criteria
		.flatMap((c) => (c.status === "verified" ? c.checks : []))
		.filter(
			(check) =>
				check.ok &&
				check.command.includes(marker) &&
				check.tail?.includes(marker),
		);
	if (checks.length !== 1) {
		return null;
	}
	const tail = checks[0]?.tail;
	if (!tail || tail.length >= 500 || !tail.startsWith(marker)) {
		return null;
	}
	try {
		return (
			example.safeParse(JSON.parse(tail.slice(marker.length))).data ??
			null
		);
	} catch {
		return null;
	}
}
