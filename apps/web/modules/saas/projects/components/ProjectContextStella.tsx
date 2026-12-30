"use client";

import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { useRegisterFabricAgentPageView } from "@saas/agents/lib/agent-page-view";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { SparklesIcon } from "@saas/shared/components/icons/SparklesIcon";
import { Button } from "@ui/components/button";
import { useTranslations } from "next-intl";

export function ProjectContextStella({
	projectId,
	projectName,
	ready,
	processing,
	failed,
	selecting,
}: {
	projectId: string;
	projectName: string;
	ready: number;
	processing: number;
	failed: number;
	selecting: boolean;
}) {
	const launcher = useOptionalFabricAgentLauncher();
	const enabled = useFeatureFlag("UNIFIED_AGENT_INTERFACE");
	const t = useTranslations("contextBrief");
	// Avoid scraping the DOM on each change. It can include unrelated source
	// previews, unsent brief edits and the very excerpts already in the draft.
	useRegisterFabricAgentPageView(
		enabled && launcher
			? {
					projectId,
					text: `Project sources: ${ready} ready, ${processing} processing, ${failed} need attention. ${selecting ? "Source selection is open." : "Viewing the source library."}`,
				}
			: null,
	);
	if (selecting || !enabled || !launcher) {
		return null;
	}
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			className="gap-1.5 rounded-lg font-normal"
			onClick={() => {
				// Explicit context starts a new thread. Reopen this project's existing draft intact.
				if (launcher.launchContext?.projectId === projectId) {
					launcher.openLauncher();
				} else {
					launcher.openLauncher(
						{ projectId, projectName },
						{ send: false },
					);
				}
			}}
		>
			<SparklesIcon className="size-4" />
			{t("askProject")}
		</Button>
	);
}
