"use client";

import { orpc } from "@shared/lib/orpc-query-utils";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Markdown } from "@ui/components/markdown";
import { ScrollArea } from "@ui/components/scroll-area";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@ui/components/sheet";
import { Textarea } from "@ui/components/textarea";
import { cn } from "@ui/lib";
import {
	Loader2Icon,
	RotateCcwIcon,
	SendHorizonalIcon,
	SparklesIcon,
} from "lucide-react";
import Link from "next/link";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { buildStoryDetailsRoute } from "../../lib/stories/routes";

/**
 * One AI search started from the roadmap search box. The roadmap mounts the
 * sheet with `key={seed.key}`, so every click starts a fresh thread, even with
 * the same words.
 */
export type RoadmapAiSearchSeed = { query: string; key: number };

type SearchMatch = {
	storyId: string;
	identifier: string;
	title: string;
	closed: boolean;
};

type ThreadMessage =
	| { id: string; role: "user"; content: string }
	| {
			id: string;
			role: "assistant";
			content: string;
			matches: SearchMatch[];
			ended: boolean;
	  };

type Props = {
	projectId: string;
	basePath: string;
	seed: RoadmapAiSearchSeed;
	onClose: () => void;
};

/**
 * AI roadmap search as a conversation: the words from the search box are the
 * first message, each answer lists the matching work items as links and may
 * ask one question back, and the person can keep refining until the server
 * ends the thread (a confident answer on the last turn, or no match).
 * Closing the sheet abandons the search; nothing is saved.
 */
