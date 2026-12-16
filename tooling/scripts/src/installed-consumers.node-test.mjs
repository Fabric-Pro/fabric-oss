import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { installedConsumers } from "./installed-consumers.mjs";

// Reduced from the is-number record in pnpm-lock.yaml.
const lockfile = `lockfileVersion: '9.0'
importers:
  .: {}
packages:
  is-number@7.0.0:
    resolution: {integrity: sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==}
    engines: {node: '>=0.12.0'}
snapshots:
  is-number@7.0.0: {}
`;

function fixture(t, ...versions) {
	const root = mkdtempSync(join(tmpdir(), "installed-consumers-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const name = "is-number";
	for (const version of versions) {
		const directory = join(
			root,
			"node_modules/.pnpm",
			`${name}@${version}`,
			"node_modules",
			name,
		);
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			join(directory, "package.json"),
			JSON.stringify({ name, version }),
		);
	}
	return {
		write: (text) => writeFileSync(join(root, "pnpm-lock.yaml"), text),
		lookup: (version) => installedConsumers(name, version, root),
	};
}

const leftover =
	/is-number@6\.0\.0.*leftover.*lockfile no longer references.*pnpm install --frozen-lockfile/;

test("a leftover folder cannot satisfy a lookup", (t) => {
	const { write, lookup } = fixture(t, "6.0.0");
	write(lockfile);
	assert.throws(() => lookup("6.0.0"), leftover);
});

test("a listed version returns its manifest and require", (t) => {
	const { write, lookup } = fixture(t, "7.0.0");
	write(lockfile);
	const [consumer] = lookup("7.0.0");
	assert.equal(consumer.manifest.version, "7.0.0");
	assert.equal(consumer.require("./package.json").name, "is-number");
});

test("only the listed version counts when both folders exist", (t) => {
	const { write, lookup } = fixture(t, "6.0.0", "7.0.0");
	write(lockfile);
	assert.deepEqual(
		lookup("7.0.0").map(({ manifest }) => manifest.version),
		["7.0.0"],
	);
	assert.throws(() => lookup("6.0.0"), leftover);
});

test("another package at the same version and embedded text do not count", (t) => {
	const { write, lookup } = fixture(t, "6.0.0");
	write(
		lockfile
			.replaceAll("is-number@7.0.0", "example@6.0.0")
			.replace(
				"    engines:",
				"    deprecated: 'is-number@6.0.0'\n    engines:",
			),
	);
	assert.throws(() => lookup("6.0.0"), leftover);
});

test("a package record without a corresponding snapshot does not count", (t) => {
	const { write, lookup } = fixture(t, "6.0.0");
	write(
		lockfile.replace(
			"packages:",
			"packages:\n  is-number@6.0.0:\n    resolution: {integrity: sha512-example}",
		),
	);
	assert.throws(() => lookup("6.0.0"), leftover);
});

test("missing, invalid and unrecognized lockfiles fail closed", (t) => {
	const { write, lookup } = fixture(t, "7.0.0");
	assert.throws(() => lookup("7.0.0"), /could not check/);
	for (const text of [
		"packages: [",
		lockfile.replace("9.0", "8.0"),
		lockfile.replace("packages:", "unknown:"),
		lockfile.replace("is-number@7.0.0", "example@7.0.0"),
	]) {
		write(text);
		assert.throws(() => lookup("7.0.0"), /could not check/);
	}
});
