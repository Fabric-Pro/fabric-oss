import { describe, expect, it } from "vitest";
import {
	FUNCTION_TAG_LABELS,
	FUNCTION_TAG_ORDER,
	FUNCTION_TAG_VALUES,
} from "../function-tags";

describe("function-tags const", () => {
	it("has exactly the ten values", () => {
		expect([...FUNCTION_TAG_VALUES].sort()).toEqual([
			"ARCHITECT",
			"DESIGNER",
			"DEVELOPER",
			"DEVOPS_ENGINEER",
			"OTHER",
			"PRODUCT_CONTRIBUTOR",
			"PRODUCT_OWNER",
			"SDET_QA",
			"SME",
			"STAKEHOLDER",
		]);
	});
	it("labels cover every value and order lists every value once", () => {
		for (const v of FUNCTION_TAG_VALUES) {
			expect(FUNCTION_TAG_LABELS[v]).toBeTruthy();
		}
		expect([...FUNCTION_TAG_ORDER].sort()).toEqual(
			[...FUNCTION_TAG_VALUES].sort(),
		);
	});
	it("places DESIGNER after ARCHITECT and before SDET_QA in display order", () => {
		const order = [...FUNCTION_TAG_ORDER];
		expect(order.indexOf("DESIGNER")).toBe(order.indexOf("ARCHITECT") + 1);
		expect(order.indexOf("DESIGNER")).toBeLessThan(
			order.indexOf("SDET_QA"),
		);
	});
	it("places DEVOPS_ENGINEER after SDET_QA and before SME, and OTHER last", () => {
		const order = [...FUNCTION_TAG_ORDER];
		expect(order.indexOf("DEVOPS_ENGINEER")).toBe(
			order.indexOf("SDET_QA") + 1,
		);
		expect(order.indexOf("DEVOPS_ENGINEER")).toBeLessThan(
			order.indexOf("SME"),
		);
		expect(order.indexOf("OTHER")).toBe(order.length - 1);
		expect(order.indexOf("OTHER")).toBe(order.indexOf("STAKEHOLDER") + 1);
	});
	it("labels DESIGNER, DEVOPS_ENGINEER, and OTHER as expected", () => {
		expect(FUNCTION_TAG_LABELS.DESIGNER).toBe("Designer");
		expect(FUNCTION_TAG_LABELS.DEVOPS_ENGINEER).toBe("DevOps Engineer");
		expect(FUNCTION_TAG_LABELS.OTHER).toBe("Other");
	});
});
