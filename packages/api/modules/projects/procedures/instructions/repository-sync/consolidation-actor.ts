/**
 * Who runs a consolidation command (move or copy a code repository's AI
 * files, sync a copy, read or merge the cleanup pull request), on whichever
 * transport: the Portal's oRPC procedures, the v1 REST API (and so the SDK
 * and CLI), or the MCP gateway. Every transport calls the same command
 * functions with one of these; each command checks the actor's live project
 * permissions itself and records its audit row with the actor.
 */
import {
	type AuditRequestContext,
	type RecordAuditFromRequestInput,
	recordAuditFromRequest,
} from "../../../../../lib/audit";

export interface ConsolidationActor {
	userId: string;
	/** The name commits are attributed to ("on behalf of"); empty when unknown. */
	userName: string;
	type: "user" | "api_key" | "agent";
	via: "portal" | "api" | "mcp";
	keyPrefix?: string;
	request?: AuditRequestContext;
	/**
	 * Session facts when the transport has a session (the portal). The API-key
	 * and agent transports have none: the org-MFA gate then resolves the user
	 * flag from the user row and cannot claim the impersonation exemption.
	 */
	user?: { twoFactorEnabled?: boolean | null };
	session?: { impersonatedBy?: string | null };
}

export function consolidationPortalActor(
	context: AuditRequestContext & {
		user: { id: string; name?: string | null };
	},
): ConsolidationActor {
	return {
		userId: context.user.id,
		userName: context.user.name ?? "",
		type: "user",
		via: "portal",
		request: context,
		user: context.user,
		session: context.session ?? undefined,
	};
}

/** Records a consolidation audit row as the actor, naming the transport. */
export function auditConsolidation(
	actor: ConsolidationActor,
	input: Omit<RecordAuditFromRequestInput, "actor">,
): void {
	recordAuditFromRequest(actor.request ?? {}, {
		...input,
		...(actor.via === "portal"
			? {}
			: { actor: { type: actor.type, userId: actor.userId } }),
		metadata: {
			...(input.metadata ?? {}),
			...(actor.via === "portal" ? {} : { via: actor.via }),
			...(actor.keyPrefix ? { keyPrefix: actor.keyPrefix } : {}),
		},
	});
}
