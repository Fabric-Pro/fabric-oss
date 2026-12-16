import {
	lstatSync,
	readdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

const [mode, root, snapshot, expected] = process.argv.slice(2);
const runs = join(root, "runs");
const cache = join(root, "cache");

function files(directory, pattern) {
	let entries;
	try {
		entries = readdirSync(directory, { withFileTypes: true });
	} catch (error) {
		if (error.code === "ENOENT") {
			return [];
		}
		throw error;
	}
	const names = [];
	for (const entry of entries) {
		if (entry.isFile() && pattern.test(entry.name)) {
			names.push(entry.name);
		} else {
			console.log(
				"Leaving unrecognized entry",
				JSON.stringify(join(directory, entry.name)),
			);
		}
	}
	return names;
}

function summaries() {
	return files(runs, /^[A-Za-z0-9]{27}\.json$/);
}

function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`${path}: ${error.message}`, { cause: error });
	}
}

function trim() {
	const restored = new Set(readJson(snapshot));
	const all = summaries();
	const current = all.filter((name) => !restored.has(name));
	// Turbo can exit successfully even if one invocation wrote no summary.
	if (!current.length || current.length !== Number(expected)) {
		throw new Error(
			`expected ${expected} new Turbo summaries, found ${current.length}`,
		);
	}

	const keep = new Set();
	for (const name of current) {
		const { tasks } = readJson(join(runs, name));
		if (!Array.isArray(tasks) || !tasks.length) {
			throw new Error(`${name}: no tasks`);
		}
		for (const task of tasks) {
			const { hash } = task;
			if (typeof hash !== "string" || !/^[0-9a-f]{16}$/.test(hash)) {
				throw new Error(`${name}: malformed task hash`);
			}
			// Real summaries omit scriptless graph nodes. Even log-only tasks
			// have archives, unless the task definition disables caching.
			if (task.resolvedTaskDefinition?.cache === false) {
				continue;
			}
			keep.add(hash);
		}
	}

	const artifacts = files(
		cache,
		/^[0-9a-f]{16}(?:\.tar\.zst|-meta\.json|-manifest\.json)$/,
	);
	const sizes = new Map(
		artifacts.map((name) => [name, lstatSync(join(cache, name)).size]),
	);
	for (const hash of keep) {
		if (!sizes.has(`${hash}.tar.zst`)) {
			throw new Error(`missing archive for ${hash}`);
		}
	}
	const retained = artifacts.filter((name) => keep.has(name.slice(0, 16)));
	const stats = (names) =>
		`${names.length} artifacts, ${names.reduce((total, name) => total + sizes.get(name), 0)} bytes`;
	console.log(
		`Turbo cache (${mode}): before ${stats(artifacts)}, after ${stats(retained)}, kept ${keep.size} tasks`,
	);
	if (mode === "report") {
		return;
	}

	// Finish validation before removing even a restored summary.
	const wanted = new Set(retained);
	for (const name of artifacts) {
		if (!wanted.has(name)) {
			unlinkSync(join(cache, name));
		}
	}
	for (const name of all) {
		unlinkSync(join(runs, name));
	}
}

try {
	if (mode === "snapshot") {
		writeFileSync(snapshot, JSON.stringify(summaries()));
	} else if (mode === "trim" || mode === "report") {
		trim();
	} else {
		throw new Error("expected snapshot, trim or report");
	}
} catch (error) {
	console.error(
		`::warning::could not check: ${error.message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}`,
	);
	process.exitCode = 1;
}
