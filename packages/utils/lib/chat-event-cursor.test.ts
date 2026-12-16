import fc from "fast-check";
import { expect, it } from "vitest";
import { chatEventCursorSchema } from "./chat-event-cursor";

it("accepts canonical positive signed 64-bit sequence numbers", () => {
	const max = BigInt("9223372036854775807");
	const cursor = { turnId: "turn", runId: "run" };
	fc.assert(
		fc.property(fc.bigInt({ min: BigInt(1), max }), (value) => {
			const sequence = value.toString();
			const input = { ...cursor, sequence };
			expect(chatEventCursorSchema.parse(input)).toEqual(input);
			for (const invalid of [
				"0",
				`0${sequence}`,
				`-${sequence}`,
				(max + value).toString(),
			]) {
				expect(
					chatEventCursorSchema.safeParse({
						...cursor,
						sequence: invalid,
					}).success,
				).toBe(false);
			}
		}),
		{ examples: [[BigInt(1)], [max]] },
	);
});
