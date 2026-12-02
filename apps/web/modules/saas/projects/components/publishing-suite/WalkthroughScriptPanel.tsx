"use client";

import { ORPCError } from "@orpc/client";
import { walkthroughScriptDraftSchema } from "@repo/utils/publishing-walkthrough-script";
import { WORKING_DRAFT_BODY_MAX } from "@repo/utils/publishing-working-draft-limits";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Textarea } from "@ui/components/textarea";
import { useId, useState } from "react";
import { toast } from "sonner";
import { CopyDraftButton } from "./CopyDraftButton";
import { DraftDownloadDropdown } from "./DraftDownloadDropdown";
import { DraftVersions } from "./DraftVersions";
import type { TopicDraftState, TopicWorkingDraftState } from "./GenerationTabs";
import { SupportingAssetPicker } from "./SupportingAssets";
import { GUIDANCE_MAX } from "./topic-shared";

const suite = orpc.projects.publishingSuite;

interface Props {
	projectId: string;
	organizationId: string | null;
	topicId: string;
	draft: TopicDraftState | null;
	working: TopicWorkingDraftState | null;
	canEdit: boolean;
}

export function WalkthroughScriptPanel({
	draft,
	working,
	canEdit,
	...scope
}: Props) {
	const client = useQueryClient();
	const guidanceId = useId();
	const bodyId = useId();
	const [guidance, setGuidance] = useState("");
	const [saveConflict, setSaveConflict] = useState(false);
	const [edit, setEdit] = useState<{
		body: string;
		expectedUpdatedAt: Date;
	} | null>(null);
	const body = edit?.body ?? working?.body ?? "";
	const refresh = () =>
		client.invalidateQueries({
			queryKey: suite.listTopicDrafts.queryKey({ input: scope }),
		});
	const showError = (error: Error) => toast.error(error.message);
	const generate = useMutation(
		suite.generateWalkthroughScript.mutationOptions({
			onSuccess: async (result) => {
				await refresh();
				if (!result.started && result.reason === "unavailable") {
					toast.error(
						"Script generation is unavailable. Try again later.",
					);
				}
			},
			onError: showError,
		}),
	);
	const adopt = useMutation(
		suite.adoptWalkthroughScriptDraft.mutationOptions({
			onSuccess: refresh,
			onError: showError,
		}),
	);
	const save = useMutation(
		suite.saveWalkthroughScriptBody.mutationOptions({
			onSuccess: async () => {
				await refresh();
				setEdit(null);
				setSaveConflict(false);
			},
			onError: (error) => {
				if (error instanceof ORPCError && error.code === "CONFLICT") {
					setSaveConflict(true);
					void refresh();
					return;
				}
				showError(error);
			},
		}),
	);
	const generating =
		generate.isPending ||
		(draft?.latestAttempt?.status === "GENERATING" &&
			!draft.latestAttempt.isExpired);
	const versions = draft?.versions ?? [];
	const failed =
		draft?.latestAttempt?.status === "FAILED" ||
		draft?.latestAttempt?.isExpired;
	const latest = draft?.latestReady;
	const candidate =
		latest && latest.id !== working?.sourceDraftId
			? walkthroughScriptDraftSchema.safeParse(latest.content)
			: null;
	const latestSavedAt = working ? new Date(working.updatedAt) : null;
	const changedWhileEditing =
		edit &&
		latestSavedAt &&
		edit.expectedUpdatedAt.getTime() !== latestSavedAt.getTime();
	const adoptCandidate = (draftId: string) =>
		adopt.mutate({
			...scope,
			draftId,
			expectedUpdatedAt: working ? new Date(working.updatedAt) : null,
		});

	return (
		<section className="space-y-4" aria-label="Video Walkthrough Script">
			<p className="text-muted-foreground text-sm">
				Plan the scenes and talk track for a future video. Confirm the
				release status and permission to use visuals before recording.
			</p>
			{canEdit && (
				<div className="space-y-2">
					<label htmlFor={guidanceId} className="font-medium text-sm">
						Guidance (optional)
					</label>
					<Textarea
						id={guidanceId}
						value={guidance}
						maxLength={GUIDANCE_MAX}
						onChange={(event) => setGuidance(event.target.value)}
						placeholder="Audience, target length, narrator, or visuals to cover"
					/>
					<Button
						type="button"
						disabled={generating}
						onClick={() => generate.mutate({ ...scope, guidance })}
					>
						{generating
							? "Generating…"
							: versions.length
								? "Generate new version"
								: "Generate Video Walkthrough Script"}
					</Button>
				</div>
			)}
			{failed && (
				<p role="status" className="text-sm">
					Script generation did not finish. Try again.
				</p>
			)}
			{working && (
				<div className="space-y-2">
					<label htmlFor={bodyId} className="font-medium text-sm">
						Working script
					</label>
					<Textarea
						id={bodyId}
						rows={16}
						value={body}
						maxLength={
							WORKING_DRAFT_BODY_MAX.VIDEO_WALKTHROUGH_SCRIPT
						}
						readOnly={!canEdit}
						disabled={save.isPending || adopt.isPending}
						onChange={(event) =>
							setEdit({
								body: event.target.value,
								expectedUpdatedAt:
									edit?.expectedUpdatedAt ??
									new Date(working.updatedAt),
							})
						}
					/>
					{canEdit && (
						<SupportingAssetPicker
							scope={scope}
							onInsert={(reference) =>
								setEdit((current) => ({
									body: `${current?.body ?? working.body}\n\n${reference}`,
									expectedUpdatedAt:
										current?.expectedUpdatedAt ??
										new Date(working.updatedAt),
								}))
							}
						/>
					)}
					{edit && (saveConflict || changedWhileEditing) && (
						<div className="space-y-2 rounded-lg border p-3 text-sm">
							<p role="status">
								The saved script changed. Your edits are still
								in the editor.
							</p>
							{changedWhileEditing && latestSavedAt && (
								<>
									<details>
										<summary className="cursor-pointer underline">
											Read latest saved script
										</summary>
										<p className="whitespace-pre-wrap break-words">
											{working.body}
										</p>
									</details>
									<Button
										type="button"
										variant="outline"
										onClick={() => {
											setEdit({
												...edit,
												expectedUpdatedAt:
													latestSavedAt,
											});
											setSaveConflict(false);
										}}
									>
										Keep my edits for the next save
									</Button>
								</>
							)}
						</div>
					)}
					<div className="flex flex-wrap items-center gap-2">
						{canEdit && edit && (
							<>
								<Button
									type="button"
									disabled={
										!body.trim() ||
										save.isPending ||
										saveConflict ||
										!!changedWhileEditing
									}
									onClick={() =>
										save.mutate({ ...scope, ...edit })
									}
								>
									Save script
								</Button>
								<Button
									type="button"
									variant="outline"
									disabled={save.isPending}
									onClick={() => {
										setEdit(null);
										setSaveConflict(false);
									}}
								>
									Discard edits
								</Button>
							</>
						)}
						<CopyDraftButton markdown={body} />
						<DraftDownloadDropdown
							markdown={body}
							filename="video-walkthrough-script"
							supportingAssetScope={scope}
						/>
					</div>
				</div>
			)}
			{latest && candidate?.success && (
				<details
					className="space-y-2 rounded-lg border p-3"
					open={!working}
				>
					<summary className="cursor-pointer font-medium text-sm">
						Generated version {latest.version}
					</summary>
					<div className="whitespace-pre-wrap text-sm">
						{candidate.data.body}
					</div>
					<div className="flex flex-wrap gap-2">
						{canEdit && !edit && (
							<Button
								type="button"
								variant="outline"
								disabled={adopt.isPending}
								onClick={() => adoptCandidate(latest.id)}
							>
								{working
									? "Replace working script with this version"
									: "Use as working script"}
							</Button>
						)}
						<CopyDraftButton markdown={candidate.data.body} />
						<DraftDownloadDropdown
							markdown={candidate.data.body}
							filename="video-walkthrough-script"
						/>
					</div>
				</details>
			)}
			{versions.length > 0 && (
				<DraftVersions
					versions={versions}
					adoptedId={working?.sourceDraftId}
					isAdopting={adopt.isPending || save.isPending}
					onAdopt={canEdit && !edit ? adoptCandidate : undefined}
					renderBody={(id) => {
						const document = walkthroughScriptDraftSchema.safeParse(
							versions.find((version) => version.id === id)
								?.content,
						);
						return document.success ? (
							<div className="whitespace-pre-wrap text-sm">
								{document.data.body}
							</div>
						) : null;
					}}
				/>
			)}
		</section>
	);
}
