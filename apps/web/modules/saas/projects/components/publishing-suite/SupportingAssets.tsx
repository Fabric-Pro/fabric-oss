"use client";

import { ORPCError } from "@orpc/client";
import type { ApiRouterClient } from "@repo/api/orpc/router";
import {
	assetIsRestricted,
	normalizeAssetLabel,
} from "@repo/utils/publishing-asset-clamp";
import { walkthroughScriptDraftSchema } from "@repo/utils/publishing-walkthrough-script";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Textarea } from "@ui/components/textarea";
import { type FormEvent, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { readCaseStudyDocument } from "./CaseStudyPanel";
import type { TopicDraftState } from "./GenerationTabs";
import { readNewsletterBlurbDocument } from "./NewsletterBlurbPanel";
import type { PlanningAnalysisDocument } from "./planning-analysis-content";
import { readWalkthroughStillLabels } from "./still-opportunities";
import { POST_TYPE_LABELS } from "./topic-shared";
import { readWebinarScriptDocument } from "./WebinarScriptPanel";

const suite = orpc.projects.publishingSuite;

type Asset = Awaited<
	ReturnType<
		ApiRouterClient["projects"]["publishingSuite"]["listSupportingAssets"]
	>
>["assets"][number];
type AvailableAttachment = NonNullable<
	Awaited<
		ReturnType<
			ApiRouterClient["projects"]["publishingSuite"]["listSupportingAssets"]
		>
	>["availableAttachments"]
>[number];
const statusLabels: Record<Asset["status"], string> = {
	CANDIDATE: "Candidate",
	NEEDS_APPROVAL: "Needs approval",
	CONTEXT_ONLY: "Context only",
	INTERNAL_ONLY: "Internal only",
	NEEDS_CLEANUP: "Needs cleanup / crop / annotation",
	DO_NOT_USE_EXTERNALLY: "Do not use externally",
	CONFIRMED: "Confirmed for use",
	REJECTED: "Rejected",
};
const typeLabels: Record<Asset["type"], string> = {
	ATTACHMENT: "Attachment",
	COMMENT: "Feature comment",
	DOCUMENT: "Document",
	LINK: "Link",
	QUOTE: "Quote",
	STILL: "Candidate still source",
	TRANSCRIPT: "Transcript",
};
const errorToast = (error: Error) => toast.error(error.message);

export interface SupportingAssetScope {
	projectId: string;
	organizationId: string | null;
	topicId: string;
}

async function getReference(scope: SupportingAssetScope, assetId: string) {
	const asset =
		await orpcClient.projects.publishingSuite.referenceSupportingAsset({
			...scope,
			assetId,
		});
	const url = new URL(window.location.pathname, window.location.origin);
	url.hash = asset.anchor;
	const label = asset.label
		.replace(/[\\[\]<>]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return `[${label || "Supporting asset"}](${url.href})`;
}

export function SupportingAssetPicker({
	scope,
	onInsert,
}: {
	scope: SupportingAssetScope;
	onInsert: (reference: string) => void;
}) {
	const options = useQuery(
		suite.listSupportingAssets.queryOptions({ input: scope }),
	);
	const [selected, setSelected] = useState("");
	const selectId = useId();
	const insert = useMutation({
		mutationFn: (id: string) => getReference(scope, id),
		onSuccess: onInsert,
		onError: errorToast,
	});
	const confirmed =
		options.data?.assets.filter(
			(asset) => asset.status === "CONFIRMED" && asset.canConfirm,
		) ?? [];
	const activeSelection = confirmed.find((asset) => asset.id === selected);
	if (confirmed.length === 0) {
		return null;
	}
	return (
		<div className="flex flex-wrap items-center gap-2">
			<label className="text-sm" htmlFor={selectId}>
				Confirmed asset
			</label>
			<select
				id={selectId}
				value={activeSelection?.id ?? ""}
				onChange={(event) => setSelected(event.target.value)}
				className="rounded-md border bg-background px-2 py-1 text-sm"
			>
				<option value="">Choose an asset</option>
				{confirmed.map((asset) => (
					<option key={asset.id} value={asset.id}>
						{asset.label}
					</option>
				))}
			</select>
			<Button
				type="button"
				variant="outline"
				disabled={!activeSelection || insert.isPending}
				onClick={() =>
					activeSelection && insert.mutate(activeSelection.id)
				}
			>
				Insert reference
			</Button>
		</div>
	);
}

export function SupportingAssets({
	scope,
	canEdit,
	analysis,
	drafts,
}: {
	scope: SupportingAssetScope;
	canEdit: boolean;
	analysis: PlanningAnalysisDocument | null;
	drafts: readonly TopicDraftState[];
}) {
	const queryClient = useQueryClient();
	const [showRejected, setShowRejected] = useState(false);
	const assetsQuery = useQuery(
		suite.listSupportingAssets.queryOptions({
			input: { ...scope, includeAvailableAttachments: canEdit },
		}),
	);
	const refresh = () =>
		queryClient.invalidateQueries({
			queryKey: suite.listSupportingAssets.key(),
		});
	const discover = useMutation(
		suite.discoverSupportingAssets.mutationOptions({
			onSuccess: async ({ added }) => {
				await refresh();
				toast.success(
					added
						? `${added} candidate assets added.`
						: "No new accessible candidates found.",
				);
			},
			onError: errorToast,
		}),
	);
	const assets = assetsQuery.data?.assets ?? [];
	const visible = assets.filter(
		(asset) => showRejected || asset.status !== "REJECTED",
	);
	useEffect(() => {
		const target = window.location.hash.slice(1);
		if (target.startsWith("confirmed-asset-")) {
			document.getElementById(target)?.scrollIntoView();
		}
	}, [assetsQuery.data]);
	return (
		<section
			id="supporting-assets"
			className="space-y-4 border-t py-6"
			aria-labelledby="supporting-assets-title"
		>
			<h2 id="supporting-assets-title" className="font-semibold">
				Supporting Assets
			</h2>
			<p className="text-muted-foreground text-sm">
				Review the source and audience before confirming an asset.
				Confirmed references open in Fabric for readers with access.
			</p>
			{canEdit && (
				<div className="flex flex-wrap items-start gap-3">
					<Button
						type="button"
						variant="outline"
						disabled={discover.isPending}
						onClick={() => discover.mutate(scope)}
					>
						{discover.isPending
							? "Finding candidates…"
							: "Find candidates"}
					</Button>
					<AttachAsset scope={scope} onAttached={refresh} />
					<AttachExistingFile
						scope={scope}
						attachments={
							assetsQuery.data?.availableAttachments ?? []
						}
						onAttached={refresh}
					/>
				</div>
			)}
			{assetsQuery.isError ? (
				<p role="status" className="text-sm">
					Supporting assets are unavailable.
				</p>
			) : assetsQuery.isLoading ? (
				<p role="status" className="text-sm">
					Loading supporting assets…
				</p>
			) : visible.length === 0 ? (
				<p className="text-muted-foreground text-sm">
					No supporting assets to display.
				</p>
			) : (
				<ul className="space-y-2">
					{visible.map((asset) => (
						<AssetRow
							key={asset.id}
							scope={scope}
							asset={asset}
							canEdit={canEdit}
							onReviewed={refresh}
						/>
					))}
				</ul>
			)}
			{assets.some((asset) => asset.status === "REJECTED") && (
				<Button
					aria-pressed={showRejected}
					type="button"
					variant="outline"
					onClick={() => setShowRejected(!showRejected)}
				>
					{showRejected
						? "Hide rejected assets"
						: "Show rejected assets"}
				</Button>
			)}
			<StillCapture
				scope={scope}
				canEdit={canEdit}
				analysis={analysis}
				drafts={drafts}
				assets={assets}
				assetsReady={!!assetsQuery.data && !assetsQuery.isError}
				onCaptured={refresh}
			/>
		</section>
	);
}

function AttachExistingFile({
	scope,
	attachments,
	onAttached,
}: {
	scope: SupportingAssetScope;
	attachments: AvailableAttachment[];
	onAttached: () => Promise<void>;
}) {
	const id = useId();
	const [selected, setSelected] = useState("");
	const selectedAttachment = attachments.find(
		(attachment) => attachment.id === selected,
	);
	const attach = useMutation(
		suite.attachSupportingAsset.mutationOptions({
			onSuccess: async () => {
				await onAttached();
				setSelected("");
				toast.success("File attached for review.");
			},
			onError: async (error) => {
				if (error instanceof ORPCError && error.code === "NOT_FOUND") {
					setSelected("");
					await onAttached();
				}
				errorToast(error);
			},
		}),
	);
	return (
		<details className="rounded-md border px-3 py-2 text-sm">
			<summary className="cursor-pointer font-medium">
				Attach existing file
			</summary>
			<form
				className="mt-3 grid gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					if (selectedAttachment) {
						attach.mutate({
							...scope,
							label: selectedAttachment.filename.slice(0, 180),
							notes: "",
							source: {
								type: "ATTACHMENT",
								id: selectedAttachment.id,
							},
						});
					}
				}}
			>
				<label htmlFor={`${id}-file`}>Feature Item file</label>
				<select
					id={`${id}-file`}
					value={selectedAttachment?.id ?? ""}
					onChange={(event) => setSelected(event.target.value)}
					className="max-w-full rounded-md border bg-background p-2"
					required
				>
					<option value="">
						Choose a file from a linked Feature Item
					</option>
					{attachments.map((attachment) => (
						<option key={attachment.id} value={attachment.id}>
							{attachment.workItem} · {attachment.filename}
						</option>
					))}
				</select>
				<p className="text-muted-foreground">
					To add a new file, upload it on a linked Feature Item first.
				</p>
				<Button
					type="submit"
					disabled={!selectedAttachment || attach.isPending}
				>
					Attach selected file
				</Button>
			</form>
		</details>
	);
}

