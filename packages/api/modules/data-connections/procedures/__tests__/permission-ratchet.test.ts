import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("requires input organization permission on each data connection procedure", () => {
	const directory = join(__dirname, "..");
	for (const name of readdirSync(directory).filter((file) =>
		file.endsWith(".ts"),
	)) {
		const source = readFileSync(join(directory, name), "utf8");
		const procedures = source.match(/\.handler\s*\(/g) ?? [];
		const guards =
			source.match(
				/requireInputOrgPermission\([\s\S]*?requireOrganization:\s*true[\s\S]*?\)/g,
			) ?? [];
		expect(source, name).not.toMatch(/\brequirePermission\s*\(/);
		expect(guards.length, name).toBe(procedures.length);
	}
});
