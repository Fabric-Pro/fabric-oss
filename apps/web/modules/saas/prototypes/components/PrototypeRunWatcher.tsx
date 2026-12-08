"use client";

import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

const POLL_MS = 3000;

function isActive(status: string | undefined): boolean {
	return status === undefined || status === "PENDING" || status === "RUNNING";
}

/**
 * Follows one prototype run (Fizzy #2611): polls while it is in flight, opens
 * the page when it succeeds, and shows the run's own message when it fails.
 */
export function PrototypeRunWatcher({
	projectId,
	runId,
	onFinished,
}: {
	projectId: string;
	runId: string;
	onFinished: () => void;
}) {
	const t = useTranslations("projects.stories.prototype");
	const router = useRouter();
	const { basePath } = useOrganizationContext();
	const reported = useRef(false);

	const runQuery = useQuery({
		...orpc.prototypes.getRun.queryOptions({
			input: { projectId, runId },
		}),
		refetchInterval: (query) =>
			isActive(query.state.data?.status) ? POLL_MS : false,
	});
	const run = runQuery.data;

	useEffect(() => {
		if (!run || isActive(run.status) || reported.current) {
			return;
		}
		reported.current = true;
		if (run.status === "SUCCEEDED" && run.frameId) {
			toast.success(t("succeeded"));
			router.push(`${basePath}/pages/${run.frameId}?from=feature`);
		} else if (run.status === "FAILED") {
			toast.error(run.error ?? t("failed"));
		}
		onFinished();
	}, [run, basePath, router, onFinished, t]);

	if (!isActive(run?.status)) {
		return null;
	}
	return (
		<output
			aria-live="polite"
			className="flex items-center gap-1 text-xs text-muted-foreground"
		>
			<Loader2Icon className="size-3 motion-safe:animate-spin" />
			{t("generating")}
		</output>
	);
}