function AttachAsset({
	scope,
	onAttached,
}: {
	scope: SupportingAssetScope;
	onAttached: () => Promise<void>;
}) {
	const [type, setType] = useState<"LINK" | "QUOTE">("LINK");
	const id = useId();
	const attach = useMutation(
		suite.attachSupportingAsset.mutationOptions({
			onSuccess: onAttached,
			onError: errorToast,
		}),
	);
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = event.currentTarget;
		const fields = new FormData(form);
		const value = String(fields.get("source") ?? "");
		const source =
			type === "LINK" ? { type, url: value } : { type, quote: value };
		attach.mutate(
			{
				...scope,
				label: String(fields.get("label") ?? ""),
				notes: "",
				source,
			},
			{ onSuccess: () => form.reset() },
		);
	}
	return (
		<details className="rounded-md border px-3 py-2 text-sm">
			<summary className="cursor-pointer font-medium">
				Attach link or quote
			</summary>
			<form onSubmit={submit} className="mt-3 grid gap-2">
				<label htmlFor={`${id}-label`}>Name</label>
				<Input
					id={`${id}-label`}
					name="label"
					maxLength={180}
					required
				/>
				<label htmlFor={`${id}-type`}>Asset type</label>
				<select
					id={`${id}-type`}
					className="rounded-md border bg-background p-2"
					value={type}
					onChange={(event) =>
						setType(
							event.target.value === "QUOTE" ? "QUOTE" : "LINK",
						)
					}
				>
					<option value="LINK">Link</option>
					<option value="QUOTE">Quote</option>
				</select>
				<label htmlFor={`${id}-source`}>
					{type === "LINK" ? "Link address" : "Quote"}
				</label>
				{type === "LINK" ? (
					<Input
						id={`${id}-source`}
						name="source"
						type="url"
						maxLength={2000}
						required
					/>
				) : (
					<Textarea
						id={`${id}-source`}
						name="source"
						maxLength={1500}
						required
					/>
				)}
				<Button type="submit" disabled={attach.isPending}>
					Add candidate
				</Button>
			</form>
		</details>
	);
}

