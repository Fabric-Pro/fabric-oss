import { ActivityIcon, GitMergeIcon, GitPullRequestIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { workItemRun } from "../../lib/stories/work-item-run";

export function StoryRunLink({
	basePath,
	projectId,
	storyId,
	run,
}: {
	basePath: string;
	projectId: string;
	storyId: string;
	run: Parameters<typeof workItemRun>[0];
}) {
	const t = useTranslations("projectBrief");
	const action = workItemRun(run);
	if (!action || !run) {
		return null;
	}
	const Icon =
		action.kind === "pr"
			? GitPullRequestIcon
			: run.mergedAt
				? GitMergeIcon
				: ActivityIcon;
	const label =
		action.kind === "pr"
			? t("review", { number: action.number })
			: run.mergedAt
				? t("merged")
				: run.status === "FAILED" || run.status === "TERMINATED_STALE"
					? t("failedRun")
					: t("runActivity");
	return (
		<Link
			prefetch={false}
			className="inline-flex shrink-0 items-center gap-1 rounded-md bg-muted px-2 py-1.5 text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
			aria-label={label}
			href={{
				pathname: `${basePath}/projects/${projectId}`,
				query: {
					tab: "stories",
					loopStory: storyId,
					loopRun: action.id,
				},
			}}
		>
			<Icon className="size-3.5" aria-hidden />
			{action.kind === "pr" ? (
				<>
					<span className="hidden sm:inline">{label}</span>
					<span className="sm:hidden">PR #{action.number}</span>
				</>
			) : (
				label
			)}
		</Link>
	);
}
