/** Deadline for one Dropbox API or token request, as for Microsoft Graph. */
export const DROPBOX_REQUEST_TIMEOUT_MS = 30_000;

/** A file download, body included; leaves headroom before the next heartbeat. */
export const DROPBOX_DOWNLOAD_TIMEOUT_MS = 60_000;

/**
 * A Dropbox request that ran past its deadline. A plain transient failure:
 * it says nothing about the connection or the item, so it is retried rather
 * than read as an expired token or a removed file.
 */
export class DropboxRequestTimeoutError extends Error {}

/** `fetch` with a fresh deadline, its expiry raised as a timeout error. */
export async function fetchWithDeadline(
	fetchImpl: typeof fetch,
	url: string,
	init: RequestInit,
	timeoutMs: number,
	what: string,
): Promise<Response> {
	const timeout = AbortSignal.timeout(timeoutMs);
	try {
		return await fetchImpl(url, { ...init, signal: timeout });
	} catch (error) {
		if (timeout.aborted) {
			throw new DropboxRequestTimeoutError(
				`Dropbox request timed out: ${what}`,
			);
		}
		throw error;
	}
}
