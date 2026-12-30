"use client";

import { getBaseUrl } from "@repo/utils/base-url";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@ui/components/popover";
import { ArrowUpRightIcon } from "lucide-react";
import type { ComponentProps } from "react";

// Only used for model-authored Markdown. Retrieved sources have their own
// renderer and never inherit their title or destination from this text.
export function StellaLink({ href, children }: ComponentProps<"a">) {
	if (!href) {
		return <>{children}</>;
	}
	let url: URL;
	const origin = getBaseUrl();
	try {
		url = new URL(href, origin);
	} catch {
		return <>{children}</>;
	}
	if (url.protocol === "mailto:" || url.protocol === "tel:") {
		return (
			<a className="underline underline-offset-4" href={url.href}>
				{children}
			</a>
		);
	}
	if (
		!["https:", "http:"].includes(url.protocol) ||
		url.username ||
		url.password
	) {
		return <>{children}</>;
	}
	if (url.origin === origin) {
		return (
			<a
				className="underline underline-offset-4"
				href={href}
				target="_blank"
				rel="noopener noreferrer"
			>
				{children}
			</a>
		);
	}
	return (
		<Popover key={url.href}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="inline cursor-pointer break-words text-left text-foreground underline decoration-dotted underline-offset-4 hover:decoration-solid focus-visible:outline-2 focus-visible:outline-ring"
				>
					{children}
					<ArrowUpRightIcon
						aria-hidden="true"
						className="ml-0.5 inline size-3 text-muted-foreground"
					/>
					<span className="sr-only">
						{" "}
						(unverified link to {url.host})
					</span>
				</button>
			</PopoverTrigger>
			<PopoverContent
				collisionPadding={12}
				aria-label="Unverified link"
				className="max-w-[calc(100vw-2rem)] space-y-2 text-sm"
			>
				<p className="font-medium">Unverified link</p>
				<p className="text-muted-foreground">
					Stella suggested this address. Check it before opening.
				</p>
				<p
					dir="ltr"
					className="max-h-32 overflow-auto rounded-md bg-muted p-2 text-xs [overflow-wrap:anywhere]"
				>
					{url.href}
				</p>
				<a
					className="inline-block font-medium underline underline-offset-4 [overflow-wrap:anywhere]"
					href={url.href}
					target="_blank"
					rel="noopener noreferrer"
				>
					Open {url.host}
				</a>
			</PopoverContent>
		</Popover>
	);
}
