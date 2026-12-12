import { ORPCError } from "@orpc/client";
import { db, hasProjectAccess } from "@repo/database";
import { remoteServerConnectionId } from "./remote-server-access";

/** A project may share task progress without sharing its developer's private host. */
export async function publicCodingRuns<
	T extends {
		projectId: string;
		providerMetadata: unknown;
		provider?: string;
	},
>(runs: T[], userId: string) {
	const projectIds = [...new Set(runs.map((run) => run.projectId))];
	if (
		(
			await Promise.all(
				projectIds.map((id) => hasProjectAccess(id, userId)),
			)
		).some((access) => !access)
	) {
		throw new ORPCError("NOT_FOUND", { message: "Coding run not found" });
	}
	const ids = runs
		.map((run) => remoteServerConnectionId(run.providerMetadata))
		.filter((id): id is string => !!id);
	if (!ids.length) {
		return runs;
	}
	const visible = await db.projectRemoteAgentServer.findMany({
		where: {
			id: { in: ids },
			projectId: { in: projectIds },
			OR: [{ userId }, { scope: "TEAM" }],
		},
		select: { id: true },
	});
	const visibleIds = new Set(visible.map((row) => row.id));
	return runs.map((run) => {
		const connectionId = remoteServerConnectionId(run.providerMetadata);
		if (!connectionId || visibleIds.has(connectionId)) {
			return run;
		}
		return {
			...run,
			externalUrl: null,
			providerSessionId: null,
			externalStatus: null,
			workingDirectory: null,
			...("loopEvidence" in run ? { loopEvidence: null } : {}),
			providerMetadata: {
				executionRuntime:
					run.provider === "LOOP"
						? "fabric-loop"
						: "fabric-agent-server",
				privateSession: true,
			},
			events: [],
		};
	});
}

/**
 * A Fabric Loop plan answer's note is shown to the person who wrote it and
 * to the person who started the run; others see the decision only. Its
 * digest (kept to match retries) is never shown.
 */
export function withLoopDecisionNotesFor<
	T extends {
		userId?: string;
		events?: Array<{ eventType: string; payloadJson: unknown }>;
	},
>(run: T, userId: string): T {
	if (!run.events?.length) {
		return run;
	}
	return {
		...run,
		events: run.events.map((event) => {
			if (
				event.eventType !== "loop_decision" ||
				!event.payloadJson ||
				typeof event.payloadJson !== "object"
			) {
				return event;
			}
			const {
				note,
				noteDigest: _digest,
				...payload
			} = event.payloadJson as Record<string, unknown>;
			const mayRead = payload.actorId === userId || run.userId === userId;
			return {
				...event,
				payloadJson: mayRead && note ? { ...payload, note } : payload,
			};
		}),
	};
}
