import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";

const chart = process.env.HELM_TEST_CHART ?? "deploy/helm/fabric";
const check = resolve(chart, "files/check-database-tls.cjs");

const url = "postgresql://example:example@db.example.com/fabric?";
const pg = "sslmode=verify-full&sslrootcert=/etc/fabric/rds/global-bundle.pem";
const direct = "sslmode=require&sslaccept=strict";
const migrated = `${direct}&sslcert=/etc/fabric/rds/global-bundle.pem`;

const cases = [
	["Terraform runtime", pg, null, {}, null],
	["Terraform migration", pg, migrated, {}, null],
	["require-only runtime", "sslmode=require", null, {}, null],
	["verify-ca runtime", "sslmode=verify-ca", null, {}, null],
	[
		"libpq-compatible verify-full",
		`${pg}&uselibpqcompat=true`,
		null,
		{},
		null,
	],
	["provider-trusted migration", pg, direct, {}, null],
	["legacy runtime URL", "schema=public", null, {}, "DATABASE_URL"],
	[
		"legacy URL with override",
		"",
		null,
		{ FABRIC_ALLOW_INSECURE_DB: "true" },
		"DATABASE_URL",
	],
	["legacy RLS URL", "", migrated, {}, "DATABASE_URL"],
	["legacy direct URL", pg, "", {}, "DIRECT_URL"],
	[
		"legacy direct URL with override",
		pg,
		"",
		{ FABRIC_ALLOW_INSECURE_DB: "true" },
		"DIRECT_URL",
	],
	["require-only direct URL", pg, "sslmode=require", {}, "DIRECT_URL"],
	["unsafe runtime mode", "sslmode=no-verify", null, {}, "DATABASE_URL"],
	[
		"unsafe runtime compatibility mode",
		"sslmode=require&uselibpqcompat=true",
		null,
		{},
		"DATABASE_URL",
	],
	[
		"duplicate runtime mode",
		`${pg}&sslmode=disable`,
		null,
		{},
		"DATABASE_URL",
	],
	[
		"duplicate compatibility option",
		"sslmode=require&uselibpqcompat=false&uselibpqcompat=true",
		null,
		{},
		"DATABASE_URL",
	],
	[
		"duplicate direct mode",
		pg,
		`${migrated}&sslmode=prefer`,
		{},
		"DIRECT_URL",
	],
	[
		"duplicate direct acceptance",
		pg,
		`${migrated}&sslaccept=accept_invalid_certs`,
		{},
		"DIRECT_URL",
	],
	[
		"malformed runtime URL",
		"",
		null,
		{ DATABASE_URL: "invalid" },
		"DATABASE_URL",
	],
	[
		"URL requiring driver re-encoding",
		"",
		null,
		{
			DATABASE_URL:
				"postgresql://example:example value@db.example.com/fabric?ssl%6dode=require",
		},
		"DATABASE_URL",
	],
	[
		"invalid URL escape",
		"",
		null,
		{
			DATABASE_URL:
				"postgresql://example:example%@db.example.com/fabric?sslmode=require",
		},
		"DATABASE_URL",
	],
	[
		"wrong runtime URL scheme",
		"",
		null,
		{ DATABASE_URL: "https://db.example.com/?sslmode=require" },
		"DATABASE_URL",
	],
	[
		"wrong direct mode",
		pg,
		"sslmode=prefer&sslaccept=strict",
		{},
		"DIRECT_URL",
	],
	[
		"wrong direct acceptance",
		pg,
		"sslmode=require&sslaccept=accept_invalid_certs",
		{},
		"DIRECT_URL",
	],
];

for (const [name, query, directQuery, overrides, invalid] of cases) {
	test(name, () => {
		const runtime = directQuery === null;
		const result = spawnSync(
			process.execPath,
			runtime ? [check] : [check, "--migrate"],
			{
				encoding: "utf8",
				env: {
					DATABASE_URL: url + query,
					DIRECT_URL: runtime ? undefined : url + directQuery,
					...overrides,
				},
			},
		);
		if (invalid) {
			assert.equal(result.status, 1, result.stderr);
			assert.match(
				result.stderr,
				new RegExp(`Fabric database TLS: update ${invalid}`),
			);
			assert.doesNotMatch(
				result.stderr,
				/example@example|db\.example\.com|postgresql:\/\//,
			);
		} else {
			assert.equal(result.status, 0, result.stderr);
		}
	});
}

test("seed accepts a verifying runtime URL without DIRECT_URL", () => {
	const result = spawnSync(process.execPath, [check], {
		encoding: "utf8",
		env: { DATABASE_URL: url + pg },
	});
	assert.equal(result.status, 0, result.stderr);
});

for (const [name, args] of [
	["DATABASE_URL", []],
	["DIRECT_URL", ["--migrate"]],
]) {
	for (const [label, value] of [
		["missing", undefined],
		["empty", ""],
	]) {
		test(`${label} ${name} reports a missing URL`, () => {
			const result = spawnSync(process.execPath, [check, ...args], {
				encoding: "utf8",
				env: {
					DATABASE_URL: url + pg,
					DIRECT_URL: url + migrated,
					[name]: value,
				},
			});
			assert.equal(result.status, 1, result.stderr);
			assert.match(result.stderr, new RegExp(`${name} is not set`));
			assert.doesNotMatch(result.stderr, /Fabric database TLS: update/);
		});
	}
}

test("unsafe runtime Node setting gets its own remedy", () => {
	const result = spawnSync(process.execPath, [check], {
		encoding: "utf8",
		env: { DATABASE_URL: url + pg, NODE_TLS_REJECT_UNAUTHORIZED: "0" },
	});
	assert.equal(result.status, 1, result.stderr);
	assert.match(result.stderr, /unset NODE_TLS_REJECT_UNAUTHORIZED/);
});
