"use client";
import {
	type Evidence,
	readProjectEvidence,
} from "@saas/prompts/lib/project-evidence";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	useContext,
	useMemo,
} from "react";
import { DeferredResponse } from "../../../../../../components/ai-elements/deferred-response";
import { usePacedMarkdown } from "../../../../../../components/ai-elements/use-paced-markdown";
import { ProjectSourceReader } from "./ProjectSourceReader";
import { StellaLink } from "./StellaLink";
import { collectEvidence, type EvidenceProps } from "./StellaSources";

type ProjectTurn = {
	projectPrompt?: string | null;
	organizationId?: string | null;
	projectId?: string | null;
};

// Tool citations resolve by title. Only the current turn's exact Fabric
// attachment defines a stable numbering, including gaps for missing excerpts.
function citationRenderer(
	evidence: EvidenceProps,
	streaming: boolean,
	refs: Evidence["references"],
	organizationId?: string | null,
	projectId?: string | null,
) {
	const { entries, ambiguous } = collectEvidence(evidence);
	const citations = [
		...refs
			.filter((ref) => ref.excerpt && ref.focusMatched !== false)
			.map((reference) => ({
				entry: {
					id: reference.revision,
					title: reference.title,
					excerpt: reference.excerpt,
				},
				index: reference.citation - 1,
				marker: `[${reference.citation}]`,
				reference,
			})),
		...entries
			.flatMap((entry, i) => [
				{
					entry,
					index: i,
					marker: `(${entry.title})`,
					reference: undefined,
				},
				{
					entry,
					index: i,
					marker: `[${entry.title}]`,
					reference: undefined,
				},
			])
			.filter(
				({ entry }) =>
					!ambiguous.has(entry.title) &&
					(!refs.length || !/^\d+$/.test(entry.title)),
			),
	].sort((a, b) => b.marker.length - a.marker.length);
	if (!citations.length) {
		return;
	}
	return (text: string) => {
		const nodes: ReactNode[] = [];
		let last = 0;
		for (const match of text.matchAll(/[([]/g)) {
			if (match.index < last) {
				continue;
			}
			const hit = citations.find(({ marker }) =>
				text.startsWith(marker, match.index),
			);
			if (
				!hit ||
				(hit.reference &&
					/[\p{L}\p{N}_$]$/u.test(
						text.slice(Math.max(0, match.index - 2), match.index),
					))
			) {
				continue;
			}
			// A trailing [title] can still become a Markdown link on
			// the next packet. Never present its label as a verified source.
			if (
				hit.marker.startsWith("[") &&
				streaming &&
				match.index + hit.marker.length === text.length
			) {
				continue;
			}
			const { entry, index } = hit;
			// The list below numbers tool sources separately. Keep their names
			// visible when project numbers already occupy this answer.
			const byName = refs.length > 0 && !hit.reference;
			nodes.push(
				text.slice(last, match.index),
				<Popover
					key={JSON.stringify([
						organizationId,
						projectId,
						entry.id,
						entry.title,
						match.index,
						hit.reference?.offset,
						hit.reference?.excerpt?.length,
					])}
				>
					<PopoverTrigger asChild>
						<button
							type="button"
							aria-label={`Source ${index + 1}, ${entry.title}`}
							className="mx-0.5 inline-flex min-h-5 min-w-5 cursor-pointer items-center justify-center rounded-md bg-muted px-1 align-middle font-medium text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
						>
							{byName ? (
								<span className="max-w-36 truncate">
									{entry.title}
								</span>
							) : (
								index + 1
							)}
						</button>
					</PopoverTrigger>
					<PopoverContent
						aria-label="Source preview"
						collisionPadding={12}
						className="grid max-h-[min(24rem,70dvh)] w-96 max-w-[calc(100vw-2rem)] grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 overflow-auto text-sm [overflow-wrap:anywhere]"
					>
						<p className="text-xs text-muted-foreground">
							Source {index + 1}
						</p>
						<p className="col-span-full font-medium">
							{entry.title}
						</p>
						{hit.reference && organizationId && projectId ? (
							<ProjectSourceReader
								reference={hit.reference}
								organizationId={organizationId}
								projectId={projectId}
							/>
						) : entry.excerpt ? (
							<p className="col-span-full whitespace-pre-wrap text-muted-foreground">
								{entry.excerpt}
							</p>
						) : (
							<p className="col-span-full text-muted-foreground">
								No excerpt available for this source.
							</p>
						)}
					</PopoverContent>
				</Popover>,
			);
			last = match.index + hit.marker.length;
		}
		return last ? [...nodes, text.slice(last)] : text;
	};
}

// Streamdown retains blocks whose text has not changed. Let those blocks
// observe later evidence (and withdrawals) without remounting the answer.
const CitationContext =
	createContext<ReturnType<typeof citationRenderer>>(undefined);
function CitedText({ text }: { text: string }) {
	const render = useContext(CitationContext);
	return render ? render(text) : text;
}
function renderCitedText(text: string) {
	return <CitedText text={text} />;
}

export function StellaResponse({
	projectPrompt,
	projectId,
	organizationId,
	evidence,
	children,
	components,
	...props
}: ComponentProps<typeof DeferredResponse> &
	ProjectTurn & { evidence?: EvidenceProps }) {
	const renderers = useMemo(
		() => ({ ...components, a: StellaLink }),
		[components],
	);
	const { sources, calls, steps, liveCalls } = evidence ?? {};
	const refs = useMemo(
		() =>
			projectPrompt
				? (readProjectEvidence(projectPrompt)?.evidence.references ??
					[])
				: [],
		[projectPrompt],
	);
	const renderCitation = useMemo(
		() =>
			sources || calls || steps || liveCalls || refs.length
				? citationRenderer(
						{ sources, calls, steps, liveCalls },
						!!props.streaming,
						refs,
						organizationId,
						projectId,
					)
				: undefined,
		[
			sources,
			calls,
			steps,
			liveCalls,
			props.streaming,
			refs,
			organizationId,
			projectId,
		],
	);
	const text = usePacedMarkdown(children, props.streaming);
	return (
		<CitationContext.Provider value={renderCitation}>
			<DeferredResponse
				renderProse={renderCitation ? renderCitedText : undefined}
				animateWords
				components={renderers}
				{...props}
			>
				{text}
			</DeferredResponse>
		</CitationContext.Provider>
	);
}