function AssetRow({
	scope,
	asset,
	canEdit,
	onReviewed,
}: {
	scope: SupportingAssetScope;
	asset: Asset;
	canEdit: boolean;
	onReviewed: () => Promise<void>;
}) {
	const open = useMutation({
		mutationFn: () =>
			orpcClient.projects.publishingSuite.openSupportingAsset({
				...scope,
				assetId: asset.id,
			}),
		onSuccess: ({ downloadUrl, transcript }) => {
			if (downloadUrl) {
				window.location.assign(downloadUrl);
			} else if (!transcript) {
				toast.error("The attachment is unavailable.");
			}
		},
		onError: errorToast,
	});
	const copy = useMutation({
		mutationFn: async () =>
			navigator.clipboard.writeText(await getReference(scope, asset.id)),
		onSuccess: () => toast.success("Reference copied."),
		onError: errorToast,
	});
	const reviewedStatus =
		asset.status === "CONFIRMED" && !asset.canConfirm
			? "Confirmation unavailable"
			: statusLabels[asset.status];
	const hasReferenceAnchor =
		asset.status === "CONFIRMED" &&
		(asset.canConfirm || asset.attachmentUnavailable);
	const sourceDetails = [
		asset.sourceSystem,
		asset.workItem,
		asset.speakerAttributionUnknown
			? "Speaker attribution unknown"
			: asset.author,
		asset.timestamp && new Date(asset.timestamp).toLocaleDateString(),
	].filter(Boolean);
	const transcript = open.data?.transcript;
	return (
		<li
			id={`supporting-asset-${asset.id}`}
			className="space-y-2 rounded-lg border p-3 text-sm"
		>
			<div className="flex flex-wrap items-center gap-2">
				<strong
					id={
						hasReferenceAnchor
							? `confirmed-asset-${asset.id}`
							: undefined
					}
				>
					{asset.label}
				</strong>
				<span className="text-muted-foreground">
					{asset.type === "COMMENT" && asset.sourceSystem
						? "PM comment"
						: typeLabels[asset.type]}{" "}
					· {reviewedStatus}
				</span>
			</div>
			{sourceDetails.length > 0 && (
				<p className="text-muted-foreground">
					{sourceDetails.join(" · ")}
				</p>
			)}
			{asset.parentId && (
				<a
					className="underline"
					href={`#supporting-asset-${asset.parentId}`}
				>
					Source image
				</a>
			)}
			{asset.context && (
				<p className="whitespace-pre-wrap break-words">
					{asset.context}
				</p>
			)}
			{asset.type === "COMMENT" && (
				<p className="text-muted-foreground">
					Embedded images are unavailable in this comment preview.
				</p>
			)}
			{asset.attachmentUnavailable && (
				<p className="text-muted-foreground">Attachment unavailable.</p>
			)}
			{asset.notes && (
				<p className="whitespace-pre-wrap break-words">{asset.notes}</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				{((asset.hasAttachment && !asset.attachmentUnavailable) ||
					asset.type === "TRANSCRIPT") && (
					<Button
						size="sm"
						variant="outline"
						type="button"
						disabled={open.isPending}
						onClick={() => open.mutate()}
					>
						{asset.type === "TRANSCRIPT"
							? "Open transcript summary"
							: "Open attachment"}
					</Button>
				)}
				{asset.sourceUrl && (
					<a
						className="underline"
						href={asset.sourceUrl}
						target="_blank"
						rel="noreferrer"
					>
						Open link
					</a>
				)}
				{canEdit &&
					asset.status === "CONFIRMED" &&
					asset.canConfirm && (
						<Button
							size="sm"
							variant="outline"
							type="button"
							disabled={copy.isPending}
							onClick={() => copy.mutate()}
						>
							Copy draft reference
						</Button>
					)}
				{canEdit && (
					<AssetReview
						key={asset.reviewedAt ?? asset.id}
						scope={scope}
						asset={asset}
						onReviewed={onReviewed}
					/>
				)}
			</div>
			{transcript && (
				<div className="space-y-1 rounded-md border p-3">
					<h3 className="font-medium">{transcript.title}</h3>
					<p className="whitespace-pre-wrap break-words">
						{transcript.summary}
					</p>
				</div>
			)}
		</li>
	);
}

function AssetReview({
	scope,
	asset,
	onReviewed,
}: {
	scope: SupportingAssetScope;
	asset: Asset;
	onReviewed: () => Promise<void>;
}) {
	const id = useId();
	const [status, setStatus] = useState(asset.status);
	const review = useMutation(
		suite.reviewSupportingAsset.mutationOptions({
			onSuccess: onReviewed,
			onError: errorToast,
		}),
	);
	return (
		<details>
			<summary className="cursor-pointer underline">Review</summary>
			<form
				className="mt-2 grid gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					const fields = new FormData(event.currentTarget);
					review.mutate({
						...scope,
						assetId: asset.id,
						status,
						label: String(fields.get("label") ?? ""),
						notes: String(fields.get("notes") ?? ""),
						expectedReviewedAt: asset.reviewedAt,
					});
				}}
			>
				<label htmlFor={`${id}-label`}>Name</label>
				<Input
					id={`${id}-label`}
					name="label"
					maxLength={180}
					defaultValue={asset.label}
					required
				/>
				<label htmlFor={`${id}-status`}>Review status</label>
				<select
					id={`${id}-status`}
					value={status}
					className="rounded-md border bg-background p-2"
					onChange={(event) => {
						const selection = (
							Object.keys(statusLabels) as Asset["status"][]
						).find((value) => value === event.target.value);
						if (selection) {
							setStatus(selection);
						}
					}}
				>
					{Object.entries(statusLabels).map(([key, label]) => (
						<option
							key={key}
							value={key}
							disabled={key === "CONFIRMED" && !asset.canConfirm}
						>
							{label}
						</option>
					))}
				</select>
				<label htmlFor={`${id}-notes`}>Usage notes</label>
				<Textarea
					id={`${id}-notes`}
					name="notes"
					maxLength={2000}
					defaultValue={asset.notes}
				/>
				{status === "CONFIRMED" && (
					<p>
						Save only after checking the asset against the intended
						audience and permissions.
					</p>
				)}
				<Button
					type="submit"
					size="sm"
					disabled={
						review.isPending ||
						(status === "CONFIRMED" && !asset.canConfirm)
					}
				>
					Save review
				</Button>
			</form>
		</details>
	);
}

