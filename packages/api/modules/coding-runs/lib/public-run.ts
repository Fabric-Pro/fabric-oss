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
	return projectRuntimeVisibility(runs, userId);
}

/** For callers that already constrained the query to accessible projects. */
export async function projectRuntimeVisibility<
	T extends {
		projectId: string;
		providerMetadata: unknown;
		provider?: string;
	},
>(runs: T[], userId: string) {
	const projectIds = [...new Set(runs.map((run) => run.projectId))];
	// The worker's retry body can include authorized decision excerpts. Even the
	// owner reads those through the scoped preview, never through run history.
	const projected = runs.map((run) =>
		run.provider === "LOOP" && "promptText" in run
			? { ...run, promptText: null }
			: run,
	);
	const ids = runs
		.map((run) => remoteServerConnectionId(run.providerMetadata))
		.filter((id): id is string => !!id);
	if (!ids.length) {
		return projected;
	}
	const visible = await db.projectRemoteAgentServer.findMany({
		where: {
			id: { in: ids },
			projectId: { in: projectIds },
			OR: [{ userId }, { scope: "TEAM" }],
		},
		select: { id: true, projectId: true, scope: true, kind: true },
	});
	const byId = new Map(visible.map((row) => [row.id, row]));
	return projected.map((run) => {
		const connectionId = remoteServerConnectionId(run.providerMetadata);
		const server = connectionId ? byId.get(connectionId) : undefined;
		if (
			run.provider === "LOOP" &&
			server?.projectId === run.projectId &&
			server.scope === "TEAM" &&
			server.kind === "FABRIC_LOOP"
		) {
			return { ...run, loopSharedRun: true };
		}
		if (!connectionId || (server && server.projectId === run.projectId)) {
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
