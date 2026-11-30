/**
 * STDIO Transport for MCP Servers
 *
 * Manages the lifecycle of MCP STDIO processes with:
 * - Credential injection via environment variables (MCP-compliant)
 * - JSON-RPC message passing over stdin/stdout
 * - Process health monitoring
 * - Graceful shutdown
 *
 * Per MCP Authorization Documentation:
 * "For MCP servers using the STDIO transport, you can use environment-based credentials"
 *
 * @see https://modelcontextprotocol.io/docs/tutorials/security/authorization
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface, type Interface } from "node:readline";
import { fileURLToPath } from "node:url";
import {
	CatalogLaunchError,
	type CatalogLaunchRequest,
	createBaseChildEnv,
	validateCatalogLaunch,
} from "./catalog-command";
import { formatLogEvent, type LogConnection } from "./log-event";
import { resolvePreinstalledCommand } from "./preinstalled-command";

export interface StdioTransportConfig extends CatalogLaunchRequest {
	connection?: LogConnection;
	/** Timeout for process startup in milliseconds (default: 30000) */
	startupTimeoutMs?: number;
	/** Timeout for requests in milliseconds (default: 30000) */
	requestTimeoutMs?: number;
}

const TWILIO_PACKAGE = "@twilio-alpha/mcp";
const TWILIO_LAUNCHER = fileURLToPath(
	new URL("./launchers/twilio.cjs", import.meta.url),
);

/** Google Drive reads credential files on the wrapper's filesystem. */
async function materializeCredentialFiles(credentials: Record<string, string>) {
	const {
		__GDRIVE_OAUTH_KEYS_JSON: oauthKeysJson,
		__GDRIVE_CREDENTIALS_JSON: credentialsJson,
		...env
	} = credentials;
	if (!oauthKeysJson && !credentialsJson) {
		return { env };
	}

	// A separate private directory for each transport keeps overlapping launches independent.
	const directory = await mkdtemp(join(tmpdir(), "gdrive-mcp-"));
	try {
		if (oauthKeysJson) {
			const path = join(directory, "gcp-oauth.keys.json");
			await writeFile(path, oauthKeysJson, { mode: 0o600 });
			env.GDRIVE_OAUTH_PATH = path;
		}
		if (credentialsJson) {
			const path = join(directory, "credentials.json");
			await writeFile(path, credentialsJson, { mode: 0o600 });
			env.GDRIVE_CREDENTIALS_PATH = path;
		}
		return { env, directory };
	} catch (error) {
		await removeCredentialDirectory(directory);
		throw error;
	}
}

async function removeCredentialDirectory(
	directory: string | undefined,
): Promise<void> {
	if (directory) {
		await rm(directory, { recursive: true, force: true }).catch(() => {});
	}
}

interface JsonRpcRequest {
	jsonrpc: "2.0";
	id: number | string;
	method: string;
	params?: unknown;
}

interface JsonRpcResponse {
	jsonrpc: "2.0";
	id: number | string;
	result?: unknown;
	error?: {
		code: number;
		message: string;
		data?: unknown;
	};
}

interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timeout: NodeJS.Timeout;
}

const DEFAULT_STARTUP_TIMEOUT_MS = 30 * 1000; // 30 seconds

/** How many recent stderr lines are kept to explain a failed exit. */
const STDERR_TAIL_LINES = 40;
const STDERR_LINE_MAX_CHARS = 500;

/** A stderr line that might carry a credential is kept only as a marker. */
function redactStderrLine(line: string): string {
	const lower = line.toLowerCase();
	return lower.includes("key") ||
		lower.includes("token") ||
		lower.includes("secret") ||
		lower.includes("password")
		? "[line redacted - may contain credentials]"
		: line.slice(0, STDERR_LINE_MAX_CHARS);
}

