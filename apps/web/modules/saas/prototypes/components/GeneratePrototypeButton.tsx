"use client";

import { PROTOTYPE_FRAME_SOURCE_RUN_TYPE } from "@repo/utils/frame-surfaces";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { useFeatureFlag } from "@saas/shared/components/FeatureFlagProvider";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { ExternalLinkIcon, SparklesIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { GeneratePrototypeDialog } from "./GeneratePrototypeDialog";
import { PrototypeRunWatcher } from "./PrototypeRunWatcher";

/**
 * "Generate prototype" on a feature (Fizzy #2611). Hidden while the
 * PROTOTYPE_SANDBOX flag is off and for bugs, which the server refuses too.
 * On mount it picks up a run of the caller's still in flight on this feature,
 * so a reload keeps following it. Starting one needs edit rights on the
 * feature; the link to its latest prototype is for every reader.
 */
export function GeneratePrototypeButton({
	projectId,
	storyId,
	storyKind,
	canEdit,
}: {
	projectId: string;
	storyId: string;
	storyKind: string;
	canEdit: boolean;
}) {
	const t = useTranslations("projects.stories.prototype");
	const enabled = useFeatureFlag("PROTOTYPE_SANDBOX");
	const [open, setOpen] = useState(false);
	const [runId, setRunId] = useState<string | null>(null);
	const { basePath } = useOrganizationContext();
	const queryClient = useQueryClient();
	const available = enabled && storyKind !== "BUG";

	const latestOptions = orpc.frames.listForStory.queryOptions({
		input: {
			projectId,
			storyId,
			sourceRunType: PROTOTYPE_FRAME_SOURCE_RUN_TYPE,
			limit: 1,
		},
	});
	const latestQuery = useQuery({ ...latestOptions, enabled: available });
	const latest = latestQuery.data?.[0];

	const clearRun = useCallback(() => {
		setRunId(null);
		void queryClient.invalidateQueries({
			queryKey: latestOptions.queryKey,
		});
	}, [queryClient, latestOptions.queryKey]);

	const runsQuery = useQuery({
		...orpc.prototypes.listRuns.queryOptions({
			input: { projectId, storyId },
		}),
		enabled: available && canEdit,
		staleTime: Number.POSITIVE_INFINITY,
	});
	const adopted = useRef(false);
	useEffect(() => {
		if (adopted.current || !runsQuery.data) {
			return;
		}
		adopted.current = true;
		const active = runsQuery.data.find(
			(run) => run.status === "PENDING" || run.status === "RUNNING",
		);
		if (active) {
			setRunId((current) => current ?? active.id);
		}
	}, [runsQuery.data]);

	if (!available) {
		return null;
	}

	const latestLink = latest ? (
		<Button variant="ghost" size="sm" asChild>
			<Link href={`${basePath}/pages/${latest.id}?from=feature`}>
				<ExternalLinkIcon className="mr-1 size-4" />
				{t("openLatest")}
			</Link>
		</Button>
	) : null;

	if (!canEdit) {
		return latestLink;
	}

	return (
		<>
			{latestLink}
			{runId ? (
				<PrototypeRunWatcher
					projectId={projectId}
					runId={runId}
					onFinished={clearRun}
				/>
			) : (
				<Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
					<SparklesIcon className="mr-1 size-4" />
					{t("button")}
				</Button>
			)}
			<GeneratePrototypeDialog
				open={open}
				onOpenChange={setOpen}
				projectId={projectId}
				storyId={storyId}
				onStarted={setRunId}
			/>
		</>
	);
}
