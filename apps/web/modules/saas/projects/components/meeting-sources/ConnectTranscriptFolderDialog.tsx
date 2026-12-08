"use client";

/**
 * Choosing OneDrive or SharePoint folders whose transcripts a project imports
 * (Fizzy #3507).
 *
 * The folders shown are the viewer's own OneDrive, including folders others
 * shared that they added to it as shortcuts, or the libraries of the
 * SharePoint sites they follow or search for, read with their Microsoft
 * connection, which is also what the sync will read them with. Folders from
 * different places can be chosen in one go. The card's disclosure is shown
 * before the button that completes the connection, and there is no choice to
 * skip the files already there: connecting imports them.
 */

import { ORPCError } from "@orpc/client";
import { TRANSCRIPT_FOLDER_IMPORT_DISCLOSURE } from "@repo/utils";
import { orpcClient } from "@shared/lib/orpc-client";
import { orpc } from "@shared/lib/orpc-query-utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@ui/components/badge";
import { Button } from "@ui/components/button";
import { Checkbox } from "@ui/components/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import {
	ChevronRightIcon,
	FolderIcon,
	LibraryIcon,
	Loader2Icon,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

interface FolderRef {
	driveId: string;
	itemId: string;
	name: string;
	webUrl?: string | null;
}

/**
 * Where the browser is: the OneDrive root, or SharePoint's sites and then a
 * site's libraries, then each folder opened. A library opens at its top folder.
 */
type Level =
	| { kind: "onedrive"; name: string }
	| { kind: "sites"; name: string }
	| { kind: "libraries"; name: string; siteId: string }
	| { kind: "folder"; name: string; driveId: string; itemId: string };

const ONEDRIVE: Level = { kind: "onedrive", name: "My OneDrive" };
const SHAREPOINT: Level = { kind: "sites", name: "SharePoint sites" };
/** Graph's name for a drive's top folder. */
const LIBRARY_ROOT = "root";

/** Names a level's row in the level above it, so going back can return to it. */
function rowOf(level: Level): string {
	switch (level.kind) {
		case "libraries":
			return `site:${level.siteId}`;
		case "folder":
			return level.itemId === LIBRARY_ROOT
				? `library:${level.driveId}`
				: keyOf(level);
		default:
			return level.kind;
	}
}

type RowRef = (row: string) => (element: HTMLButtonElement | null) => void;

/** What a level asks the server for. */
function browseInputOf(level: Level, siteSearch: string) {
	switch (level.kind) {
		case "onedrive":
			return {};
		case "sites":
			return {
				sharePoint: siteSearch
					? { kind: "sites" as const, search: siteSearch }
					: { kind: "sites" as const },
			};
		case "libraries":
			return {
				sharePoint: {
					kind: "libraries" as const,
					siteId: level.siteId,
				},
			};
		case "folder":
			return { driveId: level.driveId, itemId: level.itemId };
	}
}

/** A site or a library: opened, never chosen itself at this level. */
function PlaceList({
	places,
	empty,
	rowRef,
	onOpen,
}: {
	places: Array<{ name: string; level: Level }>;
	empty: ReactNode;
	rowRef: RowRef;
	onOpen: (level: Level) => void;
}) {
	if (places.length === 0) {
		return <p className="text-muted-foreground text-sm">{empty}</p>;
	}
	return (
		<ul className="divide-y rounded-lg border">
			{places.map((place) => (
				<li key={rowOf(place.level)}>
					<button
						ref={rowRef(rowOf(place.level))}
						type="button"
						className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm"
						onClick={() => onOpen(place.level)}
					>
						<LibraryIcon
							aria-hidden="true"
							className="size-4 shrink-0 text-muted-foreground"
						/>
						<span className="truncate">{place.name}</span>
					</button>
				</li>
			))}
		</ul>
	);
}

/**
 * What a level holds that connecting it would import: its transcripts, and
 * its MP4 recordings, which are transcribed (Fizzy #3634).
 */
