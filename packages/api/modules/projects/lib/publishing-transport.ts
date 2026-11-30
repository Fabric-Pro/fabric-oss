import { ORPCError } from "@orpc/client";
import { db } from "@repo/database";
import { z } from "zod";
import {
	attachSupportingAssetInput,
	captureSupportingStillInput,
	discoverSupportingAssetsInput,
	executeAttachSupportingAsset,
	executeCaptureSupportingStill,
	executeDiscoverSupportingAssets,
	executeListSupportingAssets,
	executeOpenSupportingAsset,
	executeReferenceSupportingAsset,
	executeReviewSupportingAsset,
	listSupportingAssetsInput,
	openSupportingAssetInput,
	referenceSupportingAssetInput,
	reviewSupportingAssetInput,
} from "../procedures/publishing-suite/supporting-assets";
import { readPublishingTopicDrafts } from "../procedures/publishing-suite/topic-drafts";
import {
	adoptWalkthroughScriptInput,
	executeAdoptWalkthroughScript,
	executeGenerateWalkthroughScript,
	executeSaveWalkthroughScript,
	generateWalkthroughScriptInput,
	saveWalkthroughScriptInput,
} from "../procedures/publishing-suite/walkthrough-script";
import type { PublishingCommandActor } from "./publishing-command-actor";
import {
	type PublishingReadAction,
	publishingTransportIds,
	type PublishingWriteAction,
} from "./publishing-transport-contracts";
type Scope = z.infer<typeof publishingTransportIds> & {
	organizationId: string;
};
type Data = Record<string, unknown>;

function operation<Input>(
	schema: z.ZodType<Input>,
	execute: (input: Input, actor: PublishingCommandActor) => Promise<unknown>,
) {
	return (scope: Scope, data: Data, actor: PublishingCommandActor) => {
		const result = schema.safeParse({ ...data, ...scope });
		if (!result.success) {
			throw new ORPCError("BAD_REQUEST", {
				message: "Invalid input for this Publishing Suite action.",
			});
		}
		return execute(result.data, actor);
	};
}

const read = {
	status: operation(
		publishingTransportIds.extend({ organizationId: z.string().min(1) }),
		async (input, actor) => {
			const topic = await db.publishingTopic.findFirst({
				where: {
					id: input.topicId,
					projectId: input.projectId,
					organizationId: input.organizationId,
				},
				select: { id: true },
			});
			if (!topic) {
				throw new ORPCError("NOT_FOUND", {
					message: "Topic not found.",
				});
			}
			const { drafts, workingDrafts } = await readPublishingTopicDrafts(
				input,
				actor.userId,
			);
			return {
				draft:
					drafts.find(
						(item) => item.postType === "VIDEO_WALKTHROUGH_SCRIPT",
					) ?? null,
				working:
					workingDrafts.find(
						(item) => item.postType === "VIDEO_WALKTHROUGH_SCRIPT",
					) ?? null,
			};
		},
	),
	"list-assets": operation(
		listSupportingAssetsInput,
		executeListSupportingAssets,
	),
	"open-asset": operation(
		openSupportingAssetInput,
		executeOpenSupportingAsset,
	),
} satisfies Record<PublishingReadAction, ReturnType<typeof operation>>;

const write = {
	generate: operation(
		generateWalkthroughScriptInput,
		executeGenerateWalkthroughScript,
	),
	adopt: operation(
		adoptWalkthroughScriptInput,
		executeAdoptWalkthroughScript,
	),
	save: operation(saveWalkthroughScriptInput, executeSaveWalkthroughScript),
	"discover-assets": operation(
		discoverSupportingAssetsInput,
		executeDiscoverSupportingAssets,
	),
	"attach-asset": operation(
		attachSupportingAssetInput,
		executeAttachSupportingAsset,
	),
	"review-asset": operation(
		reviewSupportingAssetInput,
		executeReviewSupportingAsset,
	),
	"reference-asset": operation(
		referenceSupportingAssetInput,
		executeReferenceSupportingAsset,
	),
	"capture-still": operation(
		captureSupportingStillInput,
		executeCaptureSupportingStill,
	),
} satisfies Record<PublishingWriteAction, ReturnType<typeof operation>>;

export function readPublishingAction(
	action: PublishingReadAction,
	scope: Scope,
	data: Data,
	actor: PublishingCommandActor,
) {
	return read[action](scope, data, actor);
}

export function writePublishingAction(
	action: PublishingWriteAction,
	scope: Scope,
	data: Data,
	actor: PublishingCommandActor,
) {
	return write[action](scope, data, actor);
}
