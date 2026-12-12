"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@ui/components/table";
import { Loader2Icon, RefreshCwIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";

type Outcome = "QUEUED" | "REVIEWED" | "SKIPPED" | "FAILED" | "REJECTED";

/** The badge a delivery's result reads as. */
function outcomeStatus(
	outcome: Outcome,
): "info" | "success" | "warning" | "error" {
	switch (outcome) {
		case "QUEUED":
		case "SKIPPED":
			return "info";
		case "REVIEWED":
			return "success";
		case "REJECTED":
			return "warning";
		case "FAILED":
			return "error";
		default: {
			const unhandled: never = outcome;
			return unhandled;
		}
	}
}

function formatDate(value: Date | string): string {
	return new Intl.DateTimeFormat(undefined, {
		dateStyle: "medium",
		timeStyle: "short",
	}).format(new Date(value));
}

/**
 * Settings ▸ Testing — what became of each pull-request webhook delivery.
 *
 * Answers the question a team asks first when a pull request got no review:
 * did the delivery arrive, and if so why was nothing posted? The newest 200
 * deliveries per project are kept.
 */
export function PrReviewWebhookDeliveries({
	projectId,
}: {
	projectId: string;
}) {
	const t = useTranslations("projects.testCases.webhook.deliveryLog");
	const query = useInfiniteQuery(
		orpc.projects.qaSettings.webhook.pullRequestDeliveries.infiniteOptions({
			input: (cursor: string | undefined) => ({
				projectId,
				limit: 20,
				cursor,
			}),
			initialPageParam: undefined as string | undefined,
			getNextPageParam: (lastPage: {
				nextCursor: string | null;
			}): string | undefined => lastPage.nextCursor ?? undefined,
		}),
	);
	const items = useMemo(
		() => query.data?.pages.flatMap((page) => page.items) ?? [],
		[query.data],
	);

	const reason = (code: string) => {
		const key = `reasons.${code}`;
		return t.has(key) ? t(key) : code;
	};

	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h5 className="font-medium text-sm">{t("title")}</h5>
					<p className="mt-1 max-w-3xl text-muted-foreground text-xs">
						{t("description")}
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={query.isFetching}
					onClick={() => query.refetch()}
					className="gap-1.5"
				>
					<RefreshCwIcon className="size-4" aria-hidden="true" />
					{t("refresh")}
				</Button>
			</div>

			{query.isLoading ? (
				<div className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
					<Loader2Icon
						className="size-4 motion-safe:animate-spin"
						aria-hidden="true"
					/>
					{t("loading")}
				</div>
			) : query.isError ? (
				<p className="text-destructive text-xs" role="alert">
					{t("loadFailed")}
				</p>
			) : items.length === 0 ? (
				<p className="text-muted-foreground text-xs">{t("empty")}</p>
			) : (
				<div className="rounded-md border">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>{t("columns.received")}</TableHead>
								<TableHead>{t("columns.source")}</TableHead>
								<TableHead>
									{t("columns.pullRequest")}
								</TableHead>
								<TableHead>{t("columns.result")}</TableHead>
								<TableHead>{t("columns.why")}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{items.map((delivery) => (
								<TableRow key={delivery.id}>
									<TableCell className="whitespace-nowrap text-xs">
										{formatDate(delivery.receivedAt)}
									</TableCell>
									<TableCell className="text-xs">
										{delivery.provider === "AZURE_DEVOPS"
											? t("providers.azureDevOps")
											: t("providers.github")}
									</TableCell>
									<TableCell className="font-mono text-xs">
										{delivery.prNumber !== null
											? t("pullRequestLabel", {
													repo:
														delivery.repoLabel ??
														"—",
													number: delivery.prNumber,
												})
											: (delivery.repoLabel ?? "—")}
									</TableCell>
									<TableCell>
										<Badge
											status={outcomeStatus(
												delivery.outcome,
											)}
										>
											{t(`outcomes.${delivery.outcome}`)}
										</Badge>
									</TableCell>
									<TableCell className="text-xs">
										<span>{reason(delivery.reason)}</span>
										{delivery.detail && (
											<span className="block text-muted-foreground">
												{delivery.detail}
											</span>
										)}
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</div>
			)}

			{query.hasNextPage && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={query.isFetchingNextPage}
					onClick={() => query.fetchNextPage()}
				>
					{t("loadMore")}
				</Button>
			)}
		</div>
	);
}
