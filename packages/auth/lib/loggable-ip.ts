import { isIP } from "node:net";

/**
 * The client address as a log field: a valid IPv4 or IPv6 address, or
 * "unknown". `getTrustedClientIp` returns the proxy header as received, so a
 * malformed or repeated header is not an address. An IPv6 zone suffix, which
 * `isIP` accepts, is refused too: it names an interface on the sender's host.
 *
 * For logging only. Rate-limit and lockout keys use the helper's value as is.
 */
export function toLoggableIp(ip: string): string {
	return isIP(ip) !== 0 && !ip.includes("%") ? ip : "unknown";
}