/** Console level for a child's stderr line: a JSON `level` is honoured, anything else stays an error. */
export function stderrLogLevel(line: string): "info" | "warn" | "error" {
	if (!line.startsWith("{")) {
		return "error";
	}
	try {
		const { level } = JSON.parse(line);
		if (typeof level === "number") {
			// pino/bunyan: 40 = warn, 50+ = error/fatal
			return level >= 50 ? "error" : level >= 40 ? "warn" : "info";
		}
		const name = String(level ?? "").toLowerCase();
		if (["warn", "warning"].includes(name)) {
			return "warn";
		}
		if (["info", "debug", "trace", "notice"].includes(name)) {
			return "info";
		}
	} catch {
		// Not JSON after all.
	}
	return "error";
}

/**
 * What an npm (or npx) run that failed says went wrong, read from its
 * stderr: the `npm error code` and the first `npm error` line that is not
 * the "A complete log of this run…" pointer to a debug log that lives inside
 * the wrapper's container. Null when the lines hold no npm error (the child
 * failed for another reason).
 */
export function summarizeNpmFailure(lines: readonly string[]): string | null {
	let code: string | null = null;
	let message: string | null = null;
	for (const line of lines) {
		const match = /^npm (?:error|ERR!)\s*(.*)$/.exec(line.trim());
		if (!match) {
			continue;
		}
		const text = (match[1] ?? "").trim();
		const codeMatch = /^code\s+(\S+)/.exec(text);
		if (codeMatch) {
			code ??= codeMatch[1] ?? null;
			continue;
		}
		if (
			!text ||
			/^A complete log of this run can be found in/i.test(text) ||
			/^Log files were not written/i.test(text)
		) {
			continue;
		}
		message ??= text;
	}
	if (!code && !message) {
		return null;
	}
	return [code, message].filter(Boolean).join(": ");
}
/** How a child process ended, for the reason its pending requests get. */
function describeExit(
	npmFailure: string | null,
	code: number | null,
	signal: NodeJS.Signals | null,
): string | null {
	if (npmFailure) {
		return `npm ${npmFailure}`;
	}
	if (signal) {
		return `signal ${signal}`;
	}
	if (code !== null) {
		return `exit code ${code}`;
	}
	return null;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30 * 1000; // 30 seconds

const PHASE_ERROR_CODES = {
	startup: {
		timeout: "StartupInitializeTimeout",
		processError: "SpawnFailure",
		closed: "StartupTransportClosed",
		notConnected: "StartupTransportNotConnected",
		childExit: "StartupChildExit",
		rpc: "StartupRpcError",
		send: "StartupSendFailure",
	},
	request: {
		timeout: "RequestTimeout",
		processError: "RequestProcessError",
		closed: "RequestTransportClosed",
		notConnected: "RequestTransportNotConnected",
		childExit: "RequestChildExit",
		rpc: "RequestRpcError",
		send: "RequestSendFailure",
	},
} as const;

type TransportPhase = keyof typeof PHASE_ERROR_CODES;
type PhaseErrorCodes = (typeof PHASE_ERROR_CODES)[TransportPhase];
type StdioTransportErrorCode =
	| "StartupTimeout"
	| PhaseErrorCodes[Exclude<keyof PhaseErrorCodes, "rpc">];

export class StdioTransportError extends Error {
	constructor(
		readonly code: StdioTransportErrorCode,
		message: string,
	) {
		super(message);
	}
}

export class StdioRpcError extends Error {
	constructor(
		public readonly code: number,
		message: string,
		readonly logCode: PhaseErrorCodes["rpc"] = "RequestRpcError",
	) {
		super(`MCP error ${code}: ${message}`);
		this.name = "StdioRpcError";
	}
}

export class StdioTransport {
	private process: ChildProcess | null = null;
	private readline: Interface | null = null;
	private requestId = 0;
	private pendingRequests = new Map<number | string, PendingRequest>();
	private started = false;
	private phase: TransportPhase = "startup";
	private isClosing = false;
	private credentialDirectory?: string;
	/** Recent stderr lines (redacted), to explain a failed exit. */
	private stderrTail: string[] = [];
	private readonly config: StdioTransportConfig;
	private readonly startupTimeoutMs: number;
	private readonly requestTimeoutMs: number;

	constructor(config: StdioTransportConfig) {
		this.config = config;
		this.startupTimeoutMs =
			config.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
		this.requestTimeoutMs =
			config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
	}

	private get errorCodes(): PhaseErrorCodes {
		return PHASE_ERROR_CODES[this.phase];
	}

	/** Complete the MCP handshake before the transport can serve pooled calls. */
	async initialize(params: unknown, timeoutMs: number): Promise<void> {
		await this.request("initialize", params, timeoutMs);
		await this.notify("notifications/initialized");
		this.connectedProcess();
		this.phase = "request";
	}

	/**
	 * Start the MCP server process.
	 */
	async start(): Promise<void> {
		if (this.started || this.isClosing) {
			throw new Error("Transport already started or closed");
		}

		// Direct transports and pool factories use the same policy. Snapshot the
		// validated values before asynchronous package lookup or file creation.
		const launch = validateCatalogLaunch(this.config);
		this.started = true;
		try {
			const preinstalled = await resolvePreinstalledCommand(
				launch.commandParts,
			);
			let executable = "npx";
			let args = launch.commandParts.slice(1);
			if (preinstalled) {
				executable = preinstalled.executable;
				args = preinstalled.args;
			}
			if (launch.packageName === TWILIO_PACKAGE) {
				// Twilio reads credential arguments from argv inside the launcher.
				if (!preinstalled) {
					throw new CatalogLaunchError(
						`MCP server ${TWILIO_PACKAGE} is not available.`,
						TWILIO_PACKAGE,
					);
				}
				args = [TWILIO_LAUNCHER, ...args];
			}

			const materialized = await materializeCredentialFiles(
				launch.credentials,
			);
			if (this.isClosing) {
				await removeCredentialDirectory(materialized.directory);
				throw new StdioTransportError(
					PHASE_ERROR_CODES.startup.closed,
					"Transport closed during startup",
				);
			}
			this.credentialDirectory = materialized.directory;
			const connection = this.config.connection;
			console.log(
				formatLogEvent("[MCP Launch]", {
					packageName: launch.packageName,
					packageVersion: launch.version,
					launcher: preinstalled ? "preinstalled" : "npx",
					configId: connection?.configId,
					userId: connection?.userId,
					organizationId: connection?.organizationId,
				}),
			);
			await this.#spawnProcess(
				executable,
				[...args, ...launch.requestArgs],
				{
					...createBaseChildEnv(),
					...materialized.env,
				},
			);
		} catch (error) {
			await this.close().catch(() => {});
			throw error;
		}
	}

	#spawnProcess(
		executable: string,
		args: string[],
		env: NodeJS.ProcessEnv,
	): Promise<void> {
		return new Promise((resolve, reject) => {
			const startupTimeout = setTimeout(() => {
				reject(
					new StdioTransportError(
						"StartupTimeout",
						`Process startup timeout after ${this.startupTimeoutMs}ms`,
					),
				);
				this.close().catch(() => {});
			}, this.startupTimeoutMs);

			try {
				this.process = spawn(executable, args, {
					env,
					stdio: ["pipe", "pipe", "pipe"],
				});
			} catch (error) {
				clearTimeout(startupTimeout);
				reject(
					new StdioTransportError(
						PHASE_ERROR_CODES.startup.processError,
						error instanceof Error
							? error.message
							: "Unknown error",
					),
				);
				return;
			}

			try {
				// Handle process errors
				this.process.on("error", (error) => {
					clearTimeout(startupTimeout);
					const failure = new StdioTransportError(
						this.errorCodes.processError,
						`Failed to start process: ${error.message}`,
					);
					reject(failure);
					this.handleProcessEnd(failure);
				});

				// Handle process exit
				this.process.on("exit", (code, signal) => {
					console.log(
						`[StdioTransport] Process exited with code: ${code}, signal: ${signal}`,
					);
					// An npm/npx launch that failed is reported once, with the
					// npm error itself, instead of only its debug-log pointer.
					const npmFailure =
						code !== 0 && !this.isClosing
							? summarizeNpmFailure(this.stderrTail)
							: null;
					if (npmFailure) {
						console.error(
							`[StdioTransport] npm failed (exit ${code}): ${npmFailure}`,
						);
					}
					const detail = describeExit(npmFailure, code, signal);
					const failure = new StdioTransportError(
						this.errorCodes.childExit,
						detail
							? `Process exited unexpectedly (${detail})`
							: "Process exited unexpectedly",
					);
					clearTimeout(startupTimeout);
					reject(failure);
					this.handleProcessEnd(failure);
				});

				// Handle stderr for debugging. `npm error` lines are kept for
				// the exit summary above rather than logged one by one.
				this.process.stderr?.on("data", (data: Buffer) => {
					for (const raw of data.toString().split(/\r?\n/)) {
						const line = raw.trim();
						if (!line) {
							continue;
						}
						const safe = redactStderrLine(line);
						this.stderrTail.push(safe);
						if (this.stderrTail.length > STDERR_TAIL_LINES) {
							this.stderrTail.shift();
						}
						if (/^npm (?:error|ERR!)/.test(line)) {
							continue;
						}
						console[stderrLogLevel(line)](
							"[StdioTransport] stderr:",
							safe,
						);
					}
				});

				// Set up readline for JSON-RPC responses
				if (!this.process.stdout) {
					throw new Error("Process stdout is not available");
				}
				this.readline = createInterface({
					input: this.process.stdout,
					crlfDelay: Number.POSITIVE_INFINITY,
				});

				this.readline.on("line", (line) => {
					this.handleLine(line);
				});

				// This delay only covers spawning. initialize() handles MCP readiness.
				setTimeout(() => {
					clearTimeout(startupTimeout);
					resolve();
				}, 100);
			} catch (error) {
				clearTimeout(startupTimeout);
				reject(error);
			}
		});
	}

	private connectedProcess(): ChildProcess {
		if (!this.process || this.isClosing) {
			throw new StdioTransportError(
				this.errorCodes.notConnected,
				"Transport not connected",
			);
		}
		return this.process;
	}

	/**
	 * Send a JSON-RPC request to the MCP server and wait for response.
	 */
	async request(
		method: string,
		params?: unknown,
		timeoutMs = this.requestTimeoutMs,
	): Promise<unknown> {
		const process = this.connectedProcess();

		const id = ++this.requestId;
		const request: JsonRpcRequest = {
			jsonrpc: "2.0",
			id,
			method,
			params,
		};

		return new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				this.pendingRequests.delete(id);
				reject(
					new StdioTransportError(
						this.errorCodes.timeout,
						`Request timeout after ${timeoutMs}ms`,
					),
				);
			}, timeoutMs);

			this.pendingRequests.set(id, { resolve, reject, timeout });

			const message = JSON.stringify(request);

			process.stdin?.write(`${message}\n`, (error) => {
				if (error) {
					clearTimeout(timeout);
					this.pendingRequests.delete(id);
					reject(
						new StdioTransportError(
							this.errorCodes.send,
							`Failed to send request: ${error.message}`,
						),
					);
				}
			});
		});
	}

	/**
	 * Send a JSON-RPC notification (no response expected).
	 */
	async notify(method: string, params?: unknown): Promise<void> {
		const process = this.connectedProcess();

		const notification = {
			jsonrpc: "2.0",
			method,
			params,
		};

		return new Promise((resolve, reject) => {
			const message = JSON.stringify(notification);

			process.stdin?.write(`${message}\n`, (error) => {
				if (error) {
					reject(
						new StdioTransportError(
							this.errorCodes.send,
							`Failed to send notification: ${error.message}`,
						),
					);
				} else {
					resolve();
				}
			});
		});
	}

	/**
	 * Check if the process is still alive.
	 */
	isAlive(): boolean {
		return (
			this.process !== null &&
			!this.isClosing &&
			this.process.exitCode === null &&
			this.process.signalCode === null
		);
	}

	/**
	 * Close the transport and terminate the process.
	 */
	async close(): Promise<void> {
		if (this.isClosing) {
			return;
		}

		this.isClosing = true;

		// Clear all pending requests
		for (const [id, pending] of this.pendingRequests) {
			clearTimeout(pending.timeout);
			pending.reject(
				new StdioTransportError(
					this.errorCodes.closed,
					"Transport closed",
				),
			);
			this.pendingRequests.delete(id);
		}

		// Close readline
		if (this.readline) {
			this.readline.close();
			this.readline = null;
		}

		// Terminate the process
		if (this.process) {
			// Try graceful shutdown first
			this.process.stdin?.end();

			// Wait a bit then force kill
			await new Promise<void>((resolve) => {
				const forceKillTimeout = setTimeout(() => {
					if (this.process && this.process.exitCode === null) {
						console.log("[StdioTransport] Force killing process");
						this.process.kill("SIGKILL");
					}
					resolve();
				}, 5000);

				if (this.process) {
					this.process.once("exit", () => {
						clearTimeout(forceKillTimeout);
						resolve();
					});

					// Try SIGTERM first
					this.process.kill("SIGTERM");
				} else {
					clearTimeout(forceKillTimeout);
					resolve();
				}
			});

			this.process = null;
		}

		await removeCredentialDirectory(this.credentialDirectory);
	}

	/**
	 * Handle a line of output from the process.
	 */
	private handleLine(line: string): void {
		if (!line.trim()) {
			return;
		}

		try {
			const parsed = JSON.parse(line) as Record<string, unknown>;

			if (
				"id" in parsed &&
				parsed.id !== undefined &&
				"method" in parsed &&
				typeof parsed.method === "string"
			) {
				this.handleServerRequest(
					parsed.id as string | number,
					parsed.method,
				);
				return;
			}

			const response = parsed as unknown as JsonRpcResponse;

			if ("id" in response && response.id !== undefined) {
				const pending = this.pendingRequests.get(response.id);
				if (pending) {
					clearTimeout(pending.timeout);
					this.pendingRequests.delete(response.id);

					if (response.error) {
						pending.reject(
							new StdioRpcError(
								response.error.code,
								response.error.message,
								this.errorCodes.rpc,
							),
						);
					} else {
						pending.resolve(response.result);
					}
				}
			}
		} catch {
			// Output outside the JSON-RPC protocol is ignored.
		}
	}

	private handleServerRequest(id: string | number, method: string): void {
		let result: unknown;
		if (method === "elicitation/create") {
			result = { action: "cancel" };
		} else {
			result = {};
		}

		const reply = JSON.stringify({
			jsonrpc: "2.0",
			id,
			result,
		});

		this.process?.stdin?.write(`${reply}\n`, (error) => {
			if (error) {
				console.error(
					"[StdioTransport] Failed to reply to server request",
				);
			}
		});
	}

	/** Reject pending work when the child fails to start or exits. */
	private handleProcessEnd(failure: StdioTransportError): void {
		for (const [id, pending] of this.pendingRequests) {
			clearTimeout(pending.timeout);
			pending.reject(failure);
			this.pendingRequests.delete(id);
		}

		this.process = null;
	}
}

/**
 * Create and start a STDIO transport.
 */
export async function createStdioTransport(
	config: StdioTransportConfig,
): Promise<StdioTransport> {
	const transport = new StdioTransport(config);
	await transport.start();
	return transport;
}
