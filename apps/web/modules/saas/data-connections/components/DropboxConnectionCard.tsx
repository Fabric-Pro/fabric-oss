"use client";

import {
	hasPermission,
	Permissions,
	resolveOrgPermissions,
} from "@repo/permissions";
import {
	connectAccount,
	messageOf,
	useReturnFocus,
} from "@saas/projects/components/document-folders/use-document-folders";
import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@ui/components/alert-dialog";
import { Button } from "@ui/components/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@ui/components/card";
import { CheckCircle2Icon, ExternalLinkIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useDropboxAvailability } from "../hooks/useDropboxAvailability";
import { toFriendlyPermissionError } from "../lib/permission-error-copy";

const DROPBOX_DOCS_HREF = "/docs/integrations/dropbox";

/** The person's own Dropbox connection in this organization. */
function dropboxStatusQueryKey(organizationId: string | null | undefined) {
	return ["oauth-status", "DROPBOX", organizationId] as const;
}

/**
 * The Dropbox provider page's connection panel (Fizzy #2808). Dropbox has
 * no runtime actions: the connection is the person's own Dropbox account,
 * which project document folders read with. Connecting runs the same
 * sign-in the Add context → Dropbox tab runs, so either place leaves the
 * person connected for the other.
 */
export function DropboxConnectionCard({
	organizationId,
	userRole,
}: {
	organizationId: string | null | undefined;
	userRole: string | null | undefined;
}) {
	const queryClient = useQueryClient();
	const {
		available,
		isLoading: isCheckingAvailability,
		isError: availabilityFailed,
	} = useDropboxAvailability(organizationId);

	const granted = resolveOrgPermissions(userRole);
	const canConnect = hasPermission(granted, Permissions.INTEGRATION_USE);
	const canDisconnect = hasPermission(
		granted,
		Permissions.INTEGRATION_DISCONNECT,
	);

	const statusQuery = useQuery({
		queryKey: dropboxStatusQueryKey(organizationId),
		queryFn: () =>
			orpcClient.integrations.oauth.status({
				provider: "DROPBOX",
				organizationId,
			}),
		enabled: available,
		// Connecting from Add context and coming back must show it.
		staleTime: 0,
		refetchOnMount: "always",
	});

	const refresh = async () => {
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: dropboxStatusQueryKey(organizationId),
			}),
			// The Connections tile and this page's integration list.
			queryClient.invalidateQueries({
				queryKey: ["workflow-integration-status"],
			}),
			queryClient.invalidateQueries({
				queryKey: ["workflow-integrations"],
			}),
		]);
	};

	// Aborted when the page goes away, so a popup still open neither
	// refreshes nor sets state on a screen that is gone.
	const mounted = useRef<AbortController | null>(null);
	useEffect(() => {
		const controller = new AbortController();
		mounted.current = controller;
		return () => controller.abort();
	}, []);

	const [connecting, setConnecting] = useState(false);
	const connect = async () => {
		const signal = mounted.current?.signal;
		setConnecting(true);
		try {
			// Resolves true once the popup reports success or is closed, so
			// the status read afterwards is what says whether it worked.
			const finished = await connectAccount(
				"DROPBOX",
				organizationId ?? null,
				signal,
			);
			if (signal?.aborted) {
				return;
			}
			await refresh();
			if (signal?.aborted) {
				return;
			}
			// One neutral note when the sign-in failed, or the window was
			// closed without connecting.
			const latest = queryClient.getQueryData<{ connected?: boolean }>(
				dropboxStatusQueryKey(organizationId),
			);
			if (!finished || !latest?.connected) {
				toast.info("Dropbox was not connected.");
			}
		} catch (error) {
			if (!signal?.aborted) {
				toast.error(
					messageOf(error, "Dropbox could not be connected."),
				);
			}
		} finally {
			if (!signal?.aborted) {
				setConnecting(false);
			}
		}
	};

	const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
	const disconnectFocus = useReturnFocus();
	const disconnectMutation = useMutation({
		mutationFn: () =>
			orpcClient.integrations.oauth.disconnect({
				provider: "DROPBOX",
				organizationId,
			}),
		onSuccess: async () => {
			setConfirmingDisconnect(false);
			toast.success("Dropbox disconnected");
			await refresh();
		},
		onError: (error) => {
			toast.error(
				toFriendlyPermissionError(
					error,
					"Dropbox could not be disconnected",
				),
			);
		},
	});

	const status = statusQuery.data;
	const account = status?.name || status?.email || status?.login || null;

	let body: ReactNode;
	if (isCheckingAvailability) {
		body = (
			<p className="text-sm text-muted-foreground">
				Checking whether Dropbox is available...
			</p>
		);
	} else if (availabilityFailed) {
		body = (
			<p className="text-sm text-destructive" role="alert">
				Could not check whether Dropbox is available. Reload the page to
				try again.
			</p>
		);
	} else if (!available) {
		body = (
			<p className="text-sm text-muted-foreground">
				Dropbox is not available in this organization yet. It needs
				document folders turned on for the organization and a Dropbox
				app set up for Fabric. Ask your Fabric administrator.
			</p>
		);
	} else if (statusQuery.isLoading) {
		body = (
			<p className="text-sm text-muted-foreground">
				Loading your Dropbox connection...
			</p>
		);
	} else if (statusQuery.isError) {
		body = (
			<p className="text-sm text-destructive" role="alert">
				Could not load your Dropbox connection.
			</p>
		);
	} else if (status?.connected) {
		body = (
			<div className="flex flex-wrap items-start justify-between gap-4">
				<div className="space-y-1">
					<p className="flex items-center gap-2 text-sm font-medium">
						<CheckCircle2Icon
							className="size-4 text-success"
							aria-hidden="true"
						/>
						Connected
					</p>
					{account ? (
						<p className="text-sm text-muted-foreground">
							Signed in as {account}
						</p>
					) : null}
					{canDisconnect ? null : (
						<p className="text-sm text-muted-foreground">
							Only organization admins can disconnect Dropbox
							here. You can remove Fabric from the connected apps
							in your Dropbox account settings.
						</p>
					)}
				</div>
				<div className="flex flex-wrap gap-2">
					{/* A grant revoked or expired at Dropbox still reads as
					    connected here; signing in again replaces it. */}
					{canConnect ? (
						<Button
							variant="outline"
							onClick={connect}
							loading={connecting}
						>
							Reconnect
						</Button>
					) : null}
					{canDisconnect ? (
						<Button
							variant="outline"
							onClick={(event) => {
								disconnectFocus.remember(event.currentTarget);
								setConfirmingDisconnect(true);
							}}
						>
							Disconnect
						</Button>
					) : null}
				</div>
			</div>
		);
	} else {
		body = (
			<div className="flex flex-wrap items-start justify-between gap-4">
				<div className="space-y-1">
					<p className="text-sm font-medium">Not connected</p>
					<p className="text-sm text-muted-foreground">
						{canConnect
							? "Connect your Dropbox to choose its folders in your projects. Fabric asks only for permission to read your files."
							: "Your role in this organization cannot connect Dropbox."}
					</p>
				</div>
				{canConnect ? (
					<Button onClick={connect} loading={connecting}>
						Connect Dropbox
					</Button>
				) : null}
			</div>
		);
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>Your Dropbox connection</CardTitle>
				<CardDescription>
					Project document folders read your Dropbox with this
					connection. It is personal: each teammate connects their own
					Dropbox, and Fabric never writes to it.
				</CardDescription>
			</CardHeader>
			<CardContent>{body}</CardContent>

			<AlertDialog
				open={confirmingDisconnect}
				onOpenChange={(open) => {
					if (!open && !disconnectMutation.isPending) {
						setConfirmingDisconnect(false);
					}
				}}
			>
				<AlertDialogContent
					onCloseAutoFocus={disconnectFocus.onCloseAutoFocus}
				>
					<AlertDialogHeader>
						<AlertDialogTitle>Disconnect Dropbox?</AlertDialogTitle>
						<AlertDialogDescription>
							Project document folders read with this connection
							will ask to Reconnect until you connect Dropbox
							again. Files already imported stay in their
							projects.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel
							disabled={disconnectMutation.isPending}
						>
							Cancel
						</AlertDialogCancel>
						<AlertDialogAction
							variant="error"
							disabled={disconnectMutation.isPending}
							onClick={(event) => {
								event.preventDefault();
								disconnectMutation.mutate();
							}}
						>
							Disconnect
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</Card>
	);
}

/** How to use the connection, beside the panel on the Dropbox page. */
export function DropboxHowToCard({
	organizationId,
}: {
	organizationId: string | null | undefined;
}) {
	// No steps for a Dropbox tab the organization does not have.
	const { available } = useDropboxAvailability(organizationId);
	if (!available) {
		return null;
	}
	return (
		<Card>
			<CardHeader>
				<CardTitle>How to use it</CardTitle>
			</CardHeader>
			<CardContent className="space-y-4">
				<ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
					<li>Open a project and go to its Context tab.</li>
					<li>Click Add context and choose the Dropbox tab.</li>
					<li>
						Click Choose Dropbox folders and pick one or more
						folders.
					</li>
				</ol>
				<p className="text-sm text-muted-foreground">
					Fabric imports the files in each folder as project context
					and keeps them in step with the folder.
				</p>
				<a
					href={DROPBOX_DOCS_HREF}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex items-center gap-2 text-sm text-primary hover:underline"
				>
					Dropbox guide
					<ExternalLinkIcon className="size-4" aria-hidden="true" />
					<span className="sr-only">(opens in a new tab)</span>
				</a>
			</CardContent>
		</Card>
	);
}
