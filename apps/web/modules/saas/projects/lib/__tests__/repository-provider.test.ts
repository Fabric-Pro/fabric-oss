import { expect, it } from "vitest";
import { detectProvider } from "../repository-provider";

it.each([
	["git@github.com:example-org/repo.git", "GITHUB"],
	["https://GITLAB.com/example-org/github.com", "GITLAB"],
	["git@bitbucket.org:example-org/repo.git", "BITBUCKET"],
	["www.bitbucket.org/example-org/repo", "BITBUCKET"],
	["https://example-org@dev.azure.com/example-org/_git/repo", "AZURE_DEVOPS"],
	["https://example-org.visualstudio.com/_git/repo", "AZURE_DEVOPS"],
	["https://example.com/gitlab.com/example-org/repo", null],
	["https://github.com.example.com/repo", null],
	["https://examplegitlab.com/repo", null],
	["https://dev.azure.com@example.com/repo", null],
	["https://example.visualstudio.com.example.com/repo", null],
	["https://a.b.visualstudio.com/repo", null],
	["https://[gitlab.com", null],
	["", null],
] as const)("routes %s using the repository hostname", (url, provider) => {
	expect(detectProvider(url)).toBe(provider);
});
