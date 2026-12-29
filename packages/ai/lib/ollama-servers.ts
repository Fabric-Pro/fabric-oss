import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isOrganizationMember } from "@repo/database";
import {
	fetchAgentEndpoint,
	isAgentHostExplicitlyAllowed,
	validateCustomProviderUrl,
} from "@repo/utils/agent-endpoint";
import { z } from "zod";
import {
	type AnswerModelSnapshot,
	answerRouteHash,
} from "./answer-model-snapshot";

const tag = z.string().regex(/^[\w][\w./:-]{0,119}$/);
const server = z
	.object({
		organizationId: z.string().min(1),
		name: z.string().trim().min(1).max(40),
		baseUrl: z
			.string()
			.transform((s) => s.trim().replace(/\/+$/, ""))
			.refine(
				(s) =>
					isAgentHostExplicitlyAllowed(s) &&
					!validateCustomProviderUrl(s) &&
					new URL(s).pathname === "/v1",
			),
		models: z.array(tag).max(128).optional(),
	})
	.strict();
type Server = z.infer<typeof server>;
type Tags = string[] | null;

// Only an operator can bind an endpoint. Neither a browser nor a conversation
// snapshot can supply a host. Use the same file on the web server and workers.
async function configured(organizationId: string) {
	const file =
		process.env.FABRIC_OLLAMA_CONFIG_FILE ??
		(process.env.NODE_ENV === "development"
			? join(homedir(), ".config", "fabric", "ollama.json")
			: "");
	if (!file || !isAbsolute(file)) {
		return [];
	}
	try {
		// The operator mounts this file at runtime. Tracing a dynamic path
		// would bundle the workspace into every route that selects a model.
		const raw = await readFile(/*turbopackIgnore: true*/ file, "utf8");
		const config = z.array(server).parse(JSON.parse(raw));
		const list = config.filter(
			(entry) => entry.organizationId === organizationId,
		);
		if (
			list.length > 8 ||
			new Set(list.map((s) => s.name.toLowerCase())).size !== list.length
		) {
			return [];
		}
		return list;
	} catch {
		return [];
	}
}

async function discover(baseUrl: string): Promise<Tags> {
	try {
		const res = await fetchAgentEndpoint(`${baseUrl}/models`, {
			signal: AbortSignal.timeout(2000),
			redirect: "error",
		});
		if (!res.ok || !res.body) {
			return null;
		}
		const reader = res.body.getReader();
		let bytes = 0;
		let raw = "";
		const decoder = new TextDecoder();
		try {
			while (true) {
				const { value, done } = await reader.read();
				if (done) {
					break;
				}
				bytes += value.byteLength;
				if (bytes > 262144) {
					return null;
				}
				raw += decoder.decode(value, { stream: true });
			}
		} finally {
			await reader.cancel();
		}
		const { data } = z
			.object({ data: z.array(z.object({ id: z.string() })) })
			.parse(JSON.parse(raw + decoder.decode()));
		return [
			...new Set(
				data
					.map((m) => m.id)
					.filter(
						(t) =>
							tag.safeParse(t).success &&
							!/embed|rerank/i.test(t),
					),
			),
		].slice(0, 128);
	} catch {
		return null;
	}
}
const cache = new Map<string, { until: number; pending: Promise<Tags> }>();
function installed(url: string) {
	const hit = cache.get(url);
	if (hit && hit.until > Date.now()) {
		return hit.pending;
	}
	if (cache.size >= 64) {
		cache.delete(cache.keys().next().value as string);
	}
	const pending = discover(url);
	cache.set(url, { until: Date.now() + 15000, pending });
	return pending;
}

async function available(userId: string, organizationId: string) {
	const list = await configured(organizationId);
	if (!list.length || !(await isOrganizationMember(userId, organizationId))) {
		return [];
	}
	return list;
}

// Include a server fingerprint so dispatch contacts only the selected
// server. Changing its name, organization or address invalidates saved picks.
function serverPrefix(s: Server) {
	return `ollama:${createHash("sha256")
		.update(JSON.stringify([s.organizationId, s.name, s.baseUrl]))
		.digest("hex")
		.slice(0, 24)}`;
}
function pick(s: Server, model: string) {
	const prefix = serverPrefix(s);
	return {
		id:
			prefix +
			createHash("sha256")
				.update(prefix + model)
				.digest("hex")
				.slice(0, 40),
		tag: model,
	};
}

export async function listOllamaServers(
	userId: string,
	organizationId: string,
) {
	return Promise.all(
		(await available(userId, organizationId)).map(async (s) => {
			const tags = await installed(s.baseUrl);
			return {
				name: s.name,
				online: tags !== null,
				models: (tags ?? [])
					.filter((t) => !s.models || s.models.includes(t))
					.map((t) => pick(s, t)),
			};
		}),
	);
}

export function ollamaOverride(
	override?: string,
	pinned?: AnswerModelSnapshot,
) {
	return pinned?.provider === "CUSTOM" &&
		pinned.modelString.startsWith("ollama:")
		? pinned.modelString
		: override?.startsWith("ollama:")
			? override
			: undefined;
}

export async function resolveOllamaPick(
	id: string,
	userId: string,
	organizationId?: string | null,
	pinned?: AnswerModelSnapshot,
) {
	if (organizationId && /^ollama:[a-f0-9]{64}$/.test(id)) {
		const servers = await available(userId, organizationId);
		const s = servers.find((candidate) =>
			id.startsWith(serverPrefix(candidate)),
		);
		if (s) {
			const tags = await installed(s.baseUrl);
			const found = tags?.find(
				(t) =>
					(!s.models || s.models.includes(t)) && pick(s, t).id === id,
			);
			if (found) {
				const config = {
					provider: "CUSTOM" as const,
					baseUrl: s.baseUrl,
					deploymentName: found,
					configId: null,
					configSource: null,
					apiKey: "ollama",
					clientId: null,
					encryptedClientSecret: null,
					modelString: id,
					canonicalName: `${s.name} · ${found}`,
					selectionSource: "ollama",
				};

				if (
					!pinned ||
					(pinned.provider === "CUSTOM" &&
						pinned.modelString === id &&
						pinned.routeHash === answerRouteHash(config))
				) {
					return config;
				}
			}
		}
	}
	throw new Error(
		"This Ollama model is unavailable. Check the server or choose another model in Stella.",
	);
}
