import { createHash } from "node:crypto";
import {
	discoveryMatch,
	explicitReferences,
} from "@repo/ai/lib/stella-evidence";
import {
	type WorkspaceDocumentContentActor,
	WorkspaceDocumentContentError,
	type WorkspaceDocumentContentInput,
	type WorkspaceDocumentContentPage,
} from "@repo/database/src/workspace-document-content";
import { rethrowIfDispatchStopped } from "@repo/utils/dispatch-guard";
import {
	ContextReadError,
	type ProjectContextReadInput,
	type ProjectContextSnapshot,
} from "../context-quality/project-reader";
import {
	CONTEXT_SELECTION_MAX_PACKET_BYTES,
	CONTEXT_SELECTION_MAX_SOURCE_BYTES,
	ContextAssemblyError,
	type ContextAssemblyErrorCode,
	type ContextSelectionActor,
	type ContextSelectionReference,
	contextSelectionActorSchema,
	contextSelectionInputSchema,
	type SelectedContextPacket,
	type SelectedContextSource,
} from "./contracts";
import type { searchRelated } from "./semantic-focus";

export interface ContextAssemblyDependencies {
	searchRelated?: typeof searchRelated;
	authorizeProject: (actor: ContextSelectionActor) => Promise<void>;
	readProject: (
		input: ProjectContextReadInput,
	) => Promise<ProjectContextSnapshot>;
	readWorkspace: (
		actor: WorkspaceDocumentContentActor,
		input: WorkspaceDocumentContentInput,
	) => Promise<WorkspaceDocumentContentPage>;
}
const digest = (text: string) =>
	createHash("sha256").update(text, "utf8").digest("hex");
function mapped(error: unknown): ContextAssemblyError {
	if (error instanceof ContextAssemblyError) {
		return error;
	}
	if (
		error instanceof ContextReadError ||
		error instanceof WorkspaceDocumentContentError
	) {
		const code: ContextAssemblyErrorCode =
			error.code === "INVALID_SCOPE" ||
			error.code === "INVALID_REVISION" ||
			error.code === "REVISION_REQUIRED" ||
			error.code === "OUT_OF_RANGE"
				? "INVALID_INPUT"
				: error.code;
		return new ContextAssemblyError(code);
	}
	return new ContextAssemblyError("UNAVAILABLE");
}
// Search only the already authorized, revision-checked snapshot. A miss
// returns a short, explicitly labelled preview, never another source.
function focusExcerpt(body: string, focus: string, related?: string) {
	if (related) {
		// Index text is a locator only. Always slice the exact authorized body.
		const start = body.indexOf(related);
		if (start >= 0) {
			// Never label a prefix of a larger indexed passage as evidence.
			// The byte, packet and token fitters apply to this complete span.
			const text = body.slice(start, start + related.length);
			return {
				offset: Array.from(body.slice(0, start)).length,
				text,
				matchEnd: text.length,
			};
		}
	}
	const match = discoveryMatch(body, focus, 600, "focus");
	if (!match) {
		return {
			offset: 0,
			matchEnd: Number.POSITIVE_INFINITY,
			text: Array.from(body.slice(0, 640)).slice(0, 320).join(""),
		};
	}
	const before = body.slice(0, match.hit);
	const line = before.lastIndexOf("\n") + 1;
	// Start at a nearby line boundary. On long lines prefer the match
	// to a long prefix that could consume the user's entire token budget.
	const start = match.hit - line <= 64 ? line : match.hit;
	const offset = Array.from(body.slice(0, start)).length;
	return {
		offset,
		matchEnd: match.hit + match.length - start,
		text: Array.from(body.slice(start, start + 2400))
			.slice(0, 1200)
			.join(""),
	};
}
function excerpt(text: string) {
	let content = "";
	let characters = 0;
	let bytes = 0;
	for (const point of text) {
		const size = Buffer.byteLength(point, "utf8");
		if (bytes + size > CONTEXT_SELECTION_MAX_SOURCE_BYTES) {
			break;
		}
		content += point;
		characters++;
		bytes += size;
	}
	return { content, characters, bytes };
}
function wireBytes(value: unknown) {
	return Buffer.byteLength(JSON.stringify(value), "utf8");
}