function describeLevelFiles(transcripts: number, recordings: number): string {
	const parts = [
		...(transcripts > 0
			? [
					`${transcripts} supported transcript${transcripts === 1 ? "" : "s"}`,
				]
			: []),
		...(recordings > 0
			? [`${recordings} recording${recordings === 1 ? "" : "s"}`]
			: []),
	];
	return parts.length > 0
		? `${parts.join(" and ")} here`
		: "no supported transcripts here yet";
}

function keyOf(folder: { driveId: string; itemId: string }): string {
	return `${folder.driveId}:${folder.itemId}`;
}

export function ConnectTranscriptFolderDialog({
	projectId,
	organizationId,
	open,
	onOpenChange,
	onConnected,
}: {
	projectId: string;
	organizationId: string | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onConnected?: () => void;
}) {
	const queryClient = useQueryClient();
	const [path, setPath] = useState<Level[]>([ONEDRIVE]);
	const [siteField, setSiteField] = useState("");
	const [siteSearch, setSiteSearch] = useState("");
	const [selected, setSelected] = useState<Map<string, FolderRef>>(
		() => new Map(),
	);
	const [connecting, setConnecting] = useState(false);
	const currentCheckboxId = useId();
	const level = path[path.length - 1] ?? ONEDRIVE;
	const inSharePoint = path[0]?.kind === "sites";

	const { data, isLoading, error } = useQuery({
		...orpc.projects.meetingTranscriptSync.browseFolders.queryOptions({
			input: {
				projectId,
				organizationId,
				...browseInputOf(level, siteSearch),
			},
		}),
		enabled: open,
		retry: false,
	});
	const notConnected =
		error instanceof ORPCError &&
		(error.data as { code?: string } | undefined)?.code ===
			"MICROSOFT_NOT_CONNECTED";

	const reset = () => {
		setPath([ONEDRIVE]);
		setSiteField("");
		setSiteSearch("");
		setSelected(new Map());
	};

	const toggle = (folder: FolderRef, checked: boolean) => {
		setSelected((previous) => {
			const next = new Map(previous);
			if (checked) {
				// Only what the connection takes, not the listing's extras.
				next.set(keyOf(folder), {
					driveId: folder.driveId,
					itemId: folder.itemId,
					name: folder.name,
					...(folder.webUrl !== undefined
						? { webUrl: folder.webUrl }
						: {}),
				});
			} else {
				next.delete(keyOf(folder));
			}
			return next;
		});
	};

	const connect = async () => {
		setConnecting(true);
		try {
			const { connected, importStarted } =
				await orpcClient.projects.meetingTranscriptSync.connectFolders({
					projectId,
					organizationId,
					folders: Array.from(selected.values()),
				});
			if (!importStarted) {
				toast.warning(
					"Connected, but importing could not be started. Use Reconnect on the folder to try again.",
				);
			} else
				toast.success(
					connected === 1
						? "Folder connected. Its transcripts are being imported."
						: `${connected} folders connected. Their transcripts are being imported.`,
				);
			await queryClient.invalidateQueries({
				queryKey: orpc.projects.meetingTranscriptSync.listFolders.key(),
			});
			onConnected?.();
			reset();
			onOpenChange(false);
		} catch (connectError) {
			toast.error(
				connectError instanceof Error && connectError.message
					? connectError.message
					: "The folders could not be connected.",
			);
		} finally {
			setConnecting(false);
		}
	};

	const folders = data?.folders ?? [];
	const currentFolder: FolderRef | null =
		level.kind === "folder"
			? { driveId: level.driveId, itemId: level.itemId, name: level.name }
			: null;
	const sharePoint = data?.sharePoint;

	// The row that was pressed goes away with its level, and focus with it.
	// Opening a level moves focus to its name; going back returns it to the row
	// that was opened, once that level has loaded.
	const levelName = useRef<HTMLHeadingElement>(null);
	const rows = useRef(new Map<string, HTMLButtonElement>());
	const [focus, setFocus] = useState<{ row: string | null } | null>(null);
	const returnedTo = useRef<string | null>(null);
	const rowRef: RowRef = (row) => (element) => {
		if (element) {
			rows.current.set(row, element);
		} else {
			rows.current.delete(row);
		}
	};
	const openLevel = (next: Level) => {
		setPath([...path, next]);
		setFocus({ row: null });
	};
	const goBackTo = (index: number) => {
		const left = path[index + 1];
		setPath(path.slice(0, index + 1));
		setFocus({ row: left ? rowOf(left) : null });
	};
	useEffect(() => {
		if (!focus) {
			return;
		}
		const row = focus.row ? rows.current.get(focus.row) : undefined;
		(row ?? levelName.current)?.focus();
		returnedTo.current = row ? focus.row : null;
		// Still loading: the row may be on its way.
		if (row || !focus.row || !isLoading) {
			setFocus(null);
		}
	}, [focus, isLoading]);
	// A level shown from cache can lose that row when its fresh list arrives.
	useEffect(() => {
		const row = returnedTo.current;
		if (!data || !row || rows.current.has(row)) {
			return;
		}
		returnedTo.current = null;
		const active = document.activeElement;
		// The dialog takes focus itself when the element that had it goes away.
		if (
			!active ||
			active === document.body ||
			active.getAttribute("role") === "dialog"
		) {
			levelName.current?.focus();
		}
	}, [data]);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) {
					reset();
				}
				onOpenChange(next);
			}}
		>
			<DialogContent className="grid-cols-[minmax(0,1fr)] max-h-[90vh] max-w-2xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>Connect transcript folder</DialogTitle>
					<DialogDescription>
						Choose OneDrive or SharePoint folders that hold meeting
						transcripts. Only files directly in a folder are
						imported, not its subfolders.
					</DialogDescription>
				</DialogHeader>

				<fieldset className="flex gap-2">
					<legend className="sr-only">Where to look</legend>
					{[
						{ label: "OneDrive", root: ONEDRIVE },
						{ label: "SharePoint", root: SHAREPOINT },
					].map(({ label, root }) => {
						const pressed =
							inSharePoint === (root.kind === "sites");
						return (
							<Button
								key={label}
								type="button"
								size="sm"
								variant={pressed ? "secondary" : "outline"}
								aria-pressed={pressed}
								onClick={() => setPath([root])}
							>
								{label}
							</Button>
						);
					})}
				</fieldset>

				{level.kind === "sites" && (
					<form
						className="flex gap-2"
						onSubmit={(event) => {
							event.preventDefault();
							setSiteSearch(siteField.trim());
						}}
					>
						<Input
							aria-label="Search SharePoint sites"
							placeholder="Search sites by name"
							maxLength={200}
							value={siteField}
							onChange={(event) =>
								setSiteField(event.target.value)
							}
						/>
						<Button type="submit" variant="outline">
							Search
						</Button>
					</form>
				)}

				<nav
					aria-label="Folder path"
					className="flex flex-wrap items-center gap-1 text-sm"
				>
					{path.map((step, index) => (
						<span
							key={`${step.kind}-${step.name}-${index}`}
							className="flex items-center gap-1"
						>
							{index > 0 && (
								<ChevronRightIcon
									aria-hidden="true"
									className="size-3.5 text-muted-foreground"
								/>
							)}
							{index === path.length - 1 ? (
								<h3
									ref={levelName}
									tabIndex={-1}
									className="font-medium"
								>
									{step.name}
								</h3>
							) : (
								<button
									type="button"
									className="underline"
									onClick={() => goBackTo(index)}
								>
									{step.name}
								</button>
							)}
						</span>
					))}
				</nav>

				{notConnected ? (
					<p
						role="alert"
						className="rounded border px-3 py-2 text-sm"
					>
						Connect your Microsoft account in Settings →
						Integrations to choose OneDrive or SharePoint folders.
					</p>
				) : error ? (
					<p role="alert" className="text-destructive text-sm">
						{error.message ||
							`${inSharePoint ? "SharePoint" : "OneDrive"} could not be read.`}
					</p>
				) : isLoading ? (
					<p className="flex items-center gap-2 text-muted-foreground text-sm">
						<Loader2Icon
							aria-hidden="true"
							className="size-4 animate-spin"
						/>
						{inSharePoint
							? "Reading SharePoint…"
							: "Reading OneDrive…"}
					</p>
				) : sharePoint?.status === "unavailable" ? (
					<p className="text-muted-foreground text-sm">
						SharePoint is not available to this Microsoft account.
					</p>
				) : level.kind === "sites" ? (
					<PlaceList
						places={(sharePoint?.sites ?? []).map((site) => ({
							name: site.name,
							level: {
								kind: "libraries",
								name: site.name,
								siteId: site.siteId,
							},
						}))}
						empty={
							siteSearch
								? "No SharePoint site matches."
								: "You follow no SharePoint sites. Search for one by name."
						}
						rowRef={rowRef}
						onOpen={openLevel}
					/>
				) : level.kind === "libraries" ? (
					<PlaceList
						places={(sharePoint?.libraries ?? []).map(
							(library) => ({
								name: library.name,
								level: {
									kind: "folder",
									name: library.name,
									driveId: library.driveId,
									itemId: LIBRARY_ROOT,
								},
							}),
						)}
						empty="No document libraries in this site."
						rowRef={rowRef}
						onOpen={openLevel}
					/>
				) : (
					<div className="space-y-3">
						{currentFolder && (
							<div className="flex items-center gap-2 rounded border px-3 py-2 text-sm">
								<Checkbox
									id={currentCheckboxId}
									checked={selected.has(keyOf(currentFolder))}
									onCheckedChange={(checked) =>
										toggle(currentFolder, checked === true)
									}
								/>
								<label htmlFor={currentCheckboxId}>
									Use this folder —{" "}
									{describeLevelFiles(
										data?.transcriptFileCount ?? 0,
										data?.recordingFileCount ?? 0,
									)}
								</label>
							</div>
						)}
						{folders.length === 0 ? (
							<p className="text-muted-foreground text-sm">
								No folders inside this one.
							</p>
						) : (
							<ul className="divide-y rounded-lg border">
								{folders.map((folder) => (
									<li
										key={keyOf(folder)}
										className="flex items-center gap-3 px-3 py-2"
									>
										<Checkbox
											aria-label={`Select ${folder.name}`}
											checked={selected.has(
												keyOf(folder),
											)}
											onCheckedChange={(checked) =>
												toggle(folder, checked === true)
											}
										/>
										<button
											ref={rowRef(keyOf(folder))}
											type="button"
											className="flex min-w-0 grow items-center gap-2 text-left text-sm"
											onClick={() =>
												openLevel({
													kind: "folder",
													name: folder.name,
													driveId: folder.driveId,
													itemId: folder.itemId,
												})
											}
										>
											<FolderIcon
												aria-hidden="true"
												className="size-4 shrink-0 text-muted-foreground"
											/>
											<span className="truncate">
												{folder.name}
											</span>
											{folder.shared && (
												<Badge
													status="info"
													className="shrink-0"
												>
													Shared with you
												</Badge>
											)}
											<span className="ml-auto shrink-0 text-muted-foreground text-xs">
												{folder.childCount} item
												{folder.childCount === 1
													? ""
													: "s"}
											</span>
										</button>
									</li>
								))}
							</ul>
						)}
						{data?.truncated && (
							<p className="text-muted-foreground text-xs">
								This folder holds more than can be listed here.
							</p>
						)}
					</div>
				)}

				{selected.size > 0 && (
					<p className="text-sm">
						Selected:{" "}
						{Array.from(selected.values())
							.map((folder) => folder.name)
							.join(", ")}
					</p>
				)}

				<p className="rounded border bg-muted/50 px-3 py-2 text-sm">
					{TRANSCRIPT_FOLDER_IMPORT_DISCLOSURE}
				</p>

				<DialogFooter>
					<Button
						variant="outline"
						onClick={() => onOpenChange(false)}
					>
						Cancel
					</Button>
					<Button
						onClick={connect}
						disabled={selected.size === 0 || connecting}
					>
						{connecting && (
							<Loader2Icon
								aria-hidden="true"
								className="mr-1.5 size-4 animate-spin"
							/>
						)}
						Connect{" "}
						{selected.size > 1
							? `${selected.size} folders`
							: "folder"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
