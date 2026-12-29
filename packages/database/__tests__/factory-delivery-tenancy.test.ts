import { expect, it } from "vitest";
import {
	createOrganizationContext,
	runWithTenantContext,
} from "../src/tenant-context";
import {
	getParentScopedFilter,
	mergeWithParentScopedFilter,
} from "../src/tenant-db";

it("scopes delivery lookups through the story's own project", () => {
	for (const organizationId of ["example-one", "example-two"]) {
		const filter = runWithTenantContext(
			createOrganizationContext(organizationId, "user"),
			() => getParentScopedFilter("FactoryDelivery"),
		);
		expect(filter).toEqual({ story: { project: { organizationId } } });
	}
});
it("limits guest access to invited projects and preserves the caller's filter", () => {
	const filter = runWithTenantContext(
		{
			...createOrganizationContext("example-org", "user"),
			allowedProjectIds: ["invited"],
		},
		() =>
			mergeWithParentScopedFilter("FactoryDelivery", {
				storyId: "example-story",
			}),
	);
	expect(filter).toEqual({
		AND: [
			{ storyId: "example-story" },
			{
				OR: [
					{ story: { project: { organizationId: "example-org" } } },
					{ projectId: { in: ["invited"] } },
				],
			},
		],
	});
});
