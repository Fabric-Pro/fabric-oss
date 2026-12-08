import { describe, expect, it } from "vitest";
import { prototypeDisclaimer, prototypeViewOf } from "../prototype-view";

describe("prototypeViewOf", () => {
	it("is set only for a page the prototype workflow wrote", () => {
		expect(
			prototypeViewOf({
				sourceRunType: "prototype",
				styleSource: "fabric-kit",
			}),
		).toEqual({ styleSource: "fabric-kit" });
		expect(
			prototypeViewOf({ sourceRunType: "MCP_GATEWAY" }),
		).toBeUndefined();
		expect(prototypeViewOf({ sourceRunType: null })).toBeUndefined();
	});
});

describe("prototypeDisclaimer", () => {
	it.each([
		["fabric-kit", "Prototype · sample data"],
		[
			"design-system",
			"Prototype · sample data · style from the project's design system",
		],
		[
			"default",
			"Prototype · sample data · default style, not your product's look",
		],
	])("names the %s style source", (styleSource, expected) => {
		expect(prototypeDisclaimer({ styleSource })).toBe(expected);
	});

	it("falls back to the generic line for a copy, which carries no style source", () => {
		expect(prototypeDisclaimer({ styleSource: null })).toBe(
			"Prototype · sample data · style may not match your product",
		);
		expect(prototypeDisclaimer({ styleSource: "unknown" })).toBe(
			"Prototype · sample data · style may not match your product",
		);
	});
});
