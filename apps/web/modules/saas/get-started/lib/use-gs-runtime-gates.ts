"use client";

import { useProjectTabGates } from "@saas/projects/lib/project-tab-preferences";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { useMemo } from "react";
import type { GsRuntimeGates } from "./get-started-registry";

/**
 * The per-organization flags the Get Started registry cannot resolve itself,
 * read from the nearest FeatureFlagProvider. Shared by the Get Started drawer
 * and global search, so both offer exactly the same destinations.
 */
export function useGsRuntimeGates(): GsRuntimeGates {
	// Publishing Suite comes from the project tab gates, the same flag read
	// the tab bar uses, not a second one.
	const tabGates = useProjectTabGates();
	const todoList = useFeatureFlag("TODO_LIST");
	const glossyEdition = useFeatureFlag("GLOSSY_EDITION");
	const proposalArtifact = useFeatureFlag("PROPOSAL_ARTIFACT");
	const parlumeMeetings = useFeatureFlag("PARLUME_MEETINGS");
	const credentialManager = useFeatureFlag("CREDENTIAL_MANAGER");
	const reportSuite = useFeatureFlag("REPORT_SUITE_V2");
	const cloudDriveFolders = useFeatureFlag("CLOUD_DRIVE_FOLDERS");
	return useMemo(
		() => ({
			publishingSuite: tabGates.publishingSuiteEnabled,
			todoList,
			glossyEdition,
			proposalArtifact,
			parlumeMeetings,
			credentialManager,
			reportSuite,
			cloudDriveFolders,
		}),
		[
			tabGates,
			todoList,
			glossyEdition,
			proposalArtifact,
			parlumeMeetings,
			credentialManager,
			reportSuite,
			cloudDriveFolders,
		],
	);
}