// Only rebalance oversized packets. Keep the complete short sources and share
// the remaining wire budget across long excerpts regardless of selection order.
function fitPacket(
	packet: SelectedContextPacket,
	refs: ContextSelectionReference[],
) {
	if (wireBytes(packet) <= CONTEXT_SELECTION_MAX_PACKET_BYTES) {
		return;
	}
	// Prefer dropping one large optional to losing later short references.
	// If required sources already need trimming, retain small optionals
	// within the same fair share instead of omitting everything.
	const optional = packet.sources
		.filter((source) => !source.ref.required)
		.map((source) => ({ source, size: wireBytes(source.content) }))
		.sort(
			(a, b) =>
				b.size - a.size ||
				b.source.selectionIndex - a.source.selectionIndex,
		);
	for (const { source, size } of optional) {
		if (
			packet.sources.length > 1 &&
			size <= CONTEXT_SELECTION_MAX_PACKET_BYTES / packet.sources.length
		) {
			break;
		}
		packet.sources.splice(packet.sources.indexOf(source), 1);
		packet.omissions.push({
			selectionIndex: source.selectionIndex,
			ref: refs[source.selectionIndex],
			reason: "BUDGET_EXCEEDED",
		});
		packet.omissions.sort((a, b) => a.selectionIndex - b.selectionIndex);
		if (wireBytes(packet) <= CONTEXT_SELECTION_MAX_PACKET_BYTES) {
			return;
		}
	}
	// Preserve the single-source refusal for pathological JSON expansion.
	if (packet.sources.length < 2) {
		throw new ContextAssemblyError("BUDGET_EXCEEDED");
	}
	shareWireBudget(packet);
}

