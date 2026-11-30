import { descriptionToText } from "@repo/utils/adf-text";
import { convertConfluenceXhtmlToMarkdown } from "@repo/utils/confluence-storage-markdown";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery } from "@tanstack/react-query";
import { DropdownMenuLabel } from "@ui/components/dropdown-menu";
import { stripMarkdown } from "@ui/lib/strip-markdown";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import type { UserStory } from "../../lib/stories/types";
import { isFabricBackLink } from "../../lib/story-content";

const SUMMARY_LIMIT = 240;
const DESCRIPTION_READ_LIMIT = 4_000;
// The normal story create/update procedures accept up to 200,000 characters.
const STRUCTURED_DESCRIPTION_LIMIT = 200_000;
const HTML_START = /^<\/?[a-z][a-z0-9]*(?:\s[^>]*)?\/?>/i;
const GENERATED_DESCRIPTION_LINE =
	/^(?:View in Fabric|## Attachments|_⚠ \d+ images? couldn't be attached from (?:Slack|Teams) — open the thread to view\._)$/;

function previewSummary(source: string | null | undefined) {
	const text = stripMarkdown(source);
	const characters = Array.from(text);
	if (characters.length <= SUMMARY_LIMIT) {
		return text;
	}

	const prefix = characters.slice(0, SUMMARY_LIMIT - 1).join("");
	const wordBreak = prefix.lastIndexOf(" ");
	return `${wordBreak > 0 ? prefix.slice(0, wordBreak) : prefix}…`;
}

function readDescriptionText(description: string | null | undefined) {
	const raw = description?.trim() ?? "";
	if (raw.startsWith("{")) {
		const footerStart = raw.lastIndexOf("\n") + 1;
		const document = isFabricBackLink(raw.slice(footerStart))
			? raw.slice(0, footerStart).trimEnd()
			: raw;
		if (document.length > STRUCTURED_DESCRIPTION_LIMIT) {
			return null;
		}
		try {
			return descriptionToText(JSON.parse(document)) ?? raw;
		} catch {
			// A plain-text description can also start with a brace.
		}
	}
	return raw;
}

function descriptionExcerpt(description: string | null | undefined) {
	const text = readDescriptionText(description);
	if (text === null) {
		return null;
	}
	const source = text.slice(0, DESCRIPTION_READ_LIMIT);
	const markdown = HTML_START.test(source)
		? convertConfluenceXhtmlToMarkdown(source)
		: source;
	const body = markdown
		.split("\n")
		.filter(
			(line) =>
				!isFabricBackLink(line) &&
				!GENERATED_DESCRIPTION_LINE.test(line.trim()),
		)
		.join("\n")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "")
		.replace(/<img\b[^<>]*\bdata-s3-key=["']story-media\/[^<>]*>/gi, "")
		.replace(/^\s*<img\b[^>]*>\s*$/gim, "");
	return previewSummary(body);
}

function StoryDescriptionPreview({
	projectId,
	storyId,
	organizationId,
}: {
	projectId: string;
	storyId: string;
	organizationId: string | null;
}) {
	const t = useTranslations("projects.stories.quickPreview");
	const { data, isPending, isError } = useQuery(
		orpc.projects.stories.get.queryOptions({
			input: { projectId, storyId, organizationId },
		}),
	);
	const body = data?.story.description;
	const excerpt = useMemo(() => descriptionExcerpt(body), [body]);
	if (isPending) {
		return t("loadingDescription");
	}
	if (isError || excerpt === null) {
		return t("descriptionLoadFailed");
	}
	if (!excerpt) {
		return t("noSummary");
	}

	return (
		<>
			<span className="block">{t("descriptionExcerptNotice")}</span>
			<span className="block">{excerpt}</span>
		</>
	);
}

export function StoryQuickPreview({
	id,
	story,
	projectId,
	organizationId,
}: {
	id: string;
	story: Pick<UserStory, "id" | "summaryDigest" | "hasDescription" | "tags">;
	projectId: string;
	organizationId: string | null;
}) {
	const t = useTranslations("projects.stories.quickPreview");
	const summary = previewSummary(story.summaryDigest);
	const tags = story.tags ?? [];

	return (
		<DropdownMenuLabel
			id={id}
			className="w-64 max-w-[85vw] space-y-2 font-normal"
			onClick={(event) => event.stopPropagation()}
			onMouseDown={(event) => {
				if (event.button === 1) {
					event.stopPropagation();
				}
			}}
		>
			<div>
				<p className="font-medium">{t("summary")}</p>
				<p
					aria-live="polite"
					className="text-muted-foreground [overflow-wrap:anywhere]"
				>
					{!summary && story.hasDescription ? (
						<StoryDescriptionPreview
							projectId={projectId}
							storyId={story.id}
							organizationId={organizationId}
						/>
					) : (
						summary || t("noSummary")
					)}
				</p>
			</div>
			<div>
				<p className="font-medium">{t("tags")}</p>
				{tags.length > 0 ? (
					<ul className="mt-1 flex flex-wrap gap-1">
						{tags.map((tag) => (
							<li
								key={tag.id}
								className="max-w-full rounded-full border border-border bg-muted px-2 py-0.5 text-xs [overflow-wrap:anywhere]"
							>
								{tag.value}
							</li>
						))}
					</ul>
				) : (
					<p className="text-muted-foreground">{t("noTags")}</p>
				)}
			</div>
		</DropdownMenuLabel>
	);
}
