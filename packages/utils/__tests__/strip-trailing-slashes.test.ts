import fc from "fast-check";
import { expect, it } from "vitest";
import { stripTrailingSlashes } from "../strip-trailing-slashes";

it("removes only trailing separators in linear time", () => {
	for (const value of [
		"",
		"/",
		"///",
		"https://example.com/v1///",
		"a/b",
		"a/\n",
	]) {
		expect(stripTrailingSlashes(value)).toBe(value.replace(/\/+$/, ""));
	}
	const input = `${"/".repeat(50_000)}x`;
	const start = performance.now();
	expect(stripTrailingSlashes(input)).toBe(input);
	expect(performance.now() - start).toBeLessThan(250);
});

it("preserves internal separators and removes the full trailing run", () => {
	fc.assert(
		fc.property(
			fc.array(fc.string(), { minLength: 2 }),
			fc.integer({ min: 0, max: 100 }),
			(parts, count) => {
				const path = `${parts.join("/")}x`;
				const suffix = "/".repeat(count);
				expect(stripTrailingSlashes(path + suffix)).toBe(path);
				expect(stripTrailingSlashes(suffix)).toBe("");
			},
		),
	);
});
