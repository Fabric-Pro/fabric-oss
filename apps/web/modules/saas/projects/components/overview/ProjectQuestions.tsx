"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { errorStatusCode } from "./overview-copy";

export function ProjectQuestions({
	projectId,
	basePath,
}: {
	projectId: string;
	basePath: string;
}) {
	const t = useTranslations("projectBrief");
	const questions = useQuery({
		...orpc.projects.qaOpenQuestions.list.queryOptions({
			input: { projectId, status: "OPEN", limit: 3 },
		}),
		staleTime: 30000,
		retry: false,
	});
	// A project permission change can race an already mounted Overview.
	if (questions.isError && errorStatusCode(questions.error) === "FORBIDDEN") {
		return null;
	}
	return (
		<section aria-label={t("questions")} className="min-w-0">
			<div className="flex min-h-9 items-center justify-between gap-2 border-b border-border pb-1">
				<h2 className="text-sm font-semibold">{t("questions")}</h2>
				<Link
					href={`${basePath}/projects/${encodeURIComponent(projectId)}?tab=test-cases&seg=questions`}
					prefetch={false}
					className="inline-flex items-center gap-1 rounded-md px-2 py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					{t("testing")}
					<ArrowRightIcon className="size-3.5" aria-hidden />
				</Link>
			</div>
			{questions.isError ? (
				<p className="py-3 text-sm text-muted-foreground">
					{t("unavailable")}{" "}
					<button
						type="button"
						className="underline"
						onClick={() => void questions.refetch()}
					>
						{t("retry")}
					</button>
				</p>
			) : questions.isPending || !questions.data.items.length ? (
				<p className="py-3 text-sm text-muted-foreground">
					{questions.isPending ? t("loading") : t("noQuestions")}
				</p>
			) : (
				<ul className="divide-y divide-border">
					{questions.data.items.map((item) => (
						<li key={item.id} className="break-words py-3 text-sm">
							<span className="line-clamp-3">
								{item.question}
							</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