const STILL_OPPORTUNITY_LABEL =
	/\b(screenshots?|stills?|images?|mockups?|ui capture)\b/i;

function readDraftAssetLabels({ postType, latestReady }: TopicDraftState) {
	const content = latestReady?.content;
	if (postType === "VIDEO_WALKTHROUGH_SCRIPT") {
		const script = walkthroughScriptDraftSchema.safeParse(content);
		return script.success
			? {
					labels: readWalkthroughStillLabels(script.data.body),
					restrictions: [],
				}
			: null;
	}
	if (postType === "CASE_STUDY") {
		const draft = readCaseStudyDocument(content);
		return (
			draft && {
				labels: [
					...draft.confirmedAssets,
					...draft.assetsNeedingConfirmation,
				],
				restrictions: draft.clamped.assets,
			}
		);
	}
	const draft =
		postType === "NEWSLETTER_BLURB"
			? readNewsletterBlurbDocument(content)
			: postType === "WEBINAR_SCRIPT"
				? readWebinarScriptDocument(content)
				: null;
	return (
		draft && {
			labels: [
				...draft.suggestedAssets.confirmed,
				...draft.suggestedAssets.needsConfirmation,
			],
			restrictions: draft.clamped.assets,
		}
	);
}

function readStillOpportunities(
	analysis: PlanningAnalysisDocument | null,
	drafts: readonly TopicDraftState[],
) {
	const planned =
		analysis?.buckets.find((bucket) => bucket.key === "supportingAssets")
			?.buckets ?? [];
	const deferred = new Set(
		planned
			.filter(({ key }) => key === "deferred")
			.flatMap(({ items }) =>
				items.map(({ type }) => normalizeAssetLabel(type)),
			),
	);
	const opportunities = new Map<
		string,
		{ type: string; rationale: string }
	>();
	for (const entry of planned
		.filter(({ key }) => key !== "deferred")
		.flatMap(({ items }) => items)) {
		if (STILL_OPPORTUNITY_LABEL.test(entry.type)) {
			opportunities.set(normalizeAssetLabel(entry.type), entry);
		}
	}
	for (const draft of drafts) {
		const assets = readDraftAssetLabels(draft);
		if (!assets) {
			continue;
		}
		const format = POST_TYPE_LABELS.find(
			({ value }) => value === draft.postType,
		);
		for (const type of assets.labels) {
			const key = normalizeAssetLabel(type);
			if (
				STILL_OPPORTUNITY_LABEL.test(type) &&
				!deferred.has(key) &&
				!opportunities.has(key) &&
				!assetIsRestricted(type, assets.restrictions)
			) {
				opportunities.set(key, {
					type,
					rationale: `Suggested for the ${format?.label ?? "generated"} draft to help readers see the subject described here. Check the source and permissions before use.`,
				});
			}
		}
	}
	return [...opportunities.values()];
}

