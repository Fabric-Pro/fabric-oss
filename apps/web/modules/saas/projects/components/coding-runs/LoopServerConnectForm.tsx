"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import {
	CopyIcon,
	KeyRoundIcon,
	MonitorIcon,
	PlusCircleIcon,
	RepeatIcon,
	TerminalIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

const TOKEN = /^fab_[A-Za-z0-9_-]{20,200}$/;

export interface LoopNotifySetup {
	url: string;
	secret: string;
	files: { config: string; secret: string };
}

export interface LoopPairingCode {
	requestId: string;
	code: string;
	expiresAt: string;
	portal: string;
	command: string;
}

async function copyText(text: string, what: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast.success(`Copied the ${what}`);
	} catch {
		toast.error(`Couldn't copy the ${what}`);
	}
}

/**
 * Connect a Fabric Loop server. By default with a pairing code: Fabric shows
 * a one-use code and the command to run on the server, which makes its own
 * token, sends it with the code, and keeps the notification setup itself.
 * Or by hand: its address and a Fabric Agents API token (loop:submit,
 * loop:read, loop:approve); Fabric checks the server, keeps the token as a
 * credential, and shows the notification setup once.
 */
export function LoopServerConnectForm({
	projectId,
	organizationId,
	canShare,
	onConnected,
	defaultOpen = false,
	guidedRepo,
}: {
	projectId: string;
	organizationId?: string | null;
	canShare: boolean;
	onConnected: (id: string) => void;
	/** Open at first, as when no server can take the work yet. */
	defaultOpen?: boolean;
	guidedRepo?: string;
}) {
	const id = useId();
	const queryClient = useQueryClient();
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [token, setToken] = useState("");
	const [scope, setScope] = useState<"PRIVATE" | "TEAM">("PRIVATE");
	const [setup, setSetup] = useState<LoopNotifySetup | null>(null);
	const [mode, setMode] = useState<"guided" | "pair" | "token">(
		guidedRepo ? "guided" : "pair",
	);
	const receiptKey = JSON.stringify([
		"pending-machine",
		organizationId,
		projectId,
		guidedRepo,
	]);
	const [pairing, setPairing] = useState<LoopPairingCode | null>(null);
	const handled = useRef("");
	const guided = mode === "guided";
	const [advanced, setAdvanced] = useState(false);

	useEffect(() => {
		if (!guidedRepo) {
			return;
		}
		try {
			const saved = JSON.parse(
				sessionStorage.getItem(receiptKey) ?? "null",
			);
			if (saved?.requestId && Date.parse(saved.expiresAt) > Date.now()) {
				setPairing({
					...saved,
					portal: window.location.origin,
					code: "",
					command: "",
				});
				setName(saved.name);
				setScope(saved.scope);
			}
		} catch {}
	}, [receiptKey, guidedRepo]);
	function forget() {
		setPairing(null);
		try {
			sessionStorage.removeItem(receiptKey);
		} catch {}
	}
	const pair = useMutation({
		mutationFn: () =>
			orpcClient.codingRuns.remoteServers.createPairing({
				projectId,
				organizationId,
				name: name.trim(),
				scope,
				...(guided && guidedRepo ? { guidedRepo } : {}),
			}),
		onSuccess: (created) => {
			if (
				guided &&
				(!created.requestId ||
					created.code ||
					created.portal !== window.location.origin)
			) {
				toast.error(
					"Check the portal address or use advanced pairing.",
				);
				return;
			}
			setPairing(created);
			if (guided) {
				try {
					sessionStorage.setItem(
						receiptKey,
						JSON.stringify({
							requestId: created.requestId,
							expiresAt: created.expiresAt,
							name,
							scope,
						}),
					);
				} catch {}
			}
		},
	});
	const requestId = pairing?.requestId;
	const status = useQuery({
		queryKey: ["pairing", projectId, organizationId, requestId],
		enabled: !!requestId,
		gcTime: 0,
		retry: 1,
		queryFn: () =>
			orpcClient.codingRuns.remoteServers.pairingStatus({
				projectId,
				organizationId,
				requestId: requestId ?? "",
				action: "status",
			}),
		refetchInterval: (q) =>
			!pairing ||
			[403, 404].includes(
				(q.state.error as { status?: number })?.status ?? 0,
			) ||
			Date.parse(pairing.expiresAt) <= Date.now() ||
			["connected", "expired", "cancelled"].includes(
				q.state.data?.state ?? "",
			)
				? false
				: Math.min(10000, 2000 + q.state.dataUpdateCount * 500),
	});
	const update = useMutation({
		mutationFn: (action: "approve" | "cancel") =>
			orpcClient.codingRuns.remoteServers.pairingStatus({
				projectId,
				organizationId,
				requestId: requestId ?? "",
				action,
				fingerprint: status.data?.fingerprint,
			}),
		onSuccess: (result) => {
			if (result.state === "cancelled") {
				forget();
			} else {
				void status.refetch();
			}
		},
		onError: (error) => {
			toast.error(error.message);
			void status.refetch();
		},
	});
	useEffect(() => {
		if (!pairing) {
			return;
		}
		const timeout = setTimeout(
			() => {
				// Let the server settle the race between expiry and a final acknowledgement.
				void status.refetch();
			},
			Math.max(0, Date.parse(pairing.expiresAt) - Date.now()) + 500,
		);
		return () => clearTimeout(timeout);
	}, [pairing, status.refetch]);
	const unavailable =
		status.isError &&
		[403, 404].includes((status.error as { status?: number })?.status ?? 0);
	const ended =
		unavailable ||
		status.data?.state === "cancelled" ||
		status.data?.state === "expired";
	const connected = status.isError ? undefined : status.data?.connectionId;
	useEffect(() => {
		if (!connected || !requestId || handled.current === requestId) {
			return;
		}
		handled.current = requestId;
		forget();
		void queryClient.invalidateQueries({
			queryKey: ["remoteAgentServers", projectId],
		});
		onConnected(connected);
		toast.success("Machine connected. Checking repository access.");
	}, [connected, requestId, queryClient, projectId, onConnected, receiptKey]);
	const handoff = pairing
		? "fabricagents://action/connect-machine?" +
			new URLSearchParams({
				portal: pairing.portal,
				request: pairing.requestId,
			})
		: "";
	const connect = useMutation({
		mutationFn: () =>
			orpcClient.codingRuns.remoteServers.connect({
				projectId,
				organizationId,
				name: name.trim(),
				url: url.trim(),
				scope,
				kind: "FABRIC_LOOP",
				token: token.trim(),
			}),
		onSuccess: async (server) => {
			// (a code still out is no longer wanted: this server was connected by hand)
			setPairing(null);
			setToken("");
			setName("");
			setUrl("");
			if ("notify" in server && server.notify) {
				setSetup(server.notify as LoopNotifySetup);
			}
			await queryClient.invalidateQueries({
				queryKey: ["remoteAgentServers", projectId],
			});
			onConnected(server.id);
		},
	});

	// The notification setup is shown outside the folding section: connecting
	// adds a server, which can fold the section (it starts open only while
	// none exists), and the secret is shown this once.
	return (
		<>
			<details
				open={defaultOpen || !!pairing || undefined}
				className="group rounded-md border border-dashed border-border/80 bg-muted/15 px-3 py-2"
			>
				<summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-foreground underline underline-offset-4">
					<RepeatIcon className="size-3.5 text-primary" />
					{guidedRepo
						? "Connect machine"
						: "Connect a Fabric Loop server"}
				</summary>
				<div className="mt-3 space-y-3 border-t border-border/60 pt-3">
					{!pairing && (
						<div className="flex flex-wrap items-center gap-2">
							{guidedRepo && guided && (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									aria-expanded={advanced}
									onClick={() => setAdvanced(!advanced)}
								>
									Advanced connection options
								</Button>
							)}
							{guidedRepo && !guided && (
								<Button
									type="button"
									size="sm"
									variant={guided ? "secondary" : "ghost"}
									onClick={() => setMode("guided")}
								>
									Fabric Agents
								</Button>
							)}
							{(!guided || advanced) && (
								<div
									role="radiogroup"
									aria-label="Alternate connection methods"
									className="flex flex-wrap items-center gap-1"
								>
									<Button
										type="button"
										size="sm"
										role="radio"
										aria-checked={mode === "pair"}
										variant={
											mode === "pair"
												? "secondary"
												: "ghost"
										}
										onClick={() => setMode("pair")}
									>
										<TerminalIcon className="size-4" />
										Pair with a code
									</Button>
									<Button
										type="button"
										size="sm"
										role="radio"
										aria-checked={mode === "token"}
										variant={
											mode === "token"
												? "secondary"
												: "ghost"
										}
										onClick={() => setMode("token")}
									>
										<KeyRoundIcon className="size-4" />
										Paste a token
									</Button>
								</div>
							)}
						</div>
					)}
					{guided && (
						<p className="text-sm">
							Allow work on <strong>{guidedRepo}</strong> through
							the outbound relay. Your provider and Git
							credentials stay on the machine.
						</p>
					)}
					<fieldset
						className="space-y-3"
						disabled={!!pairing || pair.isPending}
					>
						{mode === "token" && (
							<p className="text-xs leading-5 text-muted-foreground">
								Create an API token on the server with
								loop:submit, loop:read and loop:approve.
							</p>
						)}
						<div className="grid gap-3 sm:grid-cols-2">
							<div className="space-y-1.5">
								<Label
									htmlFor={`${id}-name`}
									className="text-xs"
								>
									Name
								</Label>
								<Input
									id={`${id}-name`}
									value={name}
									maxLength={80}
									placeholder="e.g. Build server"
									onChange={(event) =>
										setName(event.target.value)
									}
								/>
							</div>
							{mode === "token" && (
								<div className="space-y-1.5">
									<Label
										htmlFor={`${id}-url`}
										className="text-xs"
									>
										Server address
									</Label>
									<Input
										id={`${id}-url`}
										type="url"
										placeholder="https://loop.example.com"
										value={url}
										onChange={(event) =>
											setUrl(event.target.value)
										}
									/>
								</div>
							)}
							{mode === "token" && (
								<div className="space-y-1.5">
									<Label
										htmlFor={`${id}-token`}
										className="text-xs"
									>
										API token
									</Label>
									<Input
										id={`${id}-token`}
										type="password"
										autoComplete="off"
										placeholder="fab_…"
										value={token}
										onChange={(event) =>
											setToken(event.target.value)
										}
									/>
								</div>
							)}
							<div className="space-y-1.5">
								<Label
									htmlFor={`${id}-scope`}
									className="text-xs"
								>
									Who can use it
								</Label>
								<select
									id={`${id}-scope`}
									className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
									value={scope}
									onChange={(event) =>
										setScope(
											event.target.value as
												| "PRIVATE"
												| "TEAM",
										)
									}
								>
									<option value="PRIVATE">Only me</option>
									{canShare && (
										<option value="TEAM">
											My organization
										</option>
									)}
								</select>
							</div>
						</div>
					</fieldset>
					{mode === "token" ? (
						<Button
							type="button"
							size="sm"
							disabled={
								!name.trim() ||
								!url.trim() ||
								!TOKEN.test(token.trim())
							}
							loading={connect.isPending}
							onClick={() => connect.mutate()}
						>
							<PlusCircleIcon className="mr-1.5 size-3.5" />
							Check and connect
						</Button>
					) : (
						<Button
							type="button"
							size="sm"
							disabled={!name.trim() || (guided && !!pairing)}
							loading={pair.isPending}
							onClick={() => pair.mutate()}
						>
							{guided ? (
								<MonitorIcon className="mr-1.5 size-3.5" />
							) : (
								<TerminalIcon className="mr-1.5 size-3.5" />
							)}
							{guided
								? pairing
									? "Request created"
									: "Create connection request"
								: pairing
									? "New pairing code"
									: "Get a pairing code"}
						</Button>
					)}
					{guided && pairing && !ended && (
						<div className="space-y-2 text-sm">
							{status.data?.state === "confirm" ? (
								<>
									<p>
										Confirm only if Fabric Agents displays{" "}
										<strong className="font-mono">
											{status.data.fingerprint}
										</strong>{" "}
										on your machine.
									</p>
									<Button
										type="button"
										size="sm"
										disabled={update.isPending}
										onClick={() => update.mutate("approve")}
									>
										Numbers match
									</Button>
								</>
							) : status.data?.state === "approved" ? (
								<p>
									In Fabric Agents, select Review access and
									approve the repository.
								</p>
							) : (
								<>
									<a
										className="font-medium text-primary underline"
										href={handoff}
									>
										Open Fabric Agents
									</a>
									<p>
										Select Compare with portal in Settings →
										Server.
									</p>
									<details>
										<summary className="cursor-pointer">
											Another computer or team server
										</summary>
										<p>
											In the signed-in server settings,
											open Fabric Loop → Connect to a
											Fabric project and paste this
											request link.
										</p>
										<Button
											type="button"
											size="sm"
											variant="outline"
											onClick={() =>
												copyText(
													handoff,
													"request link",
												)
											}
										>
											Copy request link
										</Button>
									</details>
									<a
										target="_blank"
										rel="noopener noreferrer"
										className="underline"
										href="https://agents.fabric.pro"
									>
										Install Fabric Agents
									</a>
								</>
							)}
						</div>
					)}
					{ended && pairing && (
						<div>
							<output>
								Request{" "}
								{unavailable
									? "unavailable"
									: status.data?.state}
								.
							</output>{" "}
							<Button
								type="button"
								size="sm"
								variant="outline"
								onClick={forget}
							>
								Start again
							</Button>
						</div>
					)}
					{pairing && !ended && (
						<div className="flex flex-wrap items-center gap-2 text-sm">
							<output>
								{status.isError
									? "Connection status unavailable"
									: status.data?.state === "configuring"
										? "Configuring machine…"
										: "Waiting for machine"}
							</output>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => void status.refetch()}
							>
								Check now
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={
									update.isPending ||
									status.data?.state === "configuring"
								}
								onClick={() => update.mutate("cancel")}
							>
								Cancel request
							</Button>
						</div>
					)}
					{mode === "pair" && pairing && !ended && (
						<LoopPairingNotice pairing={pairing} />
					)}
					{(mode === "token" ? connect.error : pair.error) && (
						<p role="alert" className="text-sm text-destructive">
							{
								(mode === "token" ? connect.error : pair.error)
									?.message
							}
						</p>
					)}
				</div>
			</details>
			{setup && (
				<LoopNotifySetupNotice
					setup={setup}
					onDone={() => setSetup(null)}
				/>
			)}
		</>
	);
}

