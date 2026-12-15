import { describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({ db: {} }));

import {
	blockingLoopChecks,
	checksFor,
	chooseLoopServer,
	isLoopRepo,
} from "../lib/loop-readiness";

const check = (id: string, status: "ok" | "warning" | "error" = "error") => ({
	id,
	status,
	title: id,
	detail: id,
});

describe("a Loop repository's name", () => {
	it("is owner/name as GitHub spells it, and nothing else", () => {
		for (const good of ["acme/app", "Acme-1/app.web_2", "a/b"]) {
			expect(isLoopRepo(good)).toBe(true);
		}
		for (const bad of [
			"acme",
			"acme/app/extra",
			"acme/..",
			"acme/.",
			"ac_me/app",
			"acme/ap p",
			"/app",
			"acme/",
			`${"a".repeat(101)}/app`,
		]) {
			expect(isLoopRepo(bad)).toBe(false);
		}
	});
});

describe("which of a Loop server's checks count for a repository", () => {
	const checks = [
		check("enabled"),
		check("agents:builder", "warning"),
		check("approved:Acme/App"),
		check("approved:acme/other"),
		check("rules:acme/app", "ok"),
	];

	it("stops a start on errors of its own repository (any case) and the server-wide ones, never another's or a warning", () => {
		expect(
			blockingLoopChecks(checks, "acme/app").map((entry) => entry.id),
		).toEqual(["enabled", "approved:Acme/App"]);
	});

	it("shows its own and the server-wide checks, and with no repository only the server-wide ones", () => {
		expect(checksFor(checks, "ACME/app").map((entry) => entry.id)).toEqual([
			"enabled",
			"agents:builder",
			"approved:Acme/App",
			"rules:acme/app",
		]);
		expect(checksFor(checks, null).map((entry) => entry.id)).toEqual([
			"enabled",
			"agents:builder",
		]);
	});
});

it("pins a ready server with free workers and all roles for the requested project", async () => {
	const target = (projectId: string, connectionId: string) => ({
		kind: "FABRIC_LOOP" as const,
		name: "Loop",
		url: "https://loop.test",
		userId: "dev",
		organizationId: "org",
		projectId,
		connectionId,
	});
	const checks = [
		"approved:acme/app",
		"enabled",
		"agents:planner",
		"agents:builder",
		"agents:reviewer",
	].map((id) => check(id, "ok"));
	const read = async ({
		projectId,
		connectionId,
	}: ReturnType<typeof target>) => ({
		available: true as const,
		ready: true,
		capacity: { limit: 4, available: connectionId === "a" ? 4 : 1 },
		checks: connectionId === projectId ? checks : checks.slice(0, -1),
	});
	for (const p of ["a", "b"]) {
		expect(
			await chooseLoopServer(
				[target(p, "a"), target(p, "b")],
				"acme/app",
				read,
			),
		).toEqual(target(p, p));
	}
	await expect(
		chooseLoopServer([target("a", "b")], "acme/app", read),
	).rejects.toThrow("No selected");
});
