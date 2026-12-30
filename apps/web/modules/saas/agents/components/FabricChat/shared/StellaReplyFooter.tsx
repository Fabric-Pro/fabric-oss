"use client";

import { Button } from "@ui/components/button";
import { Check, Copy } from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";
import { toast } from "sonner";
import { AnsweredByModel } from "./AnsweredByModel";

function CopyAnswer({ answer }: { answer: string }) {
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) {
			return;
		}
		const timer = setTimeout(() => setCopied(false), 1800);
		return () => clearTimeout(timer);
	}, [copied]);
	const label = copied ? "Copied" : "Copy answer";
	const Icon = copied ? Check : Copy;
	return (
		<Button
			variant="ghost"
			type="button"
			size="icon-sm"
			aria-label={label}
			title={label}
			className="size-8 text-muted-foreground hover:text-foreground"
			onClick={async () => {
				try {
					await navigator.clipboard.writeText(answer);
					setCopied(true);
				} catch {
					toast.error(
						"Couldn't copy the answer. Select the text and copy it manually.",
					);
				}
			}}
		>
			<Icon aria-hidden className="size-4" />
			<span aria-live="polite" className="sr-only">
				{copied ? "Answer copied" : ""}
			</span>
		</Button>
	);
}

export function StellaReplyFooter({
	answer,
	...credit
}: ComponentProps<typeof AnsweredByModel> & { answer?: string }) {
	return (
		<div className="stella-reply-footer flex min-w-0 items-center gap-1 text-muted-foreground empty:hidden">
			{answer?.trim() && <CopyAnswer key={answer} answer={answer} />}
			<AnsweredByModel {...credit} compact />
		</div>
	);
}
