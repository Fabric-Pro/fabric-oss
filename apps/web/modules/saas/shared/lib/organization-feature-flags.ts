import { getAllFlagsForOrganization } from "@repo/database";
import { cache } from "react";

// Server layouts share the same organization snapshot during a request.
export const getOrganizationFeatureFlags = cache(
	async (organizationId: string) =>
		getAllFlagsForOrganization(organizationId),
);
