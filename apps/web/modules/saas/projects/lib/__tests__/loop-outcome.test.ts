import { expect, it } from "vitest";
import { outcomeExample } from "../loop-outcome";
import { loopEvidenceOf } from "../loop-runs";

const marker = "FABRIC_OUTCOME_V1 ";
const result = {
	caption: "Order of 12",
	first: 8,
	firstLabel: "available",
	second: 4,
	secondLabel: "backordered",
	description: "Four units need sourcing.",
};
const valid = marker + JSON.stringify(result);
function run({
	tail = valid,
	ok = true,
	command = `check ${marker}sample`,
	status = "verified",
	count = 1,
	stale = false,
} = {}) {
	const head = "b".repeat(40);
	const criteria = Array.from({ length: count }, (_, i) => ({
		id: String(i),
		text: "Report quantity",
		checks: [{ command, cwd: ".", timeoutSeconds: 60 }],
	}));
	const view = loopEvidenceOf(
		{
			head: stale ? "c".repeat(40) : head,
			summary: { total: count, verified: count },
			criteria: criteria.map(({ id }) => ({
				id,
				status,
				checks: [{ ok, tail }],
			})),
			checks: [],
			findings: [],
		},
		{ loop: { head, state: "done", criteria } },
	);
	return view && outcomeExample(view);
}
it("displays a single reported sample for a verified check", () =>
	expect(run()).toEqual(result));
it.each([
	{ stale: true },
	{ count: 2 },
	{ status: "judged" },
	{ ok: false },
	{ command: "test" },
	{ tail: "" },
	{ tail: `log ${valid}` },
	{ tail: valid + valid },
	{ tail: `${marker}{` },
	{ tail: marker + JSON.stringify({ ...result, first: -1 }) },
	{
		tail:
			marker +
			JSON.stringify({ ...result, caption: "https://example.com" }),
	},
	{ tail: marker + JSON.stringify({ ...result, second: 0, first: 0 }) },
])("falls back for %o", (opts) => expect(run(opts)).toBeNull());
