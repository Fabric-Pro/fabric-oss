import {
	type AuditRequestContext,
	recordAuditFromRequest,
} from "../../../lib/audit";

export interface PublishingCommandActor {
	userId: string;
	type: "user" | "api_key" | "agent";
	via: "portal" | "api" | "mcp";
	interactive: boolean;
	keyPrefix?: string;
	request?: AuditRequestContext;
}

export function publishingPortalActor(
	request: AuditRequestContext & { user: { id: string } },
): PublishingCommandActor {
	return {
		userId: request.user.id,
		type: "user",
		via: "portal",
		interactive: true,
		request,
	};
}

export function auditPublishingCommand(
	actor: PublishingCommandActor,
	scope: {
		projectId: string;
		topicId: string;
		organizationId: string | null;
	},
	operation: string,
	objectId?: string | null,
) {
	recordAuditFromRequest(actor.request ?? {}, {
		action: `activity.projects.publishingSuite.${operation}`,
		category: "activity",
		...(actor.via === "portal"
			? {}
			: {
					actor: {
						type: actor.type,
						userId: actor.userId,
						emailSnapshot: actor.request?.user?.email ?? null,
						nameSnapshot: actor.request?.user?.name ?? null,
					},
				}),
		organizationId: scope.organizationId,
		projectId: scope.projectId,
		resource: { type: "publishing_topic", id: scope.topicId, name: null },
		metadata: {
			via: actor.via,
			...(objectId ? { objectId } : {}),
			...(actor.keyPrefix ? { keyPrefix: actor.keyPrefix } : {}),
		},
	});
}
