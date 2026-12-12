import { ORPCError } from "@orpc/client";
import { isPlatformManagedPromptAgent } from "@repo/utils/fabric-self-knowledge-prompt";
import {
	findPromptAgentTarget,
	PROPOSAL_CLIENT_MAIN_AGENT_KEY,
	PROPOSAL_CLIENT_REVISION_AGENT_KEY,
} from "@repo/utils/prompt-action-catalog";

/**
 * Agents no personal (USER) binding may target.
 *
 * The client-only Main prompt of a coordinated Proposal is everything the
 * client reads, and a personal default outranks the organization's, so one
 * person's preference could otherwise put internal notes in front of a client.
 * Its revision prompt steers every AI change to that same document, so it is
 * refused alike.
 */
const PERSONAL_BINDING_REFUSED_TARGETS: ReadonlySet<string> = new Set([
	PROPOSAL_CLIENT_MAIN_AGENT_KEY,
	PROPOSAL_CLIENT_REVISION_AGENT_KEY,
]);

/** Named as the Prompt Library lists it, so the caller knows which action to leave out. */
function promptLabel(targetKey: string): string {
	return findPromptAgentTarget(targetKey)?.label ?? targetKey;
}

/**
 * May a binding at this tier target these agents?
 *
 * Shared by every write that creates a binding — `bindings.set`,
 * `bindings.setMany` and nomination create/approve — so no route to the same
 * binding is left open. Only the write is refused: precedence and the readers
 * are unchanged, so an existing row is still honoured, and clearing and
 * declining never come here, so nothing saved can be stranded. One refused
 * target refuses the whole request.
 */
export function assertScopeAllowsTargets(
	scope: "SYSTEM" | "ORG" | "USER",
	targetKeys: readonly string[],
): void {
	if (scope === "SYSTEM") {
		return;
	}

	const platformManaged = targetKeys.find(isPlatformManagedPromptAgent);
	if (platformManaged) {
		throw new ORPCError("BAD_REQUEST", {
			message: `The "${promptLabel(platformManaged)}" prompt is managed by Fabric platform administrators, so it cannot be set for an organization, a project or one person.`,
		});
	}

	if (scope !== "USER") {
		return;
	}
	const personalRefused = targetKeys.find((key) =>
		PERSONAL_BINDING_REFUSED_TARGETS.has(key),
	);
	if (personalRefused) {
		throw new ORPCError("BAD_REQUEST", {
			message: `The "${promptLabel(personalRefused)}" prompt applies to the whole organization and cannot be set as a personal default. Ask an organization admin to change the organization's prompt instead.`,
		});
	}
}
