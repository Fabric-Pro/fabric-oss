import { describe, expect, it } from "vitest";
import { implementationScopeHash } from "../src/implementation-scope";

const scope = {
	title: "Example feature",
	description: "Scope",
	acceptanceCriteria: "Result",
	kind: "FEATURE",
};

describe("implementation scope identity", () => {
	it("changes when any current requirement or work-item kind changes", () => {
		const original = implementationScopeHash(scope);
		for (const key of [
			"title",
			"description",
			"acceptanceCriteria",
			"kind",
		]) {
			expect(
				implementationScopeHash({ ...scope, [key]: "Changed" }),
			).not.toBe(original);
		}
		expect(implementationScopeHash({ ...scope })).toBe(original);
	});

	it("preserves null and empty criteria as different source states", () => {
		expect(
			implementationScopeHash({ ...scope, acceptanceCriteria: null }),
		).not.toBe(
			implementationScopeHash({ ...scope, acceptanceCriteria: "" }),
		);
	});
});
