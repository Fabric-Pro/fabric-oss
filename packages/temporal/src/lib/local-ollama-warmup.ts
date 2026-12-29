// Explicit developer configuration only. Never infer an Ollama server from
// an organization's OpenAI-compatible URL, credential, or chat selection.
function validPort(port: string) {
	return /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535;
}

function validModel(model: string) {
	return (
		/^[a-z0-9][\w.-]*(?:\/[\w.-]+)?(?::[\w.-]+)?$/i.test(model) &&
		!/(?:[:.-]cloud)$/i.test(model)
	);
}

type Target = {
	port: string;
	model: string;
	embedding?: boolean;
	shared?: boolean;
};

function targets(env: NodeJS.ProcessEnv) {
	const result: Target[] = [];
	const port = env.FABRIC_LOCAL_OLLAMA_WARM_PORT?.trim() || "11434";
	const chat = env.FABRIC_LOCAL_OLLAMA_WARM_CHAT?.trim();
	const embedding = env.FABRIC_LOCAL_OLLAMA_WARM_EMBEDDINGS?.trim();
	if (validPort(port)) {
		if (chat && validModel(chat)) {
			result.push({ port, model: chat });
		}
		if (embedding && validModel(embedding)) {
			result.push({ port, model: embedding, embedding: true });
		}
	}

	// Keep the original, dedicated server separate from shared tunnels.
	let sharedCount = 0;
	for (const entry of env.FABRIC_LOCAL_OLLAMA_WARM_CHATS?.split(",") ?? []) {
		const [candidate, model, extra] = entry.split("=").map((s) => s.trim());
		if (
			!candidate ||
			!model ||
			extra !== undefined ||
			!validPort(candidate) ||
			!validModel(model) ||
			result.some((target) => target.port === candidate)
		) {
			continue;
		}
		result.push({ port: candidate, model, shared: true });
		sharedCount++;
		if (sharedCount === 8) {
			break;
		}
	}
	return result;
}

// On a shared machine, defer loading while a different model is resident.
// A failed check is not evidence that the server is idle.
async function shouldWarm(base: string, model: string, signal: AbortSignal) {
	const response = await fetch(`${base}/ps`, { redirect: "error", signal });
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error("Cannot check local models");
	}
	const { models } = await response.json();
	if (!Array.isArray(models)) {
		throw new Error("Invalid local model list");
	}
	const tag = model.includes(":") ? model : `${model}:latest`;
	return models.every((item) => {
		if ((item.model ?? item.name) !== tag) {
			return false;
		}
		// Never shorten a longer lease requested by another client.
		return !(Date.parse(item.expires_at) > Date.now() + 6 * 60_000);
	});
}

async function warm(
	{ port, model, embedding, shared }: Target,
	shutdown: AbortSignal,
) {
	const base = `http://127.0.0.1:${port}/api`;
	const signal = AbortSignal.any([shutdown, AbortSignal.timeout(30_000)]);
	if (shared && !(await shouldWarm(base, model, signal))) {
		return false;
	}
	signal.throwIfAborted();
	const path = embedding ? "embed" : "generate";
	const response = await fetch(`${base}/${path}`, {
		method: "POST",
		redirect: "error",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			model,
			...(embedding ? { input: [] } : { stream: false }),
			keep_alive: "6m",
		}),
		signal,
	});
	await response.body?.cancel();
	if (!response.ok) {
		throw new Error("Local model unavailable");
	}
	return true;
}

export function startLocalOllamaWarmup(env: NodeJS.ProcessEnv = process.env) {
	if (env.NODE_ENV !== "development") {
		return;
	}
	const requests = targets(env);
	if (!requests.length) {
		return;
	}

	const shutdown = new AbortController();
	const timers = new Set<NodeJS.Timeout>();
	for (const target of requests) {
		let warned = false;
		async function renew() {
			let delay = 60_000;
			try {
				if (await warm(target, shutdown.signal)) {
					// A regular inference can reset Ollama's idle timeout to five minutes.
					delay = 4 * 60_000;
				}
				warned = false;
			} catch {
				if (!warned && !shutdown.signal.aborted) {
					console.warn(
						"[Worker] Local Ollama warm-up failed. Check the port and installed models. Chat will load models on demand.",
					);
				}
				warned = true;
			}
			if (shutdown.signal.aborted) {
				return;
			}
			const timer = setTimeout(() => {
				timers.delete(timer);
				void renew();
			}, delay);
			timer.unref();
			timers.add(timer);
		}
		void renew();
	}
	return () => {
		shutdown.abort();
		for (const timer of timers) {
			clearTimeout(timer);
		}
	};
}