function shareWireBudget(packet: SelectedContextPacket) {
	const sizes = packet.sources
		.map((source) => ({ source, size: wireBytes(source.content) - 2 }))
		.sort((a, b) => a.size - b.size);
	// nextOffset can grow from null to a ten-digit position. Other fields
	// stay the same size or shrink. finish checks the exact serialized result.
	let available =
		CONTEXT_SELECTION_MAX_PACKET_BYTES -
		wireBytes(packet) +
		sizes.reduce((sum, item) => sum + item.size - 6, 0);
	for (const [index, { source, size }] of sizes.entries()) {
		const share = Math.floor(available / (sizes.length - index));
		if (size <= share) {
			available -= size;
			continue;
		}
		let used = 0;
		let end = 0;
		for (const point of source.content) {
			const bytes = wireBytes(point) - 2;
			if (used + bytes > share) {
				break;
			}
			used += bytes;
			end += point.length;
		}
		available -= used;
		trimSource(source, source.content.slice(0, end));
	}
}
function trimSource(source: SelectedContextSource, content: string) {
	if (!content) {
		throw new ContextAssemblyError("BUDGET_EXCEEDED");
	}
	source.content = content;
	source.byteLength = Buffer.byteLength(content);
	source.excerptHash = digest(content);
	source.truncated = true;
	source.range.returnedCharacters = Array.from(content).length;
	source.range.nextOffset =
		source.range.offset + source.range.returnedCharacters;
}
function finish(packet: SelectedContextPacket): SelectedContextPacket {
	// Content and all metadata participate in the digest. Fixed construction order
	// plus parsed strict references make the effective packet deterministic.
	const { selectionHash: _hash, ...effective } = packet;
	packet.selectionHash = digest(JSON.stringify(effective));
	if (
		Buffer.byteLength(JSON.stringify(packet), "utf8") >
		CONTEXT_SELECTION_MAX_PACKET_BYTES
	) {
		throw new ContextAssemblyError("BUDGET_EXCEEDED");
	}
	return packet;
}
function pin(ref: ContextSelectionReference, revision: string) {
	// Inspection and reassembly with the resulting effective pin serialize identically.
	return ref.sourceKind === "project_context"
		? {
				sourceKind: ref.sourceKind,
				sourceId: ref.sourceId,
				expectedRevision: revision,
				required: ref.required,
			}
		: {
				sourceKind: ref.sourceKind,
				workspaceId: ref.workspaceId,
				documentId: ref.documentId,
				expectedRevision: revision,
				required: ref.required,
				offset: ref.offset,
			};
}
function validateIdentity(
	actor: ContextSelectionActor,
	ref: ContextSelectionReference,
	source: ProjectContextSnapshot | WorkspaceDocumentContentPage,
) {
	if (
		source.organizationId !== actor.organizationId ||
		!("revision" in source) ||
		!/^[a-f0-9]{64}$/.test(source.revision)
	) {
		throw new ContextAssemblyError("UNAVAILABLE");
	}
	if (ref.expectedRevision && ref.expectedRevision !== source.revision) {
		throw new ContextAssemblyError("STALE_REVISION");
	}
	if (ref.sourceKind === "project_context") {
		if (
			!("sourceId" in source) ||
			source.sourceId !== ref.sourceId ||
			source.projectId !== actor.projectId
		) {
			throw new ContextAssemblyError("UNAVAILABLE");
		}
	} else if (
		!("id" in source) ||
		source.id !== ref.documentId ||
		source.workspaceId !== ref.workspaceId ||
		source.offset !== ref.offset
	) {
		throw new ContextAssemblyError("UNAVAILABLE");
	}
}
/** Caller-only current-read packet. References and revisions never grant publication or historical access. */
export function createSelectedContextAssembler(
	dependencies: ContextAssemblyDependencies,
) {
	const authorize = async (actor: ContextSelectionActor) => {
		try {
			await dependencies.authorizeProject(actor);
		} catch (error) {
			throw mapped(error);
		}
	};
	const read = async (
		actor: ContextSelectionActor,
		ref: ContextSelectionReference,
	) => {
		const source =
			ref.sourceKind === "project_context"
				? await dependencies.readProject({
						...actor,
						sourceId: ref.sourceId,
						expectedRevision: ref.expectedRevision,
					})
				: await dependencies.readWorkspace(
						{
							userId: actor.userId,
							organizationId: actor.organizationId,
						},
						{
							workspaceId: ref.workspaceId,
							documentId: ref.documentId,
							expectedRevision: ref.expectedRevision,
							offset: ref.offset,
							limit: CONTEXT_SELECTION_MAX_SOURCE_BYTES,
						},
					);
		validateIdentity(actor, ref, source);
		const body = "content" in source ? source.content : source.text;
		// Existing Project reader promises a complete bounded body; enforce that exact identity here too.
		if ("content" in source && digest(body) !== source.revision) {
			throw new ContextAssemblyError("UNAVAILABLE");
		}
		return source;
	};
	const render = (
		actor: ContextSelectionActor,
		ref: ContextSelectionReference,
		source: ProjectContextSnapshot | WorkspaceDocumentContentPage,
		focus?: string,
		related?: string,
	) => {
		const body = "content" in source ? source.content : source.text;
		const window =
			focus && ref.sourceKind === "project_context"
				? focusExcerpt(body, focus, related)
				: undefined;
		const clipped = excerpt(window?.text ?? body);
		const offset =
			ref.sourceKind === "workspace_document"
				? ref.offset
				: (window?.offset ?? 0);
		const totalCharacters =
			"content" in source
				? Array.from(body).length
				: source.totalCharacters;
		const totalNext = offset + clipped.characters;
		const sourceId =
			ref.sourceKind === "project_context"
				? ref.sourceId
				: ref.documentId;
		const href =
			ref.sourceKind === "project_context"
				? `/api/v1/projects/${encodeURIComponent(actor.projectId)}/context-quality/sources/${encodeURIComponent(sourceId)}`
				: `/api/v1/workspaces/${encodeURIComponent(ref.workspaceId)}/documents/${encodeURIComponent(sourceId)}/content`;
		// IDs are bounded at validation; keep the final encoded citation bounded too.
		if (href.length > 4096) {
			throw new ContextAssemblyError("UNAVAILABLE");
		}
		return {
			matchEnd: window?.matchEnd,
			source: {
				ref: pin(ref, source.revision),
				title: Array.from(
					"title" in source ? source.title : source.filename,
				)
					.slice(0, 240)
					.join(""),
				sourceRevision: source.revision,
				excerptHash: digest(clipped.content),
				content: clipped.content,
				byteLength: clipped.bytes,
				truncated:
					(!!window && offset > 0) || totalNext < totalCharacters,
				indexingExcluded:
					"indexingExcluded" in source
						? source.indexingExcluded
						: false,
				contentRole: "reference_data" as const,
				readMode: "direct" as const,
				...(window ? { focusMatched: false } : {}),
				range: {
					offset,
					returnedCharacters: clipped.characters,
					nextOffset: totalNext < totalCharacters ? totalNext : null,
					offsetUnit: "unicode_code_points" as const,
				},
				citation: {
					href,
					sourceKind: ref.sourceKind,
					sourceId,
					revision: source.revision,
				},
			},
		};
	};
	return async (
		rawActor: ContextSelectionActor,
		rawInput: unknown,
	): Promise<SelectedContextPacket> => {
		const actorResult = contextSelectionActorSchema.safeParse(rawActor);
		const inputResult = contextSelectionInputSchema.safeParse(rawInput);
		if (!actorResult.success || !inputResult.success) {
			throw new ContextAssemblyError("INVALID_INPUT");
		}
		const actor = actorResult.data;
		const input = inputResult.data;
		await authorize(actor);
		const packet: SelectedContextPacket = {
			version: 1,
			organizationId: actor.organizationId,
			projectId: actor.projectId,
			currentRead: true,
			snapshotConsistent: false,
			historicalVersionsAvailable: false,
			contentRole: "reference_data",
			selectionHash: "0".repeat(64),
			sources: [],
			omissions: [],
		};
		const candidates = new Map<string, ProjectContextSnapshot>();
		let skipped = false;
		const related = new Map<string, string>();
		const semanticFocus =
			input.semantic &&
			input.focus &&
			!explicitReferences(input.focus)?.length
				? input.focus
				: undefined;
		for (const [selectionIndex, ref] of input.selections.entries()) {
			let source: Omit<SelectedContextSource, "selectionIndex">;
			try {
				const snapshot = await read(actor, ref);
				const result = render(actor, ref, snapshot, input.focus);
				source = result.source;
				if (
					semanticFocus &&
					result.matchEnd === Number.POSITIVE_INFINITY &&
					"sourceId" in snapshot &&
					!snapshot.indexingExcluded
				) {
					candidates.set(snapshot.sourceId, snapshot);
				} else if (
					input.semantic &&
					result.matchEnd === Number.POSITIVE_INFINITY
				) {
					skipped = true;
				}
			} catch (error) {
				const refusal = mapped(error);
				if (ref.required || refusal.code === "UNAVAILABLE") {
					throw refusal;
				}
				packet.omissions.push({
					selectionIndex,
					ref,
					reason: "UNAVAILABLE",
				});
				continue;
			}
			packet.sources.push({ selectionIndex, ...source });
		}
		if (input.semantic) {
			packet.semanticStatus = skipped ? "skipped" : "not_needed";
		}
		// Only after all required reads and pins succeed. No workspace content,
		// excluded source, raw document or optional refusal goes to the provider.
		if (semanticFocus && candidates.size) {
			packet.semanticStatus = "unavailable";
			try {
				const hits = await dependencies.searchRelated?.(
					actor,
					semanticFocus,
					[...candidates.keys()],
				);
				if (hits) {
					packet.semanticStatus = "searched";
					for (const hit of hits) {
						const candidate = candidates.get(hit.contextId);
						const passage = hit.content?.trim();
						if (
							!candidate ||
							related.has(hit.contextId) ||
							hit.projectId !== actor.projectId ||
							hit.conversationBundleId ||
							!passage ||
							!candidate.content.includes(passage)
						) {
							continue;
						}
						related.set(hit.contextId, passage);
					}
				}
			} catch (error) {
				rethrowIfDispatchStopped(error);
			}
			for (const source of packet.sources) {
				if (source.ref.sourceKind !== "project_context") {
					continue;
				}
				const id = source.ref.sourceId;
				const snapshot = candidates.get(id);
				const passage = related.get(id);
				if (snapshot && passage) {
					Object.assign(
						source,
						render(
							actor,
							source.ref,
							snapshot,
							semanticFocus,
							passage,
						).source,
					);
				}
			}
		}
		const initial = packet.sources.map((source) => ({
			hash: source.excerptHash,
			range: { ...source.range },
			index: source.selectionIndex,
		}));
		const limit = input.maxContentTokens;
		if (limit === undefined) {
			// Keep the original packet shape and digest for existing clients.
			fitPacket(packet, input.selections);
		} else {
			// Fit excerpts first. A tight token cap can make even large optional
			// sources fit without sacrificing their citations to the wire cap.
			const { createContentBudgetFitter } = await import(
				"./content-budget"
			);
			const fitExcerpts = createContentBudgetFitter(limit, trimSource);
			const originals = packet.sources;
			packet.sources = originals.map((s) => ({
				...s,
				range: { ...s.range },
			}));
			packet.contentBudget = fitExcerpts(packet.sources);
			if (wireBytes(packet) > CONTEXT_SELECTION_MAX_PACKET_BYTES) {
				fitPacket(packet, input.selections);
				if (packet.sources.length < originals.length) {
					// Share the freed space among survivors without dropping
					// more citations or fetching the sources a second time.
					const kept = new Set(
						packet.sources.map((s) => s.selectionIndex),
					);
					packet.sources = originals.filter((s) =>
						kept.has(s.selectionIndex),
					);
					if (
						wireBytes(packet) > CONTEXT_SELECTION_MAX_PACKET_BYTES
					) {
						shareWireBudget(packet);
					}
				}
				packet.contentBudget = fitExcerpts(packet.sources);
			}
		}
		// Recheck accepted pins after all asynchronous source reads; no partial packet
		// escapes if an accepted optional source was revoked or changed in the meantime.
		for (const source of packet.sources) {
			try {
				const original = initial.find(
					(entry) => entry.index === source.selectionIndex,
				);
				const snapshot = await read(actor, source.ref);
				const passage =
					source.ref.sourceKind === "project_context"
						? related.get(source.ref.sourceId)
						: undefined;
				const { source: confirmed, matchEnd } = render(
					actor,
					source.ref,
					snapshot,
					input.focus,
					passage,
				);
				// Test the original span after both budget passes. Re-matching
				// clipped text could turn a longer issue key into a false hit.
				if (matchEnd !== undefined) {
					source.focusMatched = source.content.length >= matchEnd;
					if (passage && source.focusMatched) {
						source.semanticMatch = true;
					}
				}
				if (
					confirmed.indexingExcluded !== source.indexingExcluded ||
					confirmed.excerptHash !== original?.hash ||
					JSON.stringify(confirmed.range) !==
						JSON.stringify(original?.range)
				) {
					throw new ContextAssemblyError("STALE_REVISION");
				}
			} catch (error) {
				throw mapped(error);
			}
		}
		await authorize(actor);
		return finish(packet);
	};
}
