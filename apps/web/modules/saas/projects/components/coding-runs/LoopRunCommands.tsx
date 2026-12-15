"use client";

import {
	Command,
	CommandEmpty,
	CommandInput,
	CommandItem,
	CommandList,
} from "@ui/components/command";
import {
	Dialog,
	DialogContent,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { ChevronRightIcon, SearchIcon } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";

type Action = { label: string; select: () => void; restoreFocus?: boolean };

export function LoopRunCommands({
	actions,
	scope,
}: {
	actions: Action[];
	scope: RefObject<HTMLElement | null>;
}) {
	const [open, setOpen] = useState(false);
	const restore = useRef<HTMLElement | null>(null);
	const navigating = useRef(false);
	// Leave global search and editing shortcuts to their owners. Only handle
	// slash inside the workbench, outside text entry, popovers and IME sessions.
	useEffect(() => {
		const root = scope.current;
		if (!root) {
			return;
		}
		function shortcut(event: KeyboardEvent) {
			if (
				event.key !== "/" ||
				event.defaultPrevented ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey ||
				event.isComposing ||
				event.repeat ||
				!(event.target instanceof HTMLElement) ||
				event.target.isContentEditable ||
				event.target.closest(
					'input,textarea,select,[role="textbox"],[role="combobox"],[role="menu"],[role="dialog"]',
				)
			) {
				return;
			}
			event.preventDefault();
			restore.current = event.target;
			setOpen(true);
		}
		root.addEventListener("keydown", shortcut);
		return () => root.removeEventListener("keydown", shortcut);
	}, [scope]);
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<button
					type="button"
					aria-label="Run commands"
					title="Run commands (/)"
					aria-keyshortcuts="/"
					className="inline-flex h-8 items-center justify-center gap-2 rounded-md px-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
				>
					<SearchIcon className="size-4" aria-hidden />
					<kbd className="hidden rounded border px-1.5 font-mono text-xs @min-[34rem]:inline">
						/
					</kbd>
				</button>
			</DialogTrigger>
			<DialogContent
				aria-describedby={undefined}
				className="w-[calc(100%-2rem)] max-w-lg gap-0 p-0"
				onCloseAutoFocus={(e) => {
					const previous = restore.current;
					restore.current = null;
					if (navigating.current) {
						e.preventDefault();
						navigating.current = false;
					} else if (previous?.isConnected) {
						e.preventDefault();
						previous.focus();
					}
				}}
			>
				<DialogTitle className="sr-only">Run commands</DialogTitle>
				<Command label="Run commands" loop>
					<CommandInput
						className="h-14 pr-10"
						placeholder="Find a run action…"
					/>
					<CommandList className="p-1.5">
						<CommandEmpty>No matching action</CommandEmpty>
						{actions.map((action) => (
							<CommandItem
								key={action.label}
								value={action.label}
								className="cursor-pointer py-2.5"
								onSelect={() => {
									// Keep clipboard writes inside the user gesture. Radix
									// restores focus only after the modal trap releases.
									navigating.current = !action.restoreFocus;
									setOpen(false);
									action.select();
								}}
							>
								<ChevronRightIcon
									aria-hidden
									className="text-muted-foreground"
								/>
								{action.label}
							</CommandItem>
						))}
					</CommandList>
				</Command>
				<p className="border-t px-4 py-2 text-xs text-muted-foreground">
					↑ ↓ Navigate　 Enter Select　 Esc Close
				</p>
			</DialogContent>
		</Dialog>
	);
}
