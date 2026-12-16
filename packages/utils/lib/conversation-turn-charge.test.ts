import fc from "fast-check";
import { expect, it } from "vitest";
import { chargedConversationInputTokens } from "./conversation-turn-charge";

it("charges one token per started group of ten cached reads and full price for the rest", () => {
	const tokens = fc.integer({ min: 0, max: 1_000_000 });
	fc.assert(
		fc.property(tokens, tokens, (reads, uncached) => {
			const total = reads + uncached;
			const discounted = Math.floor((reads + 9) / 10);
			expect(chargedConversationInputTokens(total, reads + 0.5)).toBe(
				uncached + discounted,
			);
			expect(chargedConversationInputTokens(reads, total)).toBe(
				discounted,
			);
			expect(chargedConversationInputTokens(total, -reads)).toBe(total);
			expect(chargedConversationInputTokens(total, Number.NaN)).toBe(
				total,
			);
		}),
		{
			examples: [
				[0, 0],
				[9, 1],
				[10, 1],
				[11, 1],
			],
		},
	);
});
