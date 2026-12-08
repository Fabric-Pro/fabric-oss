/**
 * useDropboxAvailability Hook
 *
 * Whether Dropbox can be connected in this organization (Fizzy #2808):
 * document folders are on for it (`CLOUD_DRIVE_FOLDERS`) and the instance
 * has a Dropbox app (`integrations.oauth.isConfigured`, the same credential
 * resolution the connect flow uses). The Connections tile and the Dropbox
 * provider page both ask this, so they never disagree.
 */

"use client";

import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { orpcClient } from "@shared/lib/orpc-client";
import { useQuery } from "@tanstack/react-query";

/** Whether the instance has a Dropbox app, per organization. */
function dropboxConfiguredQueryKey(organizationId: string | null | undefined) {
	return ["oauth-configured", "DROPBOX", organizationId] as const;
}

export function useDropboxAvailability(
	organizationId: string | null | undefined,
): { available: boolean; isLoading: boolean; isError: boolean } {
	// Strictly a boolean: `enabled: undefined` would run the query.
	const checkConfigured =
		useFeatureFlag("CLOUD_DRIVE_FOLDERS") === true &&
		Boolean(organizationId);

	// A failed check is an error, retried and never cached as "not set up";
	// until it succeeds there is nothing to connect.
	const { data, isLoading, isError } = useQuery({
		queryKey: dropboxConfiguredQueryKey(organizationId),
		queryFn: () =>
			orpcClient.integrations.oauth.isConfigured({
				provider: "DROPBOX",
				organizationId,
			}),
		enabled: checkConfigured,
		staleTime: 60000,
	});

	return {
		available: checkConfigured && data?.configured === true,
		isLoading: checkConfigured && isLoading,
		isError: checkConfigured && isError,
	};
}
