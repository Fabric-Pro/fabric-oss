import { z } from "zod";

const id = z.string().trim().min(1).max(200);
export const crossProjectDraftActorSchema = z.strictObject({
	userId: id,
	organizationId: id,
});
export const crossProjectDraftPageSchema = z.strictObject({
	search: z.string().trim().max(200).default(""),
	offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const crossProjectDraftInputSchema = z.strictObject({
	projectIds: z
		.array(id)
		.min(2)
		.max(6)
		.refine((ids) => new Set(ids).size === ids.length),
	prompt: z.string().trim().min(1).max(8_000),
});
