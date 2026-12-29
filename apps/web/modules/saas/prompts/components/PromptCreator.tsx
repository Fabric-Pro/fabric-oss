"use client";

import { useSession } from "@saas/auth/hooks/use-session";
import { useOrganizationContext } from "@saas/organizations/hooks/use-organization-context";
import { PageHeader } from "@saas/shared/components/PageHeader";
import { Spinner } from "@shared/components/Spinner";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";
import { toast } from "sonner";
import { isPromptInaccessible } from "../lib/prompt-inaccessible";
import { findPromptStarter } from "../lib/prompt-starters";
import { LoadFailure } from "./LoadFailure";
import { PromptEditorAI } from "./PromptEditorAI";

type Props = {
	organizationId?: string;
};

export function PromptCreator({ organizationId }: Props) {
	const router = useRouter();
	const { basePath, isOrganizationAdmin } = useOrganizationContext();
	const { user } = useSession();
	const client = useQueryClient();
	const params = useSearchParams();
	const copyId = params.get("duplicateFrom");
	const starterId = params.get("starter");
	const starter = findPromptStarter(starterId ?? "");
	const source = useQuery({
		...orpc.prompts.get.byId.queryOptions({
			input: { id: copyId ?? "", organizationId: organizationId ?? null },
		}),
		enabled: !!copyId,
		retry: (count, error) => !isPromptInaccessible(error) && count < 1,
	});

	const createMutation = useMutation({
		mutationFn: async (
			data: Parameters<
				ComponentProps<typeof PromptEditorAI>["onSave"]
			>[0],
		) => {
			// Generate a unique key from the name
			const key = data.name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/^-|-$/g, "");

			return await orpcClient.prompts.create({
				key,
				name: data.name,
				description: data.description,
				scope: data.scope,
				organizationId: organizationId,
				format: data.format,
				category: data.category,
				tags: data.tags,
				isPublic: data.isPublic,
				initialContent: data.content,
			});
		},
		onSuccess: (result) => {
			void client.invalidateQueries({
				queryKey: orpc.prompts.list.key(),
			});
			toast.success("Prompt created successfully");
			router.push(`${basePath}/prompts/${result.prompt.id}`);
		},
		onError: (error) => {
			toast.error("Failed to create prompt", {
				description:
					error instanceof Error ? error.message : String(error),
			});
		},
	});

	const back = (
		<Link
			href={`${basePath}/prompts`}
			className="text-sm text-muted-foreground hover:underline"
		>
			Back to prompts
		</Link>
	);
	if (copyId && source.isPending) {
		return <Spinner />;
	}
	if (
		copyId &&
		source.error &&
		!isPromptInaccessible(source.error) &&
		!source.data
	) {
		return (
			<>
				{back}
				<LoadFailure
					message="Could not load this prompt."
					onRetry={() => source.refetch()}
				/>
			</>
		);
	}
	const original = copyId ? source.data : undefined;
	if (copyId ? !original?.versions?.[0] : starterId && !starter) {
		return (
			<div className="space-y-4">
				{back}
				<p role="alert">
					This prompt is unavailable. Choose another prompt to copy.
				</p>
			</div>
		);
	}

	return (
		<div className="mx-auto max-w-4xl space-y-4">
			{back}
			<PageHeader
				title={original || starter ? "Customize a copy" : "New prompt"}
			/>
			<PromptEditorAI
				key={copyId || starter?.id || "new"}
				initialData={
					original || starter
						? {
								name: original
									? `Copy of ${original.name}`.slice(0, 255)
									: (starter?.name ?? ""),
								description:
									original?.description ??
									starter?.description,
								content:
									original?.versions[0].content ??
									starter?.content,
								format: original?.format ?? "PLAIN_TEXT",
								category: original?.category ?? undefined,
								tags: original?.tags ?? [],
								scope: "USER",
								isPublic: false,
							}
						: undefined
				}
				onSave={(data) => createMutation.mutate(data)}
				onCancel={() => router.push(`${basePath}/prompts`)}
				isLoading={createMutation.isPending}
				canPublishTeam={!!organizationId && isOrganizationAdmin}
				canPublishSystem={user?.role === "admin"}
				organizationId={organizationId}
			/>
		</div>
	);
}
