"use client";
import { recentChatLabel } from "@saas/prompts/lib/prompt-starters";

/**
 * HistoryTabContent - the rows of Fabric Agent's conversation history.
 *
 * A row shows a conversation's title, whether it was research, when it last
 * changed, a line of its last message and, where it matters, that it is pinned
 * or shared with the organization and by whom. A conversation the viewer owns
 * offers the changes the viewer can make to it (pin, rename, share, archive or
 * restore, delete); a conversation someone else shared offers none, since it is
 * read-only. The rows hold no state: the panel around them decides what each
 * change does.
 */

import type { ConversationListItem } from "@saas/agents/lib/conversation-list";

import { Button } from "@ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@ui/components/dropdown-menu";
import { cn } from "@ui/lib";
import { formatDistanceToNow } from "date-fns";
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	Bookmark,
	BookmarkCheck,
	MoreHorizontalIcon,
	PencilIcon,
	Trash,
	UsersIcon,
} from "lucide-react";

export interface HistoryTabContentProps {
	conversations: ConversationListItem[];
	activeConversationId: string | null;
	/** What to say when there is nothing to list. */
	emptyTitle?: string;
	showRecentHeading?: boolean;
	emptyHint?: string;
	onSelectConversation: (conversation: ConversationListItem) => void;
	/** The changes a person can make to a conversation of their own. Left out, the row offers none. */
	onTogglePin?: (id: string) => void;
	onRenameConversation?: (conversation: ConversationListItem) => void;
	onShareConversation?: (conversation: ConversationListItem) => void;
	onArchiveConversation?: (conversation: ConversationListItem) => void;
	onRestoreConversation?: (conversation: ConversationListItem) => void;
	onDeleteConversation?: (conversation: ConversationListItem) => void;
}

