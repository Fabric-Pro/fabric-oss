"use client";

/**
 * The project's default Overview refresh mode (Fizzy #2188): Determine from
 * Context, Recommend To Be, or Do Both (the mode of a project that never
 * chose one).
 *
 * Readable by everyone who reads the project; changeable only when the
 * Overview read says so (`refreshMode.canChange`, the project-admin rule the
 * server applies again). Changing it never starts a refresh. Mounted only
 * while the refresh is on for the organization, so no query fires otherwise.
 */

import {
	DEFAULT_OVERVIEW_REFRESH_MODE,
	OVERVIEW_REFRESH_MODES,
	type OverviewRefreshMode,
} from "@repo/utils/project-overview";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Card } from "@ui/components/card";
import { Label } from "@ui/components/label";
import { RadioGroup, RadioGroupItem } from "@ui/components/radio-group";
import { LockIcon, RefreshCwIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { toast } from "sonner";
import {
	projectOverviewQueryKey,
	useProjectOverview,
} from "./overview/useProjectOverview";

type Props = {
	projectId: string;
};

export function ProjectOverviewRefreshModeSettings({ projectId }: Props) {
	const t = useTranslations("projects.overviewRefresh");
	const ids = useId();
	const queryClient = useQueryClient();
	const overview = useProjectOverview(projectId);
	const refreshMode = overview.data?.refreshMode;
	const canChange = refreshMode?.canChange ?? false;
	const readOnlyId = `${ids}-read-only`;

	const mutation = useMutation({
		mutationFn: (mode: OverviewRefreshMode) =>
			orpcClient.projects.overview.setRefreshMode({ projectId, mode }),
		onSuccess: () => {
			toast.success(t("modeSetting.saved"));
			// Returned, so the mutation stays pending (and the saved mode stays
			// selected) until the reread lands, instead of snapping back to the
			// old mode in between.
			return queryClient.invalidateQueries({
				queryKey: projectOverviewQueryKey(projectId),
			});
		},
		onError: (error) => {
			toast.error(
				error instanceof Error && error.message
					? error.message
					: t("modeSetting.saveError"),
			);
		},
	});

	if (!refreshMode) {
		return null;
	}
	const selected = mutation.isPending
		? (mutation.variables ?? refreshMode.mode)
		: refreshMode.mode;

	return (
		<Card className="space-y-3.5 px-4 py-5 sm:px-6">
			<div className="flex min-w-0 gap-3.5">
				<div
					aria-hidden="true"
					className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background text-muted-foreground"
				>
					<RefreshCwIcon className="size-[18px]" />
				</div>
				<div className="min-w-0">
					<p
						id={`${ids}-title`}
						className="font-medium text-foreground text-sm"
					>
						{t("modeSetting.title")}
					</p>
					<p className="mt-1 max-w-2xl text-pretty text-muted-foreground text-sm">
						{t("modeSetting.description")}
					</p>
				</div>
			</div>
			<RadioGroup
				aria-labelledby={`${ids}-title`}
				aria-describedby={canChange ? undefined : readOnlyId}
				value={selected}
				disabled={!canChange || mutation.isPending}
				onValueChange={(value) => {
					const mode = value as OverviewRefreshMode;
					if (!canChange || mode === refreshMode.mode) {
						return;
					}
					mutation.mutate(mode);
				}}
				className="gap-3 sm:pl-[50px]"
			>
				{OVERVIEW_REFRESH_MODES.map((mode) => (
					<div key={mode} className="flex items-start gap-2.5">
						<RadioGroupItem
							id={`${ids}-${mode}`}
							value={mode}
							className="mt-0.5"
						/>
						<div className="min-w-0">
							<Label
								htmlFor={`${ids}-${mode}`}
								className="flex items-center gap-2"
							>
								{t(`modes.${mode}`)}
								{mode === DEFAULT_OVERVIEW_REFRESH_MODE ? (
									<Badge variant="info" className="font-sans">
										{t("modeSetting.defaultBadge")}
									</Badge>
								) : null}
							</Label>
							<p className="mt-0.5 text-muted-foreground text-xs">
								{t(`modeSetting.options.${mode}`)}
							</p>
						</div>
					</div>
				))}
			</RadioGroup>
			{!canChange ? (
				<p
					id={readOnlyId}
					className="flex items-center gap-1.5 text-muted-foreground text-xs sm:pl-[50px]"
				>
					<LockIcon aria-hidden="true" className="size-3" />
					{t("modeSetting.readOnly")}
				</p>
			) : null}
		</Card>
	);
}
