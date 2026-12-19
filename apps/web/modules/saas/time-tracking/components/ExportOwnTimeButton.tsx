"use client";

import { triggerBlobDownload } from "@saas/projects/lib/markdown-to-document";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { DownloadIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

export function ExportOwnTimeButton({
	organizationId,
	from,
	to,
	disabled,
}: {
	organizationId: string;
	from: string;
	to: string;
	disabled: boolean;
}) {
	const t = useTranslations("timeTracking.report");
	const download = useMutation({
		mutationFn: (input: {
			organizationId: string;
			from: string;
			to: string;
		}) => orpc.timeTracking.exportOwnTimeCsv.call(input),
		onSuccess: ({ filename, csv }) => {
			triggerBlobDownload(
				new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
				filename,
			);
		},
		onError: () => {
			toast.error(t("exportFailed"));
		},
	});
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			disabled={disabled || download.isPending}
			aria-busy={download.isPending}
			onClick={() => download.mutate({ organizationId, from, to })}
		>
			<DownloadIcon aria-hidden="true" />
			{t("exportCsv")}
		</Button>
	);
}
