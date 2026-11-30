import { describe, expect, it } from "vitest";
import {
	createOrganizationContext,
	runWithTenantContext,
} from "../src/tenant-context";
import { getParentScopedFilter } from "../src/tenant-db";

describe("implementation evidence inherits the project's tenancy", () => {
	it("scopes organization reads to the project organization", () => {
		const filter = runWithTenantContext(
			createOrganizationContext("example-org", "example-user"),
			() => getParentScopedFilter("StoryImplementationCandidate"),
		);
		expect(filter).toEqual({ project: { organizationId: "example-org" } });
	});

	it("changes the project filter when the caller's organization changes", () => {
		const filter = runWithTenantContext(
			createOrganizationContext("other-org", "example-user"),
			() => getParentScopedFilter("StoryImplementationCandidate"),
		);
		expect(filter).toEqual({ project: { organizationId: "other-org" } });
	});
});
