import { ORPCError } from "@orpc/client";
import {
	listSystemPromptEnforcement,
	PromptEnforcementError,
	setSystemPromptEnforcement,
} from "@repo/database";
import { z } from "zod";

export const systemPromptEnforcementSchema = z.strictObject({
	bindingId: z.string().min(1),
	expectedPromptVersionId: z.string().min(1),
	expectedUpdatedAt: z.coerce.date(),
	enabled: z.boolean(),
	confirm: z.literal(true),
	expectedClearedOrganizationBindings: z
		.number()
		.int()
		.nonnegative()
		.optional(),
});

export async function promptBindingCommand<T>(
	operation: () => Promise<T>,
): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (error instanceof PromptEnforcementError) {
			throw new ORPCError(error.code, { message: error.message });
		}
		throw error;
	}
}

export function systemPromptEnforcementCommand(
	input: z.infer<typeof systemPromptEnforcementSchema>,
	actor: { userId: string; type: "user" | "api_key" },
) {
	return promptBindingCommand(() => setSystemPromptEnforcement(input, actor));
}

export function systemPromptEnforcementQuery(userId: string) {
	return promptBindingCommand(() => listSystemPromptEnforcement(userId));
}
