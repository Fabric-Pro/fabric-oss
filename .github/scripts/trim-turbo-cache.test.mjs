import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Relevant fields from Turbo 2.9.14's cold and replayed @repo/utils runs.
// Vary hashes to model different versions and a second task.
const cold = {
	taskId: "@repo/utils#type-check",
	hash: "ea06f911951e0176",
	cache: { local: false, remote: false, status: "MISS", timeSaved: 0 },
	resolvedTaskDefinition: { cache: true },
	execution: {
		startTime: 1797361288260,
		endTime: 1797361289584,
		exitCode: 0,
	},
};
const hit = {
	...cold,
	taskId: "example#build",
	hash: "0123456789abcdef",
	cache: {
		local: true,
		remote: false,
		status: "HIT",
		source: "LOCAL",
		timeSaved: 1323,
	},
	execution: {
		startTime: 1797361291637,
		endTime: 1797361291637,
		exitCode: 0,
	},
};
const old = { ...cold, hash: "eeeeeeeeeeeeeeee" };
const suffixes = [".tar.zst", "-meta.json", "-manifest.json"];
const group = (task) => suffixes.map((suffix) => task.hash + suffix);
const script = fileURLToPath(
	new URL("./trim-turbo-cache.mjs", import.meta.url),
);

function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "turbo-test-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cache = join(dir, "cache");
	const runs = join(dir, "runs");
	const invoke = (mode, count = 1) =>
		spawnSync(
			process.execPath,
			[script, mode, dir, join(dir, "snapshot"), String(count)],
			{ encoding: "utf8" },
		);
	const summary = (id, data) =>
		writeFileSync(
			join(runs, `${id.repeat(27)}.json`),
			typeof data === "string" ? data : JSON.stringify(data),
		);
	mkdirSync(cache);
	mkdirSync(runs);
	for (const name of [cold, hit, old].flatMap(group)) {
		writeFileSync(join(cache, name), "xx");
	}
	summary("A", { tasks: [old] });
	assert.equal(invoke("snapshot").status, 0);
	const state = () =>
		[cache, runs].map((folder) =>
			readdirSync(folder).map((name) => [
				name,
				readFileSync(join(folder, name), "utf8"),
			]),
		);
	return { invoke, cache, runs, summary, state };
}

test("union keeps hits, executions and prerequisites, removes historical groups and summaries", (t) => {
	const { invoke, cache, runs, summary, state } = fixture(t);
	summary("B", { tasks: [cold] });
	summary("C", {
		tasks: [
			{ ...hit, dependents: [cold.taskId] },
			{
				...old,
				hash: "80579c0a3e4fa35b",
				resolvedTaskDefinition: { cache: false },
			},
		],
	});
	const unknown = [
		"extra",
		`${old.hash}.tar.zst.bak`,
		`${old.hash}-other.json`,
		`${old.hash.toUpperCase()}.tar.zst`,
		`a${old.hash}.tar.zst`,
		`${old.hash.slice(1)}.tar.zst`,
		`${old.hash}XtarXzst`,
		`${old.hash}-metaXjson`,
		`${old.hash}-manifestXjson`,
	];
	for (const name of unknown) {
		writeFileSync(join(cache, name), "x");
	}
	writeFileSync(join(runs, "notes.json"), "unknown");
	const before = state();
	const report = invoke("report", 2);
	assert.equal(report.status, 0, report.stderr);
	assert.match(
		report.stdout,
		/before 9 artifacts, 18 bytes, after 6 artifacts, 12 bytes, kept 2 tasks/,
	);
	assert.deepEqual(state(), before);
	const result = invoke("trim", 2);
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(
		readdirSync(cache).sort(),
		[...group(hit), ...group(cold), ...unknown].sort(),
	);
	assert.deepEqual(readdirSync(runs), ["notes.json"]);
	for (const name of [...unknown, "notes.json"]) {
		assert.ok(result.stdout.includes(name));
	}
});

test("a cold workspace needs a new summary even with a zero count", (t) => {
	const { invoke, runs } = fixture(t);
	rmSync(runs, { recursive: true });
	assert.equal(invoke("snapshot").status, 0);
	const result = invoke("trim", 0);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /found 0/);
});

test("only regular files with exact summary and artifact names are eligible", (t) => {
	const { invoke, cache, runs, summary } = fixture(t);
	const link = "ffffffffffffffff.tar.zst";
	symlinkSync(join(cache, group(cold)[0]), join(cache, link));
	const names = [
		`${"x".repeat(28)}.json`,
		`${"x".repeat(26)}.json`,
		`${"_".repeat(27)}.json`,
		`${"x".repeat(27)}Xjson`,
		`${"x".repeat(27)}.json.bak`,
	];
	for (const name of names) {
		writeFileSync(join(runs, name), "unknown");
	}
	summary("B", { tasks: [cold] });
	const result = invoke("trim");
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual(readdirSync(runs).sort(), names.sort());
	assert.ok(readdirSync(cache).includes(link));
});

test("a late invalid summary leaves earlier groups untouched", (t) => {
	const { invoke, summary, state } = fixture(t);
	summary("B", { tasks: [cold] });
	summary("C", { tasks: [hit, { ...old, hash: "invalid" }] });
	const before = state();
	const result = invoke("trim", 2);
	assert.equal(result.status, 1);
	assert.match(result.stderr, /malformed task hash/);
	assert.deepEqual(state(), before);
});

for (const [reason, data, message] of [
	["only restored", undefined, /found 0/],
	["invalid JSON", "{", /\.json:/],
	["absent tasks", {}, /no tasks/],
	["empty tasks", { tasks: [] }, /no tasks/],
	["non-array tasks", { tasks: { length: 1 } }, /no tasks/],
	...[
		"123456789abcdef",
		"a0123456789abcdef",
		"G123456789abcdef",
		"A123456789abcdef",
		1234567890123456,
	].map((hash) => [
		`invalid hash ${hash}`,
		{ tasks: [{ ...cold, hash }] },
		/malformed task hash/,
	]),
	["missing hit archive", { tasks: [hit] }, /missing archive/],
	["missing execution archive", { tasks: [cold] }, /missing archive/],
	["missing one invocation", { tasks: [cold] }, /expected 2/],
]) {
	test(`refuses ${reason} without deleting anything`, (t) => {
		const { invoke, cache, summary, state } = fixture(t);
		if (data) {
			summary("B", data);
		}
		if (reason.includes("archive")) {
			rmSync(join(cache, group(data.tasks[0])[0]));
		}
		const before = state();
		const result = invoke(
			"trim",
			reason === "missing one invocation" ? 2 : 1,
		);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /::warning::could not check: /);
		assert.match(result.stderr, message);
		assert.deepEqual(state(), before);
	});
}
