import type { FabricHttpClient } from "../client.js";

export const PUBLISHING_READ_ACTIONS = [
	"status",
	"list-assets",
	"open-asset",
] as const;
export const PUBLISHING_WRITE_ACTIONS = [
	"generate",
	"adopt",
	"save",
	"discover-assets",
	"attach-asset",
	"review-asset",
	"reference-asset",
	"capture-still",
] as const;
export type PublishingReadAction = (typeof PUBLISHING_READ_ACTIONS)[number];
export type PublishingWriteAction = (typeof PUBLISHING_WRITE_ACTIONS)[number];

interface WalkthroughVersion {
	id: string;
	version: number;
	status: string;
	isExpired: boolean;
	content: unknown;
}

export interface WalkthroughStatus {
	draft: {
		latestAttempt: WalkthroughVersion | null;
		latestReady: WalkthroughVersion | null;
		versions: WalkthroughVersion[];
	} | null;
	working: {
		body: string;
		sourceDraftId: string | null;
		updatedAt: string;
	} | null;
}

export interface PublishingAsset {
	id: string;
	label: string;
	notes: string;
	status:
		| "CANDIDATE"
		| "NEEDS_APPROVAL"
		| "CONTEXT_ONLY"
		| "INTERNAL_ONLY"
		| "NEEDS_CLEANUP"
		| "DO_NOT_USE_EXTERNALLY"
		| "CONFIRMED"
		| "REJECTED";
	type:
		| "ATTACHMENT"
		| "COMMENT"
		| "DOCUMENT"
		| "LINK"
		| "QUOTE"
		| "STILL"
		| "TRANSCRIPT";
	parentId: string | null;
	createdAt: string;
	reviewedAt: string | null;
	author: string | null;
	speakerAttributionUnknown?: boolean;
	sourceSystem?: string | null;
	timestamp: string | null;
	workItem: string | null;
	context: string | null;
	sourceUrl: string | null;
	hasAttachment: boolean;
	attachmentUnavailable?: boolean;
	canConfirm: boolean;
	canCapture: boolean;
}

export interface PublishingReadResults {
	status: WalkthroughStatus;
	"list-assets": { assets: PublishingAsset[] };
	"open-asset": {
		downloadUrl: string | null;
		imageDataUrl?: string;
		transcript?: {
			title: string;
			summary: string;
			meetingDate: string | null;
		};
	};
}

export interface PublishingWriteResults {
	generate:
		| { started: true; draftId: string; version: number }
		| { started: false; reason: "unavailable" | "in-progress" };
	adopt: { updatedAt: string };
	save: { updatedAt: string };
	"discover-assets": { added: number };
	"attach-asset": { id: string };
	"review-asset": { saved: boolean };
	"reference-asset": { id: string; label: string; anchor: string };
	"capture-still": { id: string };
}

function path(projectId: string, topicId: string, action: string) {
	return `/projects/${encodeURIComponent(projectId)}/publishing-topics/${encodeURIComponent(topicId)}/operations/${encodeURIComponent(action)}`;
}

export class PublishingResource {
	constructor(private readonly http: FabricHttpClient) {}

	read<Action extends PublishingReadAction>(
		projectId: string,
		topicId: string,
		action: Action,
		options: {
			assetId?: string;
			purpose?: "export-image";
			org?: string;
		} = {},
	) {
		const url = path(projectId, topicId, action);
		const query = new URLSearchParams();
		if (options.assetId) {
			query.set("assetId", options.assetId);
		}
		if (options.purpose) {
			query.set("purpose", options.purpose);
		}
		return this.http
			.withDefaults({
				org: options.org ?? this.http.defaults.org,
				personal: undefined,
			})
			.get<PublishingReadResults[Action]>(
				query.size ? `${url}?${query}` : url,
			);
	}

	write<Action extends PublishingWriteAction>(
		projectId: string,
		topicId: string,
		action: Action,
		data: Record<string, unknown> = {},
		options: { org?: string } = {},
	) {
		return this.http
			.withDefaults({
				org: options.org ?? this.http.defaults.org,
				personal: undefined,
			})
			.post<PublishingWriteResults[Action]>(
				path(projectId, topicId, action),
				data,
				{ retry: { maxRetries: 0 } },
			);
	}
}
