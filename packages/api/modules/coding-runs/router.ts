/**
 * Coding Runs Router
 *
 * Routes for managing background agent coding execution sessions.
 */

import { acceptSpikeProcedure } from "./procedures/accept-spike";
import { cancelCodingRunProcedure } from "./procedures/cancel-coding-run";
import { decideLoopCheckpointProcedure } from "./procedures/decide-loop-checkpoint";
import { discardSpikeProcedure } from "./procedures/discard-spike";
import { getCodingRunProcedure } from "./procedures/get-coding-run";
import { listCodingRunsProcedure } from "./procedures/list-coding-runs";
import { loopContextProcedure } from "./procedures/loop-context";
import { pollLiveStatusProcedure } from "./procedures/poll-live-status";
import { recoverCodingRunProcedure } from "./procedures/recover-coding-run";
import {
	connectRemoteServerProcedure,
	createLoopPairingProcedure,
	disconnectRemoteServerProcedure,
	listRemoteServersProcedure,
	loopPairingStatusProcedure,
	loopServerReadinessProcedure,
	rotateLoopNotifySecretProcedure,
	saveRemotePreferenceProcedure,
} from "./procedures/remote-servers";
import { sendFollowUpProcedure } from "./procedures/send-follow-up";
import { sessionMessagesProcedure } from "./procedures/session-messages";
import { startCodingRunProcedure } from "./procedures/start-coding-run";

export const codingRunsRouter = {
	loopContext: loopContextProcedure,
	messages: sessionMessagesProcedure,
	remoteServers: {
		list: listRemoteServersProcedure,
		savePreference: saveRemotePreferenceProcedure,
		connect: connectRemoteServerProcedure,
		disconnect: disconnectRemoteServerProcedure,
		rotateNotifySecret: rotateLoopNotifySecretProcedure,
		createPairing: createLoopPairingProcedure,
		pairingStatus: loopPairingStatusProcedure,
		readiness: loopServerReadinessProcedure,
	},
	start: startCodingRunProcedure,
	get: getCodingRunProcedure,
	list: listCodingRunsProcedure,
	cancel: cancelCodingRunProcedure,
	recover: recoverCodingRunProcedure,
	// Fabric Loop runs: answer the plan checkpoint.
	decideLoopCheckpoint: decideLoopCheckpointProcedure,
	pollLiveStatus: pollLiveStatusProcedure,
	sendFollowUp: sendFollowUpProcedure,
	// Spike runs (plan Slice 3)
	acceptSpike: acceptSpikeProcedure,
	discardSpike: discardSpikeProcedure,
};
