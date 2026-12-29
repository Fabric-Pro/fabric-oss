"use client";

import { guideDraft, isGuideId } from "@repo/utils/stella-guide";
import { useOptionalFabricAgentLauncher } from "@saas/agents/components/FabricAgentLauncher";
import { Button } from "@ui/components/button";
import { Textarea } from "@ui/components/textarea";
import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useRef } from "react";
import { promptStarters, starterDraft } from "../lib/prompt-starters";

function StarterDraft({
	starter,
	promptsPath,
}: {
	starter: (typeof promptStarters)[number];
	promptsPath: string;
}) {
	const launcher = useOptionalFabricAgentLauncher();
	const input = useRef<HTMLTextAreaElement>(null);
	const inputId = useId();
	const t = useTranslations("promptLibrary");
	const { name, example, id, content } = starter;
	return (
		<div className="max-w-3xl space-y-3 pb-4 px-4 sm:pl-11 text-sm">
			{launcher && (
				<label htmlFor={inputId} className="block space-y-1.5">
					<span className="font-medium">{starter.question}</span>
					<span className="block text-xs text-muted-foreground">
						{t("context")}
					</span>
					<Textarea
						id={inputId}
						ref={input}
						placeholder={example}
						rows={3}
					/>
				</label>
			)}
			<details open={!launcher}>
				<summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
					{t("instructions")}
				</summary>
				<p className="mt-2 max-w-prose whitespace-pre-wrap leading-relaxed">
					{content}
				</p>
			</details>
			<div className="flex flex-wrap gap-2">
				{launcher && (
					<Button
						size="sm"
						type="button"
						aria-label={t("useNamed", { name })}
						onClick={() => {
							launcher.openLauncher({
								prompt: starterDraft(
									starter,
									input.current?.value,
								),
							});
						}}
					>
						{t("open")}
					</Button>
				)}
				{launcher && isGuideId(id) && (
					<Button
						type="button"
						size="sm"
						variant="outline"
						aria-label={t("guideNamed", { name })}
						onClick={() =>
							launcher.openLauncher({
								prompt: guideDraft(id, input.current?.value),
							})
						}
					>
						{t("guide")}
					</Button>
				)}
				<Button asChild size="sm" variant="outline">
					<Link href={`${promptsPath}/new?starter=${id}`}>
						{t("customize")}
					</Link>
				</Button>
			</div>
		</div>
	);
}

export function PromptStarters({ promptsPath }: { promptsPath: string }) {
	const launcher = useOptionalFabricAgentLauncher();
	const group = useId();
	const t = useTranslations("promptLibrary");
	return (
		<div className="space-y-3">
			<p className="text-sm text-muted-foreground">
				{launcher ? t("hint") : t("editHint")}
			</p>
			<ul className="divide-y overflow-hidden rounded-lg border bg-card">
				{promptStarters.map((starter) => (
					<li key={starter.id}>
						<details name={group} className="group">
							<summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
								<ChevronRightIcon
									aria-hidden
									className="size-4 shrink-0 text-muted-foreground group-open:rotate-90 group-open:text-foreground"
								/>
								<span>
									<span className="block text-sm font-medium">
										{starter.name}
									</span>
									<span className="mt-0.5 block text-xs text-muted-foreground">
										{starter.description}
									</span>
								</span>
							</summary>
							<StarterDraft
								starter={starter}
								promptsPath={promptsPath}
							/>
						</details>
					</li>
				))}
			</ul>
		</div>
	);
}
