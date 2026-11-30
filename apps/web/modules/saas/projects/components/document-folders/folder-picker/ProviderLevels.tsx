"use client";

/**
 * The provider places of the document-folder picker: Google Drive's My Drive
 * and shared drives, the Dropbox root, and the connect prompt a Google Drive
 * or Dropbox level shows when the caller's connection cannot read it.
 */

import { Button } from "@ui/components/button";
import { HardDriveIcon, UsersIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
	accountFor,
	connectAccount,
	connectionName,
	connectNeeded,
	messageOf,
} from "../use-document-folders";
import type { Crumb } from "./folder-picker-paths";
import { Loading, OpenRow, type Scope, useBrowse } from "./level-parts";

/** The Google Drive places: My Drive and the shared drives. */
function useGooglePlaces(scope: Scope) {
	const roots = useBrowse(
		scope,
		{ kind: "roots" },
		{ source: "googledrive" },
	);
	const places =
		roots.data?.level === "roots" && roots.data.provider === "googledrive"
			? roots.data
			: null;
	return { roots, places };
}

/** What the connect prompt says, by source and what the refusal asks for. */
function connectPrompt(
	source: "googledrive" | "dropbox",
	needed: "connect" | "reconnect",
): { message: string; action: string } {
	if (source === "dropbox") {
		return {
			message: "Connect your Dropbox account to choose Dropbox folders.",
			action: "Connect Dropbox",
		};
	}
	return needed === "connect"
		? {
				message: "Connect your Google Drive account to choose folders.",
				action: "Connect Google",
			}
		: {
				message:
					"Reconnect Google to grant folder access. Fabric needs to read your Drive folders.",
				action: "Reconnect Google",
			};
}

/**
 * A Google Drive or Dropbox level that could not be read, with the way on:
 * connect the account, reconnect Google to grant folder access, or try again.
 * Connecting runs the Settings → Integrations flow in a popup, then reads
 * again.
 */
export function ConnectLevelError({
	source,
	error,
	organizationId,
	fallback,
	onRetry,
}: {
	source: "googledrive" | "dropbox";
	error: unknown;
	organizationId: string | null;
	fallback: string;
	onRetry: () => void;
}) {
	const needed = connectNeeded(source, error);
	const prompt = needed ? connectPrompt(source, needed) : null;
	const [connecting, setConnecting] = useState(false);
	const [connectError, setConnectError] = useState<string | null>(null);
	// Aborted when the level goes away, so a popup still open neither reads
	// again nor sets state on a screen that is gone.
	const mounted = useRef<AbortController | null>(null);
	useEffect(() => {
		const controller = new AbortController();
		mounted.current = controller;
		return () => controller.abort();
	}, []);

	const connect = async () => {
		const signal = mounted.current?.signal;
		setConnecting(true);
		setConnectError(null);
		try {
			await connectAccount(accountFor(source), organizationId, signal);
			if (!signal?.aborted) {
				onRetry();
			}
		} catch (connectFailure) {
			if (!signal?.aborted) {
				setConnectError(
					messageOf(
						connectFailure,
						`${connectionName(source)} could not be connected.`,
					),
				);
			}
		} finally {
			if (!signal?.aborted) {
				setConnecting(false);
			}
		}
	};

	return (
		<div className="space-y-2">
			<p
				role="alert"
				className="rounded-md border border-destructive/30 px-3 py-2 text-destructive text-sm"
			>
				{connectError ?? prompt?.message ?? messageOf(error, fallback)}
			</p>
			{prompt ? (
				<Button
					variant="outline"
					size="sm"
					onClick={connect}
					loading={connecting}
				>
					{prompt.action}
				</Button>
			) : (
				<Button variant="outline" size="sm" onClick={onRetry}>
					Retry
				</Button>
			)}
		</div>
	);
}

