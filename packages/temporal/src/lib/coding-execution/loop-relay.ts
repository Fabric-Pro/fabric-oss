/**
 * Requests to a Fabric Loop server that has no public address, through the
 * relay: each is queued (encrypted, the token among its headers), collected
 * by the server over its own signed long poll, run against its API there, and
 * its answer read back here. A `fetch` for `LoopClient`, so the client is the
 * same either way.
 */

import {
	dropLoopRelayRequest,
	enqueueLoopRelayRequest,
	type LoopRelayConnection,
	takeLoopRelayAnswer,
} from "@repo/database";
import { decryptApiKey, encryptApiKey } from "@repo/utils";

/** What the server receives: one request to its API. */
export interface LoopRelayRequest {
	method: string;
	/** The path and query on the server, under `/api/fabric/v1/loop`. */
	path: string;
	headers: Record<string, string>;
	body?: string;
}

/** What the server sends back. */
export interface LoopRelayAnswer {
	contentType?: string;
	body: string;
}

const POLL_MS = 250;
const DEFAULT_WAIT_MS = 20_000;

export class LoopRelayTimeout extends Error {
	constructor() {
		super(
			"The Loop server did not answer through the relay: it is offline, or not connected to this portal.",
		);
		this.name = "LoopRelayTimeout";
	}
}

function headersOf(init?: RequestInit): Record<string, string> {
	const out: Record<string, string> = {};
	new Headers(init?.headers).forEach((value, key) => {
		out[key] = value;
	});
	return out;
}

export function loopRelayFetch(
	connection: LoopRelayConnection,
	options: {
		waitMs?: number;
		pollMs?: number;
		sleep?: (ms: number) => Promise<void>;
		now?: () => number;
	} = {},
) {
	const sleep =
		options.sleep ??
		((ms: number) =>
			new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const now = options.now ?? Date.now;
	return async (url: string, init?: RequestInit): Promise<Response> => {
		const parsed = new URL(url);
		if (init?.body !== undefined && typeof init.body !== "string") {
			throw new Error("The relay sends only text bodies");
		}
		const request: LoopRelayRequest = {
			method: (init?.method ?? "GET").toUpperCase(),
			path: `${parsed.pathname}${parsed.search}`,
			headers: headersOf(init),
			...(typeof init?.body === "string" ? { body: init.body } : {}),
		};
		const id = await enqueueLoopRelayRequest(
			connection,
			encryptApiKey(JSON.stringify(request)),
		);
		const deadline = now() + (options.waitMs ?? DEFAULT_WAIT_MS);
		try {
			while (now() < deadline) {
				if (init?.signal?.aborted) {
					throw init.signal.reason ?? new LoopRelayTimeout();
				}
				const answer = await takeLoopRelayAnswer(id);
				if (answer) {
					const decoded = JSON.parse(
						decryptApiKey(answer.response),
					) as LoopRelayAnswer;
					const empty = [204, 205, 304].includes(answer.status);
					return new Response(empty ? null : decoded.body, {
						status: answer.status,
						headers: {
							"content-type":
								decoded.contentType ?? "application/json",
						},
					});
				}
				await sleep(options.pollMs ?? POLL_MS);
			}
		} catch (error) {
			await dropLoopRelayRequest(id).catch(() => undefined);
			throw error;
		}
		await dropLoopRelayRequest(id).catch(() => undefined);
		throw new LoopRelayTimeout();
	};
}
