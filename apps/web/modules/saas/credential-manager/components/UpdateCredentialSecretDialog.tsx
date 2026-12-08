"use client";

/**
 * Replace the secret of a saved token, key or user + token in place. Every
 * connection that uses the credential keeps pointing at it, so nothing has
 * to be re-picked after a token is rotated or revoked (ADR-026).
 */

import { orpcClient } from "@shared/lib/orpc-client";
import { useMutation } from "@tanstack/react-query";
import { Button } from "@ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@ui/components/dialog";
import { Input } from "@ui/components/input";
import { Label } from "@ui/components/label";
import { RefreshCwIcon } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { toast } from "sonner";
import {
	GitHubTokenChecklist,
	type GitHubTokenRefusal,
	readGitHubTokenRefusal,
} from "./GitHubTokenChecklist";

/** Kinds whose secret is pasted in; OAuth grants reconnect at the provider. */
export const REPLACEABLE_CREDENTIAL_KINDS = new Set([
	"PAT",
	"API_KEY",
	"BASIC",
]);

type Props = {
	organizationId: string;
	credential: { id: string; label: string; kind: string };
	onUpdated: () => void;
};

export function UpdateCredentialSecretDialog({
	organizationId,
	credential,
	onUpdated,
}: Props) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [secret, setSecret] = useState("");
	const [username, setUsername] = useState("");
	const [tokenCheck, setTokenCheck] = useState<GitHubTokenRefusal | null>(
		null,
	);
	const [permissionsConfirmed, setPermissionsConfirmed] = useState(false);
	const isBasic = credential.kind === "BASIC";
	const secretLabel = credential.kind === "API_KEY" ? "key" : "token";

	const reset = () => {
		setSecret("");
		setUsername("");
		setTokenCheck(null);
		setPermissionsConfirmed(false);
	};

	const update = useMutation({
		mutationFn: () =>
			orpcClient.credentialManager.update({
				organizationId,
				id: credential.id,
				secret,
				username: isBasic ? username.trim() : undefined,
				confirmFineGrainedPermissions: permissionsConfirmed,
			}),
		onSuccess: () => {
			toast.success(
				`Updated the ${secretLabel} for “${credential.label}”`,
			);
			reset();
			setOpen(false);
			onUpdated();
		},
		onError: (error) => {
			const refusal = readGitHubTokenRefusal(error);
			if (refusal) {
				setTokenCheck(refusal);
				return;
			}
			toast.error(`Could not update the ${secretLabel}`, {
				description: error instanceof Error ? error.message : undefined,
			});
		},
	});

	const canSubmit =
		secret.trim().length > 0 &&
		(!isBasic || username.trim().length > 0) &&
		!update.isPending;

	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		if (canSubmit) {
			update.mutate();
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) {
					reset();
				}
			}}
		>
			<DialogTrigger asChild>
				<Button type="button" variant="outline" size="sm">
					<RefreshCwIcon className="size-4" aria-hidden="true" />
					Update {secretLabel}
				</Button>
			</DialogTrigger>
			<DialogContent>
				<form onSubmit={onSubmit} className="space-y-4">
					<DialogHeader>
						<DialogTitle>
							Update the {secretLabel} for “{credential.label}”
						</DialogTitle>
						<DialogDescription>
							Every connection that uses this credential switches
							to the new {secretLabel}. Nothing needs to be picked
							again.
						</DialogDescription>
					</DialogHeader>

					{isBasic ? (
						<div className="space-y-1.5">
							<Label htmlFor={`${id}-username`}>User name</Label>
							<Input
								id={`${id}-username`}
								value={username}
								onChange={(e) => setUsername(e.target.value)}
								autoComplete="off"
								required
							/>
						</div>
					) : null}

					<div className="space-y-1.5">
						<Label htmlFor={`${id}-secret`}>
							New {secretLabel}
						</Label>
						<Input
							id={`${id}-secret`}
							type="password"
							value={secret}
							onChange={(e) => {
								setSecret(e.target.value);
								setTokenCheck(null);
								setPermissionsConfirmed(false);
							}}
							autoComplete="off"
							spellCheck={false}
							required
						/>
					</div>

					{tokenCheck ? (
						<GitHubTokenChecklist
							refusal={tokenCheck}
							confirmed={permissionsConfirmed}
							onConfirmedChange={setPermissionsConfirmed}
						/>
					) : null}

					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							onClick={() => setOpen(false)}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={!canSubmit}>
							Update
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
