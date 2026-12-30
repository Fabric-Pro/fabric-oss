import { packDiscovery } from "@repo/ai/lib/stella-evidence";
import { expect, it } from "vitest";
import { countTokens } from "../chunking/tokenizer";
import { discoveryPassages } from "./discovery-passages";

const common =
	"The release checklist was reviewed by the delivery team last Friday.";
const left = {
	chunkIndex: 1,
	content: `Proposed. ${common}`,
	score: 0.7,
	id: "a",
};
const right = {
	chunkIndex: 2,
	content: `${common} Accepted.`,
	score: 0.9,
	id: "a",
};
it("orders merged neighbors by the best retrieval rank and keeps other sources separate", () => {
	const other = { ...left, id: "b" };
	const rows = discoveryPassages(
		[right, other, left, left],
		(row) => row.id,
		1000,
	);
	expect(rows).toEqual([
		{ ...left, content: `Proposed. ${common} Accepted.`, score: 0.9 },
		other,
	]);
	expect(left.content).toBe(`Proposed. ${common}`);
});
it("keeps missing positions, nonadjacent matches, short overlaps and oversized joins separate", () => {
	for (const b of [
		{ ...right, chunkIndex: undefined },
		{ ...right, chunkIndex: 3 },
		{ ...right, content: "Friday. Accepted." },
	]) {
		expect(
			discoveryPassages([b, left], (row) => row.id, 1000),
		).toHaveLength(2);
	}
	expect(discoveryPassages([right, left], (row) => row.id, 80)).toHaveLength(
		2,
	);
});

it("packs all six decisions with fewer tokens than the raw overlapping search hits", () => {
	const overlaps = Array.from(
		{ length: 5 },
		(_, i) =>
			` Section ${i}. When returning to the order list, the store must load only the active user's previously applied filters. Reviewers verify that preferences follow the current account and that changes do not overwrite another user's settings. End of section ${i}. `,
	);
	const facts = [
		"Keep the selected store.",
		"Restore the last date range.",
		"Remember order status.",
		"Reset clears all three filters.",
		"Treat an empty value as the default.",
		"Switching users clears the previous view.",
	];
	const hits = facts.map((fact, i) => ({
		chunkIndex: i,
		score: 1 - i / 10,
		sourceId: "orders",
		title: "Order review",
		content: (overlaps[i - 1] ?? "") + fact + (overlaps[i] ?? ""),
	}));
	const pack = (rows: typeof hits) =>
		packDiscovery(rows, 5000, "order filters");
	const before = pack(hits);
	const after = pack(discoveryPassages(hits, (row) => row.sourceId, 5000));
	expect(after.discoverySourceIds).toEqual(["orders"]);
	for (const fact of facts) {
		expect(after.context).toContain(fact);
		expect(before.context).toContain(fact);
	}
	const raw = countTokens(before.context);
	const packed = countTokens(after.context);
	expect(packed).toBeLessThan(raw);
});

it.each([500, 750])(
	"retains two full-size windows with a single copy of their %i-character overlap",
	(length) => {
		const shared = "Shared decision. ".padEnd(length, "x");
		const first = { ...left, content: "A".repeat(3000 - length) + shared };
		const second = {
			...right,
			content: shared + "B".repeat(3000 - length),
		};
		for (const order of [
			[first, second],
			[second, first],
		]) {
			const result = discoveryPassages(order, (p) => p.id, 1400);
			expect(result).toHaveLength(2);
			expect(result.find((p) => p.chunkIndex === 2)).toEqual(second);
			expect(result.find((p) => p.chunkIndex === 1)?.content).toBe(
				"A".repeat(3000 - length),
			);
		}
	},
);
