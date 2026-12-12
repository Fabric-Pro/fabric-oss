"use client";

/**
 * The state of the Overview refresh (Fizzy #2188): in progress, refused at
 * the start, or failed, with a retry for people who may refresh.
 *
 * A failed run changed nothing, so the failure is shown beside the content,
 * never in place of it. The live region stays mounted and only its text
 * changes, so a screen reader hears the run start, finish or fail.
 */

import type { OverviewRunSummary } from "@repo/api/modules/projects/lib/overview/view-schema";
import { Button } from "@ui/components/button";
import { AlertTriangleIcon, Loader2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { runErrorKey } from "./overview-copy";
import type { RefreshAnnouncement } from "./useOverviewRefreshRun";

type Props = {
	isRunning: boolean;
	/** A failed attempt newer than the last completed refresh. */
	failedRun: OverviewRunSummary | null;
	neverRefreshed: boolean;
	/** A key under `projects.overviewRefresh` for a refused start. */
	startError: string | null;
	announcement: RefreshAnnouncement;
	canRetry: boolean;
	/** A start is in flight: Try again waits for it. */
	isStarting: boolean;
	onRetry: () => void;
};

/** What the live region says: the run starting, finishing or failing. */
function spokenStatus(
	t: ReturnType<typeof useTranslations>,
	isRunning: boolean,
	announcement: RefreshAnnouncement,
): string {
	if (isRunning) {
		return t("runStatus.running");
	}
	if (announcement === "completed") {
		return t("runStatus.completed");
	}
	if (announcement === "failed") {
		return t("runStatus.failedAnnouncement");
	}
	return "";
}

/** The box both failure messages sit in. */
const RUN_ALERT_BOX =
	"rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm";

function RunAlertIcon() {
	return (
		<AlertTriangleIcon
			aria-hidden="true"
			className="mt-0.5 size-3.5 shrink-0 text-destructive"
		/>
	);
}

export function OverviewRunStatus({
	isRunning,
	failedRun,
	neverRefreshed,
	startError,
	announcement,
	canRetry,
	isStarting,
	onRetry,
}: Props) {
	const t = useTranslations("projects.overviewRefresh");

	const spoken = spokenStatus(t, isRunning, announcement);

	const showFailure = !isRunning && failedRun !== null;

	return (
		<div className="space-y-2">
			<output
				aria-live="polite"
				className="sr-only"
				data-testid="overview-refresh-live-region"
			>
				{spoken}
			</output>
			{isRunning ? (
				<p className="flex items-center gap-2 text-sm text-muted-foreground">
					<Loader2Icon
						aria-hidden="true"
						className="size-3.5 animate-spin"
					/>
					{t("runStatus.runningDetail")}
				</p>
			) : null}
			{startError ? (
				<p
					role="alert"
					className={`flex items-start gap-2 ${RUN_ALERT_BOX} text-foreground`}
				>
					<RunAlertIcon />
					{t(startError)}
				</p>
			) : null}
			{showFailure ? (
				<div
					className={`flex flex-wrap items-start justify-between gap-3 ${RUN_ALERT_BOX}`}
					data-testid="overview-refresh-failure"
				>
					<div className="flex min-w-0 items-start gap-2">
						<RunAlertIcon />
						<p className="text-foreground">
							<span className="block font-medium">
								{neverRefreshed
									? t("runStatus.failedFirst")
									: t("runStatus.failed")}
							</span>
							<span className="text-muted-foreground">
								{t(runErrorKey(failedRun.errorCode))}
							</span>
						</p>
					</div>
					{canRetry ? (
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={isStarting}
							onClick={onRetry}
						>
							{t("runStatus.retry")}
						</Button>
					) : null}
				</div>
			) : null}
		</div>
	);
}