/**
 * A pairing code and the command to run on the Loop server with it. The
 * server appears in the list once it has paired.
 */
function LoopPairingNotice({ pairing }: { pairing: LoopPairingCode }) {
	const minutes = Math.max(
		1,
		Math.round(
			(new Date(pairing.expiresAt).getTime() - Date.now()) / 60_000,
		),
	);
	return (
		<output className="block space-y-2 rounded-md border border-primary/25 bg-primary/[0.04] p-3 text-xs leading-5">
			<p className="font-semibold text-foreground">
				Pairing code{" "}
				<code className="rounded bg-background px-1.5 py-0.5 font-mono text-sm tracking-widest">
					{pairing.code}
				</code>
			</p>
			<p className="text-muted-foreground">
				On the Loop server, run this with its own https address, or with{" "}
				<code className="font-mono">--relay</code> in place of{" "}
				<code className="font-mono">--server-url</code> when it has none
				(behind NAT, on a laptop). It makes a token for the Loop alone
				and sets up notifications itself. The code works once, for about{" "}
				{minutes} minute
				{minutes === 1 ? "" : "s"}; the server shows up here when it has
				paired.
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<code className="break-all rounded bg-background px-1.5 py-0.5 font-mono">
					{pairing.command}
				</code>
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="h-6 gap-1 px-2 text-[11px]"
					onClick={() => copyText(pairing.command, "command")}
				>
					<CopyIcon className="size-3" />
					Copy command
				</Button>
			</div>
		</output>
	);
}

