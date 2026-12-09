"use client";

import { Loader2Icon } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useFollowPrototypeRun } from "./PrototypeRunWatcher";

/**
 * Above a prototype page while its next version is generated (Fizzy #2611).
 * The current version stays on screen and usable; when the run succeeds the
 * page is refreshed in place, and a failure shows the run's own message.
 */
export function PrototypeVersionBanner({
	projectId,
	runId,
	commentCount,
	onSucceeded,
	onFinished,
}: {
	projectId: string;
	runId: string;
	commentCount: number;
	onSucceeded: () => void;
	onFinished: () => void;
}) {
	const t = useTranslations("projects.stories.prototype");
	const active = useFollowPrototypeRun({
		projectId,
		runId,
		onSucceeded: () => {
			toast.success(t("iterate.succeeded"));
			onSucceeded();
		},
		onFinished,
	});

	if (!active) {
		return null;
	}
	return (
		<output
			aria-live="polite"
			data-testid="prototype-version-banner"
			className="flex items-center gap-2 rounded-lg border border-border bg-muted px-4 py-3 text-sm text-foreground"
		>
			<Loader2Icon
				className="size-4 shrink-0 motion-safe:animate-spin"
				aria-hidden
			/>
			{commentCount > 0
				? t("iterate.generating", { count: commentCount })
				: t("iterate.generatingFromNote")}
		</output>
	);
}
