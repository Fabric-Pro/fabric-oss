import { z } from "zod";

export const publishingReadAction = z.enum([
	"status",
	"list-assets",
	"open-asset",
]);
export const publishingWriteAction = z.enum([
	"generate",
	"adopt",
	"save",
	"discover-assets",
	"attach-asset",
	"review-asset",
	"reference-asset",
	"capture-still",
]);
export type PublishingReadAction = z.infer<typeof publishingReadAction>;
export type PublishingWriteAction = z.infer<typeof publishingWriteAction>;

export const PUBLISHING_TRANSPORT_ID_MAX = 128;

export const publishingTransportIds = z.object({
	projectId: z.string().trim().min(1).max(PUBLISHING_TRANSPORT_ID_MAX),
	topicId: z.string().trim().min(1).max(PUBLISHING_TRANSPORT_ID_MAX),
});
