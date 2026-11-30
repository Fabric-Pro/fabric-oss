import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

const chart = process.env.HELM_TEST_CHART ?? "deploy/helm/fabric";
const check = resolve(chart, "files/check-database-tls.cjs");

for (const profile of ["values.yaml", "values-dev.yaml", "values-prod.yaml"]) {
	test(`${profile} enforces PostgreSQL TLS at startup`, () => {
		const rendered = execFileSync(
			"helm",
			[
				"template",
				"fabric",
				chart,
				"--namespace",
				"fabric",
				"--values",
				`${chart}/${profile}`,
				"--set",
				"seed.enabled=true",
				"--set",
				"global.imageRegistry=registry.example.invalid",
				"--set",
				"global.imageTag=validation",
				"--set",
				"ingress.certificateArn=arn:aws:acm:us-east-1:000000000000:certificate/00000000-0000-0000-0000-000000000000",
			],
			{ encoding: "utf8" },
		);
		const documents = rendered.split(/^---$/m);
		const overrides = rendered
			.split("\n")
			.filter(
				(line) =>
					!line.trimStart().startsWith("#") &&
					/\bPGSSLMODE\b/.test(line),
			);
		assert.deepEqual(
			overrides,
			[],
			"Set PostgreSQL TLS modes in the database URLs",
		);
		const workload = (kind, name) =>
			documents.find((doc) =>
				doc.includes(`\nkind: ${kind}\nmetadata:\n  name: ${name}\n`),
			);
		for (const doc of documents) {
			if (doc.includes("\nkind: Deployment\n")) {
				assert.doesNotMatch(doc, /check-database-tls\.cjs/);
			}
		}
		for (const [name, next] of [
			["fabric-migrate-1", " --migrate && cd"],
			["fabric-seed-1", " && cd"],
		]) {
			const job = workload("Job", name);
			assert.ok(
				job?.includes(
					`node /etc/fabric/rds/check-database-tls.cjs${next}`,
				),
				name,
			);
			assert.ok(job.includes("mountPath: /etc/fabric/rds"), name);
		}
		const config = workload("ConfigMap", "fabric-rds-ca");
		assert.match(config, /"helm.sh\/hook": pre-install,pre-upgrade/);
		assert.match(config, /"helm.sh\/hook-weight": "-20"/);
		assert.match(
			config,
			/"helm.sh\/hook-delete-policy": before-hook-creation\n/,
		);
		assert.match(
			workload("Job", "fabric-migrate-1"),
			/"helm.sh\/hook-weight": "0"/,
		);
		assert.doesNotMatch(
			workload("Job", "fabric-seed-1"),
			/"helm.sh\/hook":/,
		);
		const script = readFileSync(check, "utf8").trimEnd();
		const indented = script
			.split("\n")
			.map((line) => `    ${line}`)
			.join("\n");
		assert.ok(config?.includes(`check-database-tls.cjs: |\n${indented}`));
	});
}