export function RoadmapAiSearchSheet({
	projectId,
	basePath,
	seed,
	onClose,
}: Props) {
	const [messages, setMessages] = useState<ThreadMessage[]>([]);
	const [input, setInput] = useState("");
	const [error, setError] = useState<string | null>(null);
	const inputId = useId();
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const endRef = useRef<HTMLDivElement>(null);
	const { mutate, isPending } = useMutation(
		orpc.projects.stories.searchChat.mutationOptions(),
	);

	const ask = (history: ThreadMessage[]) => {
		setMessages(history);
		setError(null);
		mutate(
			{
				projectId,
				messages: history.map(({ role, content }) => ({
					role,
					content,
				})),
			},
			{
				onSuccess: (result) => {
					setMessages([
						...history,
						{
							id: crypto.randomUUID(),
							role: "assistant",
							content: result.reply,
							matches: result.matches,
							ended: result.ended,
						},
					]);
				},
				onError: (failure) => {
					setError(failure.message || "AI search failed.");
				},
			},
		);
	};

	// The seed is sent once per mount. The ref keeps React's development
	// double-run of effects from sending it twice.
	const seededRef = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, on mount
	useEffect(() => {
		if (seededRef.current) {
			return;
		}
		seededRef.current = true;
		const query = seed.query.trim();
		if (query.length === 0) {
			inputRef.current?.focus();
			return;
		}
		ask([{ id: crypto.randomUUID(), role: "user", content: query }]);
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll on each new message, pending state or error
	useEffect(() => {
		endRef.current?.scrollIntoView({ block: "end" });
	}, [messages.length, isPending, error]);

	const last = messages.at(-1);
	const ended = last?.role === "assistant" && last.ended;

	const send = (text: string) => {
		const content = text.trim();
		if (content.length === 0 || isPending || ended) {
			return;
		}
		setInput("");
		ask([...messages, { id: crypto.randomUUID(), role: "user", content }]);
	};

	const handleSubmit = (event: FormEvent) => {
		event.preventDefault();
		send(input);
	};

	// The composer is not mounted while the thread has ended, so the reset
	// is committed first and the new composer then takes focus.
	const startOver = () => {
		flushSync(() => {
			setMessages([]);
			setError(null);
			setInput("");
		});
		inputRef.current?.focus();
	};

	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent
				side="right"
				className="flex w-full flex-col gap-0 p-0 sm:max-w-md"
			>
				<SheetHeader className="border-b border-border/60 p-4 pr-10">
					<SheetTitle className="flex items-center gap-2 text-base">
						<SparklesIcon aria-hidden className="size-4" />
						AI search
					</SheetTitle>
					<SheetDescription>
						Describe the work item in your own words. Fabric looks
						through this project's roadmap and asks when it needs
						more detail.
					</SheetDescription>
				</SheetHeader>

				{/* Radix gives the viewport's child `display: table`, which grows
				    to the longest match title and clips the bubbles; a block
				    child keeps the thread at the sheet's width. */}
				<ScrollArea className="min-h-0 flex-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
					<div
						role="log"
						aria-live="polite"
						aria-atomic="false"
						className="space-y-4 p-4"
					>
						{messages.length === 0 && !isPending && (
							<p className="text-muted-foreground text-sm">
								What are you looking for? Mention words from its
								title, what it does, or roughly when it was
								added.
							</p>
						)}
						{messages.map((message) => (
							<div
								key={message.id}
								className={cn(
									"flex",
									message.role === "user"
										? "justify-end"
										: "justify-start",
								)}
							>
								<div
									className={cn(
										"flex min-w-0 max-w-[85%] flex-col gap-2",
										message.role === "user"
											? "items-end"
											: "items-start",
									)}
								>
									<div
										className={cn(
											"min-w-0 max-w-full overflow-hidden rounded-lg px-3.5 py-2 text-sm",
											message.role === "user"
												? "bg-primary text-primary-foreground"
												: "bg-muted text-foreground",
										)}
									>
										{message.role === "assistant" ? (
											<Markdown className="break-words [overflow-wrap:anywhere]">
												{message.content}
											</Markdown>
										) : (
											<span className="whitespace-pre-wrap break-words">
												{message.content}
											</span>
										)}
									</div>
									{message.role === "assistant" &&
										message.matches.length > 0 && (
											<ul
												aria-label="Matching work items"
												className="w-full space-y-1"
											>
												{message.matches.map(
													(match) => (
														<li key={match.storyId}>
															<Link
																href={buildStoryDetailsRoute(
																	basePath,
																	projectId,
																	match.storyId,
																)}
																className="flex items-baseline gap-2 rounded-md border border-border/60 bg-card px-3 py-2 text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
															>
																<span className="shrink-0 font-mono text-muted-foreground text-xs">
																	{
																		match.identifier
																	}
																</span>
																<span className="min-w-0 flex-1 truncate">
																	{
																		match.title
																	}
																</span>
																{match.closed && (
																	<span className="shrink-0 text-muted-foreground text-xs">
																		Hidden
																	</span>
																)}
															</Link>
														</li>
													),
												)}
											</ul>
										)}
								</div>
							</div>
						))}
						{isPending && (
							<div className="flex justify-start">
								<div className="rounded-lg bg-muted px-3.5 py-2">
									<Loader2Icon
										aria-hidden
										className="size-4 text-muted-foreground motion-safe:animate-spin"
									/>
									<span className="sr-only">Searching…</span>
								</div>
							</div>
						)}
						{error && (
							<div
								role="alert"
								className="flex flex-col items-start gap-2 text-sm"
							>
								<p className="text-destructive">{error}</p>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => ask(messages)}
								>
									Try again
								</Button>
							</div>
						)}
						<div ref={endRef} />
					</div>
				</ScrollArea>

				{ended ? (
					<div className="flex items-center justify-between gap-3 border-t border-border/60 p-3">
						<p className="text-muted-foreground text-xs">
							This search has ended.
						</p>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={startOver}
						>
							<RotateCcwIcon
								aria-hidden
								className="mr-2 size-4"
							/>
							New search
						</Button>
					</div>
				) : (
					<form
						onSubmit={handleSubmit}
						className="border-t border-border/60 p-3"
					>
						<label htmlFor={inputId} className="sr-only">
							Message to AI search
						</label>
						<div className="flex items-end gap-2 rounded-lg border border-input bg-background p-1.5 transition-colors focus-within:border-ring focus-within:ring-1 focus-within:ring-ring">
							<Textarea
								id={inputId}
								ref={inputRef}
								value={input}
								onChange={(event) =>
									setInput(event.target.value)
								}
								onKeyDown={(event) => {
									if (
										event.key === "Enter" &&
										!event.shiftKey
									) {
										event.preventDefault();
										send(input);
									}
								}}
								placeholder="Add detail or ask again…"
								rows={1}
								maxLength={2000}
								className="max-h-32 min-h-0 flex-1 resize-none border-0 bg-transparent px-1.5 py-1.5 text-sm leading-5 shadow-none focus-visible:ring-0"
							/>
							<Button
								type="submit"
								size="icon-sm"
								aria-label="Send"
								disabled={isPending || !input.trim()}
								className="rounded-lg"
							>
								<SendHorizonalIcon
									aria-hidden
									className="size-4"
								/>
							</Button>
						</div>
					</form>
				)}
			</SheetContent>
		</Sheet>
	);
}
