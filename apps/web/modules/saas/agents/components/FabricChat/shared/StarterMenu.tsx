"use client";

import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { cn } from "@ui/lib";
import { BookOpenText } from "lucide-react";
import { useRef } from "react";
import type { QuickSuggestion } from "./types";

export function StarterMenu({
	drafting,
	suggestions,
	onChoose,
}: {
	drafting: boolean;
	suggestions: QuickSuggestion[];
	onChoose: (value: string) => void;
}) {
	const picked = useRef(false);
	return (
		<DropdownMenu
			modal={false}
			onOpenChange={(open) => {
				if (open) {
					picked.current = false;
				}
			}}
		>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					disabled={drafting}
					aria-hidden={drafting}
					className={cn(
						"stella-control inline-flex items-center gap-1.5 px-2",
						drafting && "invisible",
					)}
					aria-label="More prompts"
					title="Browse prompts"
				>
					<BookOpenText aria-hidden className="size-4" />
					<span>Prompts</span>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				data-stella-menu=""
				aria-label="Prompts"
				align="end"
				collisionPadding={12}
				className="w-80 max-w-[calc(100vw-1.5rem)] overscroll-contain p-1.5 motion-reduce:animate-none"
				onCloseAutoFocus={(event) => {
					if (picked.current) {
						event.preventDefault();
					}
				}}
			>
				{suggestions.map(({ label, value, icon, description }) => (
					<DropdownMenuItem
						key={value}
						textValue={label}
						className="items-start gap-2.5 rounded-md p-2 text-sm font-normal"
						onSelect={() => {
							picked.current = true;
							onChoose(value);
						}}
					>
						<span
							className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4"
							aria-hidden
						>
							{icon}
						</span>
						<span>
							{label}
							{description && (
								<span className="mt-0.5 block text-xs leading-4 text-muted-foreground">
									{description}
								</span>
							)}
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
