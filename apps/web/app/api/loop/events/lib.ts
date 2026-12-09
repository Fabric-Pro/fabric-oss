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
