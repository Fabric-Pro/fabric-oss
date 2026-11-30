import { runInBackground } from "@repo/api/modules/weave/lib/run-in-background";
import type { GatewaySession } from "./types";

export type PlatformRefusalTransport = "mcp-gateway" | "mcp-http" | "mcp-app";

let auditWriter: Promise<typeof import("@repo/database")> | undefined;

function boundedLabel(label: string, maxLength: number): string {
	return label.replace(/[^\w.$*[\]-]/g, "_").slice(0, maxLength);
}

export function recordPlatformArgumentRefusal(
	session: GatewaySession,
	details: {
		toolName: string;
		argumentPath: string;
		expectedType: string;
		receivedType: string;
		transport: PlatformRefusalTransport;
	},
): void {
	const { userId, organizationId, credential } = session;
	const metadata = {
		...details,
		toolName: boundedLabel(details.toolName, 128),
		argumentPath: boundedLabel(details.argumentPath, 256),
		authKind: credential,
	};
	console.warn(
		`[Fabric MCP] Platform tool argument type refused ${JSON.stringify({ ...metadata, userId })}`,
	);

	// Register the import and insert together with the request runtime.
	auditWriter ??= import("@repo/database");
	runInBackground(
		auditWriter
			.then(({ recordAuditForPlatformArgumentRefusal }) =>
				recordAuditForPlatformArgumentRefusal({
					action: "mcp.tool.argument_type_denied",
					category: "mcp",
					severity: "warning",
					outcome: "failure",
					organizationId,
					actor: {
						type:
							credential === "service"
								? "agent"
								: credential === "session" ||
										credential === "oauth"
									? "user"
									: "api_key",
						userId,
						emailSnapshot: session.email,
						nameSnapshot: session.userName,
					},
					metadata,
				}),
			)
			.catch((error: unknown) => {
				const errorClass =
					error instanceof Error
						? error.constructor.name
						: "NonError";
				const safeClass =
					/^(?:NonError|Error|TypeError|RangeError|PrismaClientKnownRequestError|PrismaClientUnknownRequestError|PrismaClientInitializationError|PrismaClientValidationError|PrismaClientRustPanicError)$/.test(
						errorClass,
					)
						? errorClass
						: "Error";
				console.warn(
					`[Fabric MCP] mcp.tool.argument_type_denied audit dispatch failed: ${safeClass}`,
				);
			}),
	);
}
