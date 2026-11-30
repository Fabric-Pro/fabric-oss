/**
 * The Dropbox connection errors, and a classifier for them by message.
 *
 * Deliberately dependency-free, like `../google/connection-errors.ts`: the
 * API and the Temporal worker both classify an error that crossed a package
 * or activity boundary, where `instanceof` no longer holds, by its message.
 */

const NOT_CONNECTED_MESSAGE = "Dropbox account not connected";
const TOKEN_EXPIRED_MESSAGE = "Dropbox session expired";

/** No usable Dropbox connection: no active row, or no credentials. */
export class DropboxNotConnectedError extends Error {
	constructor() {
		super(NOT_CONNECTED_MESSAGE);
		this.name = "DropboxNotConnectedError";
	}
}

/** The access token expired, or Dropbox refused it, and it cannot be renewed. */
export class DropboxTokenExpiredError extends Error {
	constructor() {
		super(TOKEN_EXPIRED_MESSAGE);
		this.name = "DropboxTokenExpiredError";
	}
}

/**
 * Recognise a Dropbox-account-not-usable error. Both errors above mean the
 * same thing to a reader: the person has to connect Dropbox again.
 */
export function isDropboxNotConnectedError(message: string): boolean {
	return (
		message.includes(NOT_CONNECTED_MESSAGE) ||
		message.includes(TOKEN_EXPIRED_MESSAGE)
	);
}
