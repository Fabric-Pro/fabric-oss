import { expect, it } from "vitest";
import { automationTemplateScope } from "../prisma/queries/lib/automation-template-scope";

const org = {
	organizationId: "org-a",
	organization: { members: { some: { userId: "reader" } } },
};
it("checks current membership and organization for every access mode", () => {
	expect(automationTemplateScope("org-a", "reader")).toEqual({
		...org,
		OR: [{ userId: "reader" }, { isPublic: true }],
	});
	expect(automationTemplateScope("org-a", "reader", "shared")).toEqual({
		...org,
		isPublic: true,
	});
	expect(automationTemplateScope("org-a", "reader", "private")).toEqual({
		...org,
		isPublic: false,
		userId: "reader",
	});
	expect(automationTemplateScope("org-a", "reader", "owned")).toEqual({
		...org,
		userId: "reader",
	});
});
it("matches nothing without both organization and actor", () => {
	for (const args of [
		[undefined, "reader"],
		["org-a", ""],
		[null, "reader"],
	] as const) {
		expect(automationTemplateScope(args[0], args[1])).toEqual({
			organizationId: { in: [] },
		});
	}
});