function RowMenu({
	conversation,
	onRename,
	onShare,
	onArchive,
	onRestore,
	onDelete,
}: {
	conversation: ConversationListItem;
	onRename?: (conversation: ConversationListItem) => void;
	onShare?: (conversation: ConversationListItem) => void;
	onArchive?: (conversation: ConversationListItem) => void;
	onRestore?: (conversation: ConversationListItem) => void;
	onDelete?: (conversation: ConversationListItem) => void;
}) {
	const archived = conversation.status === "ARCHIVED";
	const shared = conversation.visibility === "ORGANIZATION";
	const title = recentChatLabel(conversation.title);
	if (!(onRename || onShare || onArchive || onRestore || onDelete)) {
		return null;
	}
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					className="h-7 w-7 rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
					aria-label={`More actions for ${title}`}
					onClick={(event) => event.stopPropagation()}
				>
					<MoreHorizontalIcon
						strokeWidth={2.5}
						className="h-3.5 w-3.5"
						aria-hidden
					/>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				data-stella-menu=""
				align="end"
				onClick={(e) => e.stopPropagation()}
			>
				{onRename ? (
					<DropdownMenuItem onSelect={() => onRename(conversation)}>
						<PencilIcon className="mr-2 h-3.5 w-3.5" aria-hidden />
						Rename
					</DropdownMenuItem>
				) : null}
				{onShare ? (
					<DropdownMenuItem onSelect={() => onShare(conversation)}>
						<UsersIcon className="mr-2 h-3.5 w-3.5" aria-hidden />
						{shared
							? "Sharing settings"
							: "Share with your organization"}
					</DropdownMenuItem>
				) : null}
				{archived && onRestore ? (
					<DropdownMenuItem onSelect={() => onRestore(conversation)}>
						<ArchiveRestoreIcon
							className="mr-2 h-3.5 w-3.5"
							aria-hidden
						/>
						Restore
					</DropdownMenuItem>
				) : null}
				{!archived && onArchive ? (
					<DropdownMenuItem onSelect={() => onArchive(conversation)}>
						<ArchiveIcon className="mr-2 h-3.5 w-3.5" aria-hidden />
						Archive
					</DropdownMenuItem>
				) : null}
				{onDelete ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							className="text-destructive focus:text-destructive"
							onSelect={() => onDelete(conversation)}
						>
							<Trash className="mr-2 h-3.5 w-3.5" aria-hidden />
							Delete
						</DropdownMenuItem>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function HistoryTabContent({
	conversations,
	activeConversationId,
	showRecentHeading = true,
	emptyTitle = "No conversations yet",
	emptyHint = "Start a new chat to begin",
	onSelectConversation,
	onTogglePin,
	onRenameConversation,
	onShareConversation,
	onArchiveConversation,
	onRestoreConversation,
	onDeleteConversation,
}: HistoryTabContentProps) {
	if (conversations.length === 0) {
		return (
			<output className="block px-5 py-4 text-sm leading-5 text-muted-foreground [overflow-wrap:anywhere]">
				<span className="block text-foreground">{emptyTitle}</span>
				<span className="mt-1 block text-xs leading-4">
					{emptyHint}
				</span>
			</output>
		);
	}

	const pinned = conversations.filter((c) => c.pinned);
	const recent = conversations.filter((c) => !c.pinned);
	return (
		<ul className="space-y-0.5 px-2 py-1">
			{[...pinned, ...recent].map((conv, index) => {
				const isActive = activeConversationId === conv.id;
				const title = recentChatLabel(conv.title);
				const preview =
					conv.lastMessage?.trim() ||
					"Open this run to review the conversation.";
				const timeAgo = formatDistanceToNow(new Date(conv.updatedAt), {
					addSuffix: true,
				});
				const shared = conv.visibility === "ORGANIZATION";
				const mine = conv.isOwn;

				return (
					<li key={conv.id}>
						{(index === 0 &&
							(showRecentHeading || pinned.length > 0)) ||
						(pinned.length > 0 && index === pinned.length) ? (
							<h3 className="px-2.5 pt-3 pb-1 text-xs font-normal text-muted-foreground">
								{conv.pinned ? "Pinned" : "Recent"}
							</h3>
						) : null}
						<div className="group relative">
							<button
								type="button"
								onClick={() => onSelectConversation(conv)}
								aria-current={isActive ? "true" : undefined}
								className={cn(
									"w-full cursor-pointer overflow-hidden rounded-md text-left motion-safe:transition-colors motion-safe:duration-150",
									"focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
									isActive
										? "bg-card text-foreground"
										: "text-muted-foreground hover:bg-card/65 hover:text-foreground",
								)}
							>
								<div className="px-2.5 py-2">
									<div className="min-w-0">
										<p
											title={title}
											className={cn(
												"truncate text-sm leading-5",
												mine &&
													"pr-14 sm:pr-0 sm:group-hover:pr-14 sm:group-focus-within:pr-14",
												isActive && "font-normal",
											)}
										>
											{title}
										</p>
										<span className="sr-only">
											{conv.engine === "research"
												? "Deep research"
												: "Chat"}
										</span>
										<span className="sr-only">
											{preview}
										</span>
										<time
											dateTime={new Date(
												conv.updatedAt,
											).toISOString()}
											className="sr-only"
										>
											{timeAgo}
										</time>
										{shared || !mine ? (
											<div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
												<span className="inline-flex items-center gap-1">
													<UsersIcon
														className="h-2.5 w-2.5"
														aria-hidden
													/>
													{mine
														? "Shared with your organization"
														: `Shared by ${conv.owner.name}`}
												</span>
											</div>
										) : null}
									</div>
								</div>
							</button>

							{mine ? (
								<div className="absolute right-1 top-1 z-10 flex items-center gap-0.5 opacity-100 motion-safe:transition-opacity sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
									{onTogglePin && conv.status === "ACTIVE" ? (
										<Button
											variant="ghost"
											size="icon-sm"
											className={cn(
												"h-7 w-7 rounded-md",
												"text-muted-foreground hover:bg-background hover:text-foreground",
												conv.pinned &&
													"text-foreground",
											)}
											onClick={(event) => {
												event.stopPropagation();
												onTogglePin(conv.id);
											}}
											aria-label={`Pin ${title}`}
											aria-pressed={conv.pinned}
										>
											{conv.pinned ? (
												<BookmarkCheck
													className="h-3.5 w-3.5"
													strokeWidth={2.1}
													aria-hidden
												/>
											) : (
												<Bookmark
													className="h-3.5 w-3.5"
													strokeWidth={2.1}
													aria-hidden
												/>
											)}
										</Button>
									) : null}
									<RowMenu
										conversation={conv}
										onRename={onRenameConversation}
										onShare={onShareConversation}
										onArchive={onArchiveConversation}
										onRestore={onRestoreConversation}
										onDelete={onDeleteConversation}
									/>
								</div>
							) : null}
						</div>
					</li>
				);
			})}
		</ul>
	);
}