/** My Drive's root, or a shared drive's, as the folder level it opens. */
function googleDriveCrumb(place: { driveId: string; name: string }): Crumb {
	return {
		kind: "folder",
		place: "googledrive",
		driveId: place.driveId,
		// A drive's root folder has the drive's id.
		itemId: place.driveId,
		name: place.name,
		path: "/",
		driveName: place.name,
		ancestorIds: [],
	};
}

export function GooglePlacesLevel({
	scope,
	onOpen,
}: {
	scope: Scope;
	onOpen: (crumb: Crumb) => void;
}) {
	const { roots, places } = useGooglePlaces(scope);
	if (roots.isLoading) {
		return <Loading>Reading Google Drive…</Loading>;
	}
	if (roots.error) {
		return (
			<ConnectLevelError
				source="googledrive"
				error={roots.error}
				organizationId={scope.organizationId}
				fallback="Google Drive could not be reached. Try again in a moment."
				onRetry={() => void roots.refetch()}
			/>
		);
	}
	if (!places) {
		return null;
	}
	return (
		<ul className="divide-y rounded-lg border">
			<OpenRow
				icon={HardDriveIcon}
				label="My Drive"
				onOpen={() =>
					onOpen(
						googleDriveCrumb({
							driveId: places.myDrive.driveId,
							name: places.myDrive.name,
						}),
					)
				}
			/>
			<OpenRow
				icon={UsersIcon}
				label="Shared drives"
				onOpen={() => onOpen({ kind: "sharedDrives" })}
			/>
		</ul>
	);
}

/**
 * The Dropbox place: the reader's root (the team's space, or their own
 * Dropbox), which opens its folders. The root itself cannot be connected.
 */
export function DropboxPlacesLevel({
	scope,
	onOpen,
}: {
	scope: Scope;
	onOpen: (crumb: Crumb) => void;
}) {
	const roots = useBrowse(scope, { kind: "roots" }, { source: "dropbox" });
	if (roots.isLoading) {
		return <Loading>Reading Dropbox…</Loading>;
	}
	if (roots.error) {
		return (
			<ConnectLevelError
				source="dropbox"
				error={roots.error}
				organizationId={scope.organizationId}
				fallback="Dropbox could not be reached. Try again in a moment."
				onRetry={() => void roots.refetch()}
			/>
		);
	}
	const root =
		roots.data?.level === "roots" && roots.data.provider === "dropbox"
			? roots.data.root
			: null;
	if (!root) {
		return null;
	}
	return (
		<ul className="divide-y rounded-lg border">
			<OpenRow
				icon={HardDriveIcon}
				label={root.name}
				onOpen={() =>
					onOpen({
						kind: "folder",
						place: "dropbox",
						driveId: root.driveId,
						name: root.name,
						path: "/",
						driveName: root.name,
					})
				}
			/>
		</ul>
	);
}

export function SharedDrivesLevel({
	scope,
	onOpen,
}: {
	scope: Scope;
	onOpen: (crumb: Crumb) => void;
}) {
	const { roots, places } = useGooglePlaces(scope);
	if (roots.isLoading) {
		return <Loading>Reading your shared drives…</Loading>;
	}
	if (roots.error) {
		return (
			<ConnectLevelError
				source="googledrive"
				error={roots.error}
				organizationId={scope.organizationId}
				fallback="Your shared drives could not be read. Try again in a moment."
				onRetry={() => void roots.refetch()}
			/>
		);
	}
	const drives = places?.sharedDrives ?? [];
	if (drives.length === 0) {
		return (
			<p className="text-muted-foreground text-sm">
				You are not a member of any shared drive.
			</p>
		);
	}
	return (
		<ul className="divide-y rounded-lg border">
			{drives.map((drive) => (
				<OpenRow
					key={drive.driveId}
					icon={UsersIcon}
					label={drive.name}
					onOpen={() => onOpen(googleDriveCrumb(drive))}
				/>
			))}
		</ul>
	);
}
