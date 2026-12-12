import { createHmac, timingSafeEqual } from "node:crypto";

/** A notification older or newer than this is refused (a replay). */
const LOOP_EVENT_MAX_SKEW_MS = 5 * 60 * 1000;

export interface LoopSignature {
	seconds: number;
	digest: Buffer;
}

/**
 * Reads a Fabric Loop notification's `x-fabric-loop-signature`
 * (`t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`): null unless it
 * is well formed and `t` is recent. Needs no secret, so it runs before any
 * lookup.
 */
export function parseLoopSignature(
	header: string | null,
	nowMs: number,
): LoopSignature | null {
	const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(header ?? "");
	if (!match) {
		return null;
	}
	const seconds = Number(match[1]);
	if (Math.abs(nowMs - seconds * 1000) > LOOP_EVENT_MAX_SKEW_MS) {
		return null;
	}
	return { seconds, digest: Buffer.from(match[2] as string, "hex") };
}

/** Checks a parsed signature against the body and the connection's secret. */
export function signatureMatches(
	signature: LoopSignature,
	body: string,
	secret: string,
): boolean {
	const expected = createHmac("sha256", secret)
		.update(`${signature.seconds}.${body}`)
		.digest();
	return timingSafeEqual(signature.digest, expected);
}

/**
 * A request's body as text, or null once it passes `maxBytes`: read as it
 * arrives and stopped there, so a body sent without a length (chunked) is
 * never buffered whole. Shared by the Loop's public routes.
 */
export async function readBody(
	request: Request,
	maxBytes: number,
): Promise<string | null> {
	if (!request.body) {
		return "";
	}
	const reader = request.body.getReader();
	const decoder = new TextDecoder();
	let size = 0;
	let body = "";
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				return body + decoder.decode();
			}
			size += value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				return null;
			}
			body += decoder.decode(value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}
