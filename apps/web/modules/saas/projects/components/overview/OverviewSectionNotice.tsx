"use client";

/**
 * How the last completed refresh ended for one section (Fizzy #2188), with
 * the time of that refresh and a way to fix a missing source.
 *
 * Insufficient Context names each missing source and links to where it is
 * set up; a Brief too thin to recommend from links to the Brief editor.
 * Context still processing says nothing was concluded. Determined and Not
 * attempted render nothing. A link is shown only to someone who can act on
 * it: settings destinations to people who may change project settings, the
 * context uploader and the Brief editor to people who may edit the project.
 */

import type { OverviewView } from "@repo/api/modules/projects/lib/overview/view-schema";
import type { OverviewSection } from "@repo/utils/project-overview";
import { Button } from "@ui/components/button";
import { InfoIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import {
	INSUFFICIENT_CONTEXT_DESTINATION,
	INSUFFICIENT_CONTEXT_REASON_KEY,
	type NoticeDestination,
} from "./overview-copy";

export type NoticeAction = NoticeDestination | "brief";

type Props = {
	section: OverviewSection;
	sectionOutcomes: OverviewView["sectionOutcomes"];
	/** May change project settings (repository, code search). */
	canEditSettings: boolean;
	/** May edit the project (context, Brief). */
	canDecide: boolean;
	onAction: (action: NoticeAction) => void;
};

const ACTION_LABEL: Record<NoticeAction, string> = {
	repository: "notices.actions.repository",
	"code-search": "notices.actions.codeSearch",
	context: "notices.actions.context",
	brief: "notices.actions.brief",
};

export function OverviewSectionNotice({
	section,
	sectionOutcomes,
	canEditSettings,
	canDecide,
	onAction,
}: Props) {
	const t = useTranslations("projects.overviewRefresh");
	const format = useFormatter();
	const entry = sectionOutcomes?.outcomes[section];
	if (!sectionOutcomes || !entry) {
		return null;
	}
	const time = format.dateTime(sectionOutcomes.refreshedAt, {
		dateStyle: "medium",
		timeStyle: "short",
	});
	const mayAct = (action: NoticeAction) =>
		action === "repository" || action === "code-search"
			? canEditSettings
			: canDecide;

	const actionButton = (action: NoticeAction, key: string) =>
		mayAct(action) ? (
			<Button
				key={key}
				type="button"
				size="xs"
				variant="link"
				className="h-auto px-0"
				onClick={() => onAction(action)}
			>
				{t(ACTION_LABEL[action])}
			</Button>
		) : null;

	let body: ReactNode = null;
	switch (entry.outcome) {
		case "INSUFFICIENT_CONTEXT": {
			// One link per destination, even when two reasons share it.
			const shown = new Set<NoticeAction>();
			body = (
				<>
					<p>{t("notices.insufficientContext", { time })}</p>
					<ul className="mt-1 space-y-0.5">
						{entry.reasons.map((reason) => {
							const destination =
								INSUFFICIENT_CONTEXT_DESTINATION[reason];
							const first = !shown.has(destination);
							shown.add(destination);
							return (
								<li
									key={reason}
									className="flex flex-wrap items-center gap-x-2"
								>
									<span>
										{t(
											`notices.reasons.${INSUFFICIENT_CONTEXT_REASON_KEY[reason]}`,
										)}
									</span>
									{first
										? actionButton(destination, reason)
										: null}
								</li>
							);
						})}
					</ul>
				</>
			);
			break;
		}
		case "BRIEF_TOO_THIN":
			body = (
				<p className="flex flex-wrap items-center gap-x-2">
					<span>{t("notices.briefTooThin", { time })}</span>
					{actionButton("brief", "brief")}
				</p>
			);
			break;
		case "CONTEXT_PROCESSING":
			body = <p>{t("notices.contextProcessing", { time })}</p>;
			break;
		default:
			return null;
	}

	return (
		<div
			className="mt-2 flex items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
			data-testid={`overview-notice-${section}`}
		>
			<InfoIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
			<div className="min-w-0">{body}</div>
		</div>
	);
}
