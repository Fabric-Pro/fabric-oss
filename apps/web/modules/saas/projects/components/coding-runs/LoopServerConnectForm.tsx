"use client";

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { CopyIcon, PlusCircleIcon, RepeatIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

const TOKEN = /^fab_[A-Za-z0-9_-]{20,200}$/;

export interface LoopNotifySetup {
	url: string;
	secret: string;
	files: { config: string; secret: string };
}

/**
 * Connect a Fabric Loop server: its address and a Fabric Agents API token
 * (loop:submit, loop:read, loop:approve). Fabric checks the server, keeps the
 * token as a credential, and shows the notification setup once.
 */
export function LoopServerConnectForm({
	projectId,
	organizationId,
	canShare,
	onConnected,
	defaultOpen = false,
}: {
	projectId: string;
	organizationId?: string | null;
	canShare: boolean;
	onConnected: (id: string) => void;
	/** Open at first, as when no server can take the work yet. */
	defaultOpen?: boolean;
}) {
	const id = useId();
	const queryClient = useQueryClient();
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [token, setToken] = useState("");
	const [scope, setScope] = useState<"PRIVATE" | "TEAM">("PRIVATE");
	const [setup, setSetup] = useState<LoopNotifySetup | null>(null);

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

	return (
		<details
			open={defaultOpen || undefined}
			className="group rounded-md border border-dashed border-border/80 bg-muted/15 px-3 py-2"
		>
			<summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-foreground underline underline-offset-4">
				<RepeatIcon className="size-3.5 text-primary" />
				Connect a Fabric Loop server
			</summary>
			<div className="mt-3 space-y-3 border-t border-border/60 pt-3">
				<p className="text-xs leading-5 text-muted-foreground">
					A Fabric Loop server takes each run as a Loop item: it
					plans, builds with its own agents, checks the work and opens
					a pull request. Create an API token on it with loop:submit,
					loop:read and loop:approve.
				</p>
				<div className="grid gap-3 sm:grid-cols-2">
					<div className="space-y-1.5">
						<Label htmlFor={`${id}-name`} className="text-xs">
							Name
						</Label>
						<Input
							id={`${id}-name`}
							value={name}
							maxLength={80}
							placeholder="e.g. Build server"
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
					<div className="space-y-1.5">
						<Label htmlFor={`${id}-url`} className="text-xs">
							Server address
						</Label>
						<Input
							id={`${id}-url`}
							type="url"
							placeholder="https://loop.example.com"
							value={url}
							onChange={(event) => setUrl(event.target.value)}
						/>
					</div>
					<div className="space-y-1.5">
						<Label htmlFor={`${id}-token`} className="text-xs">
							API token
						</Label>
						<Input
							id={`${id}-token`}
							type="password"
							autoComplete="off"
							placeholder="fab_…"
							value={token}
							onChange={(event) => setToken(event.target.value)}
						/>
					</div>
					<div className="space-y-1.5">
						<Label htmlFor={`${id}-scope`} className="text-xs">
							Who can use it
						</Label>
						<select
							id={`${id}-scope`}
							className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
							value={scope}
							onChange={(event) =>
								setScope(
									event.target.value as "PRIVATE" | "TEAM",
								)
							}
						>
							<option value="PRIVATE">Only me</option>
							{canShare && (
								<option value="TEAM">My organization</option>
							)}
						</select>
					</div>
				</div>
				<Button
					type="button"
					size="sm"
					disabled={
						!name.trim() || !url.trim() || !TOKEN.test(token.trim())
					}
					loading={connect.isPending}
					onClick={() => connect.mutate()}
				>
					<PlusCircleIcon className="mr-1.5 size-3.5" />
					Check and connect
				</Button>
				{connect.error && (
					<p role="alert" className="text-sm text-destructive">
						{connect.error.message}
					</p>
				)}
				{setup && (
					<LoopNotifySetupNotice
						setup={setup}
						onDone={() => setSetup(null)}
					/>
				)}
			</div>
		</details>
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
	const copy = async (text: string, what: string) => {
		try {
			await navigator.clipboard.writeText(text);
			toast.success(`Copied the ${what}`);
		} catch {
			toast.error(`Couldn't copy the ${what}`);
		}
	};
	return (
		<output className="block space-y-2 rounded-md border border-primary/25 bg-primary/[0.04] p-3 text-xs leading-5">
			<p className="font-semibold text-foreground">
				Let the Loop server tell Fabric when an item changes
			</p>
			<p className="text-muted-foreground">
				In the Loop's data folder, put the address in{" "}
				<code>{setup.files.config}</code> as{" "}
				<code>{`{ "url": "…" }`}</code>, and the secret alone in{" "}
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