function StillCapture({
	scope,
	canEdit,
	analysis,
	drafts,
	assets,
	assetsReady,
	onCaptured,
}: {
	scope: SupportingAssetScope;
	canEdit: boolean;
	analysis: PlanningAnalysisDocument | null;
	drafts: readonly TopicDraftState[];
	assets: Asset[];
	assetsReady: boolean;
	onCaptured: () => Promise<void>;
}) {
	const id = useId();
	const suggestions = readStillOpportunities(analysis, drafts);
	const eligible = assets.filter((asset) => asset.canCapture);
	const capture = useMutation(
		suite.captureSupportingStill.mutationOptions({
			onSuccess: async () => {
				await onCaptured();
				toast.success("Still added for review.");
			},
			onError: errorToast,
		}),
	);
	return (
		<div className="space-y-2 border-t pt-4">
			<h3 className="font-medium text-sm">
				Screenshot and still opportunities
			</h3>
			{suggestions.length ? (
				<ul className="space-y-1 text-sm">
					{suggestions.map(({ type, rationale }, index) => (
						<li key={`${type}-${index}`}>
							<strong>{type}</strong> · {rationale}
						</li>
					))}
				</ul>
			) : (
				<p className="text-muted-foreground text-sm">
					No still opportunities in Planning &amp; Analysis or
					generated drafts.
				</p>
			)}
			{canEdit &&
				assetsReady &&
				(eligible.length ? (
					<form
						className="grid max-w-md gap-2 text-sm"
						onSubmit={(event) => {
							event.preventDefault();
							const fields = new FormData(event.currentTarget);
							capture.mutate({
								...scope,
								sourceAssetId: String(
									fields.get("source") ?? "",
								),
								opportunity:
									String(
										fields.get("opportunity") ?? "",
									).slice(0, 180) || undefined,
								guidance: String(fields.get("guidance") ?? ""),
							});
						}}
					>
						<label htmlFor={`${id}-source`}>Source image</label>
						<select
							id={`${id}-source`}
							name="source"
							className="rounded-md border bg-background p-2"
							required
						>
							<option value="">Choose an accessible image</option>
							{eligible.map((asset) => (
								<option key={asset.id} value={asset.id}>
									{asset.label}
								</option>
							))}
						</select>
						{suggestions.length > 0 && (
							<>
								<label htmlFor={`${id}-opportunity`}>
									Opportunity (optional)
								</label>
								<select
									id={`${id}-opportunity`}
									name="opportunity"
									className="rounded-md border bg-background p-2"
								>
									<option value="">
										Choose an opportunity
									</option>
									{suggestions.map(({ type }, index) => (
										<option
											key={`${type}-${index}`}
											value={type}
										>
											{type}
										</option>
									))}
								</select>
							</>
						)}
						<label htmlFor={`${id}-guidance`}>
							Capture guidance (optional)
						</label>
						<Textarea
							id={`${id}-guidance`}
							name="guidance"
							maxLength={2000}
						/>
						<Button type="submit" disabled={capture.isPending}>
							Create candidate still
						</Button>
					</form>
				) : (
					<p className="text-muted-foreground text-sm">
						Add an accessible image attachment to create a still.
						Live capture is unavailable for topics.
					</p>
				))}
		</div>
	);
}
