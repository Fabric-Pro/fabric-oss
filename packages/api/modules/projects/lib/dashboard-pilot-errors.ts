import { ORPCError } from "@orpc/server";

export function dashboardPilotRefusal(error: unknown) {
	if (error instanceof ORPCError) {
		if (error.code === "NOT_FOUND") {
			return {
				status: 404,
				code: "NOT_FOUND",
				message: "Project not found.",
			} as const;
		}
		if (error.code === "FORBIDDEN") {
			return {
				status: 403,
				code: "FORBIDDEN",
				message: "Project context access is required.",
			} as const;
		}
		if (error.code === "TOO_MANY_REQUESTS") {
			return {
				status: 429,
				code: "TOO_MANY_REQUESTS",
				message: "Please wait before requesting another summary.",
			} as const;
		}
	}
	return {
		status: 503,
		code: "UNAVAILABLE",
		message: "The dashboard summary is unavailable. Please try again.",
	} as const;
}
