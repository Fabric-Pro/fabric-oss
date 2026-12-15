import { createHash, createHmac, randomBytes } from "node:crypto";
import { db } from "@repo/database";
import { toAbsoluteUrl } from "@repo/utils/base-url";
import { z } from "zod";
import { isLoopRepo } from "./loop-readiness";

// Distinct from a legacy SHA-256 code. The column holds only a version,
// salted grant digest and proof digest. No redeemable code in storage.
export const deviceProof = z
	.object({
		requestId: z.string().regex(/^[a-zA-Z0-9_-]{10,80}$/),
		verifier: z.string().regex(/^[a-f0-9]{64}$/),
	})
	.strict();
export const hashProof = (value: string) =>
	createHash("sha256").update(value).digest("hex");
export const deviceEnabled = () =>
	process.env.FABRIC_LOOP_GUIDED_PAIRING !== "false";
export async function deviceGrant(
	projectId: string,
	userId: string,
	scope: string,
) {
	const project = await db.project.findUnique({
		where: { id: projectId },
		select: {
			name: true,
			organizationId: true,
			organization: { select: { name: true } },
			repositoryOwner: true,
			repositoryName: true,
		},
	});
	if (
		!project?.organizationId ||
		!project.repositoryOwner ||
		!project.repositoryName
	) {
		return null;
	}
	const repo = (
		project.repositoryOwner +
		"/" +
		project.repositoryName
	).toLowerCase();
	if (!isLoopRepo(repo)) {
		return null;
	}
	const grant = {
		portal: new URL(toAbsoluteUrl("/")).origin,
		organization: project.organization?.name,
		project: project.name,
		scope,
		repo,
	};
	return {
		grant,
		digest: hashProof(
			JSON.stringify([projectId, project.organizationId, userId, grant]),
		),
	};
}
export function newDeviceHash(digest: string) {
	return ["v1", randomBytes(16).toString("hex"), digest].join(":");
}
export function parseDeviceHash(value: string) {
	const match =
		/^v1:([0-9a-f]{32}):([0-9a-f]{64})(?::([0-9a-f]{64})(:approved)?)?$/.exec(
			value,
		);
	if (!match) {
		return null;
	}
	return {
		digest: match[2],
		challenge: match[3],
		approved: Boolean(match[4]),
	};
}
// A device may announce only its public fingerprint. The portal owner
// compares it in the authenticated project before the grant can be read.
export async function inspectDevice(
	proof: z.infer<typeof deviceProof>,
	commitRepo?: string,
	token?: string,
) {
	if (!deviceEnabled()) {
		return null;
	}
	const row = await db.projectLoopPairing.findUnique({
		where: { id: proof.requestId },
	});
	if (!row || row.expiresAt <= new Date()) {
		return null;
	}
	if (row.scope !== "PRIVATE" && row.scope !== "TEAM") {
		return null;
	}
	const scope: "PRIVATE" | "TEAM" = row.scope;
	const [grantHash, receipt, ...extra] = row.codeHash.split(":paired:");
	if (
		extra.length ||
		(row.consumedAt &&
			(!commitRepo || !token || !receipt || !row.connectionId)) ||
		(!row.consumedAt && receipt)
	) {
		return null;
	}
	const state = parseDeviceHash(grantHash);
	if (!state) {
		return null;
	}
	const challenge = hashProof(proof.verifier);
	if (!state.challenge && !commitRepo) {
		const result = await db.projectLoopPairing.updateMany({
			where: {
				id: row.id,
				codeHash: row.codeHash,
				consumedAt: null,
				expiresAt: { gt: new Date() },
			},
			data: { codeHash: `${row.codeHash}:${challenge}` },
		});
		return result.count === 1 ? { pending: true as const } : null;
	}
	if (challenge !== state.challenge) {
		return null;
	}
	if (!state.approved) {
		return commitRepo ? null : { pending: true as const };
	}
	const bound = await deviceGrant(row.projectId, row.userId, row.scope);
	if (
		!bound ||
		state.digest !== bound.digest ||
		(commitRepo && bound.grant.repo !== commitRepo)
	) {
		return null;
	}
	// Retry only an identical enrollment after a dropped response. Derive the
	// same notification key without reading a stored credential. Only its
	// domain-separated digest survives in the single-use request.
	const secret =
		token && commitRepo
			? createHmac("sha256", proof.verifier)
					.update(
						JSON.stringify([
							"loop-notify-v1",
							row.id,
							grantHash,
							commitRepo,
							token,
						]),
					)
					.digest("base64url")
			: null;
	const expected = secret ? hashProof(`loop-receipt-v1:${secret}`) : null;
	if (row.consumedAt && receipt !== expected) {
		return null;
	}
	return {
		pairing: {
			id: row.id,
			name: row.name,
			userId: row.userId,
			scope,
			projectId: row.projectId,
		},
		claim: secret
			? {
					codeHash: grantHash,
					receipt: `${grantHash}:paired:${expected}`,
					secret,
					connectionId: row.connectionId,
				}
			: null,
		pending: false as const,
		grant: bound.grant,
		codeHash: row.codeHash,
	};
}