/**
 * The notification setup for a Loop server, shown once: the address to put
 * in its notify.json and the secret for its notify-secret file.
 */
export function LoopNotifySetupNotice({
	setup,
	onDone,
}: {
	setup: LoopNotifySetup;
	onDone: () => void;
}) {
	const copy = copyText;
	return (
		<output className="block space-y-2 rounded-md border border-primary/25 bg-primary/[0.04] p-3 text-xs leading-5">
			<p className="font-semibold text-foreground">
				Let the Loop server tell Fabric when an item changes
			</p>
			<p className="text-muted-foreground">
				Pair the connection or use polling on a shared runner. For
				manual delivery on a dedicated runner, set <code>url</code>, the
				sender’s <code>tokenId</code> (ID only), and{" "}
				<code>workspaceId</code> in <code>{setup.files.config}</code> in
				the Loop’s data folder. Put only the secret in{" "}
				<code>{setup.files.secret}</code> (chmod 600). The secret is
				shown only now. Without them, runs still update every few
				minutes.
			</p>
			<div className="flex flex-wrap items-center gap-2">
				<code className="break-all rounded bg-background px-1.5 py-0.5 font-mono">
					{setup.url}
				</code>
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="h-6 gap-1 px-2 text-[11px]"
					onClick={() => copy(setup.url, "address")}
				>
					<CopyIcon className="size-3" />
					Copy address
				</Button>
				<Button
					type="button"
					size="sm"
					variant="outline"
					className="h-6 gap-1 px-2 text-[11px]"
					onClick={() => copy(setup.secret, "secret")}
				>
					<CopyIcon className="size-3" />
					Copy secret
				</Button>
				<Button
					type="button"
					size="sm"
					variant="ghost"
					className="h-6 px-2 text-[11px]"
					onClick={onDone}
				>
					Done
				</Button>
			</div>
		</output>
	);
}
