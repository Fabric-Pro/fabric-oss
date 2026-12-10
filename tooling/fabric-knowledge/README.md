# Fabric knowledge index

The chunked text index of this repository that Fabric reads to answer
questions about itself, and the contract for its release asset.

- **Audience**: Fabric engineers who build, load or ship the knowledge index
- **Owner**: Fabric platform team

## What it is

On every `v*.*.*` release tag, the `knowledge-index` job in
`.github/workflows/release-artifacts.yml` runs `build.mjs` over the tagged
commit. `release-bom.yml` attaches the result to the GitHub release as
`fabric-knowledge.ndjson.gz`, so the latest published copy is always at:

```text
https://github.com/Fabric-Pro/fabric-oss/releases/latest/download/fabric-knowledge.ndjson.gz
```

The asset is optional. A release without it is still a complete release: it is
not in `release-manifest.json`, and a failed build only produces a warning.
Consumers must handle its absence. A hosted worker that reads the release
(`FABRIC_KNOWLEDGE_SOURCE=release`) logs `[fabric-knowledge] refresh failed`
when the latest release has none, so the alert rule reports a broken release
job.

The public snapshot build (`.github/workflows/oss-snapshot-images.yml`) also
builds the index of each `master` commit into the worker image at
`/app/fabric-knowledge/fabric-knowledge.ndjson.gz`, labelled with the commit.
A self-hosted worker loads that copy without any network request. The release
tag comes after the snapshot, which is why the image does not use the release
asset.

Both builds go through `.github/actions/fabric-knowledge`, which scans the
checkout with gitleaks before it runs `build.mjs`.

## Building it

`build.mjs` uses Node built-ins only and needs no `pnpm install`:

```bash
FABRIC_BLOCKED_TERMS="..." node tooling/fabric-knowledge/build.mjs \
  --source . --out ./knowledge-out --tag v1.2.3 --commit "$(git rev-parse HEAD)"
```

It reads the identifier guard's blocked terms from `FABRIC_BLOCKED_TERMS`
(same format as `tooling/identifier-guard/check.mjs`) and drops every file
whose path or content contains one. Without terms it exits 1.
`--allow-missing-terms` skips that check and is for local and test use only;
CI never passes it. `--secret-report` takes the JSON report of a
`gitleaks dir` scan of the same source and drops every file it names. Excluded
paths, terms and findings are never printed, only counts.

Tests: `node --test tooling/fabric-knowledge/build.node-test.mjs`.

## What it contains

Tracked files only (`git ls-files`), selected by `SELECTION` in `build.mjs`:

- `.ts`, `.tsx` and scripts (`.mjs`, `.mts`, `.cjs`, `.js`, `.sh`) under
  `packages/` and `apps/web/`;
- `.ts`, `.py`, `.md` and scripts under `agents/`;
- `.ts`, `.md` and scripts under `tooling/` and `scripts/`;
- `.md` under `docs/`, every `README.md`, and
  `packages/database/prisma/schema.prisma`.

Tests, mocks, fixtures, snapshots, declaration files, generated output, SQL,
lockfiles, `.env*` files, `.github/`, `deployment/`, `deploy/`,
`apps/web/content/docs/` (served by the compiled docs), binaries and files over
200 KB are excluded. Exclusions win over inclusions.

Markdown is split at headings. Code is split at top-level declarations, with
the comments and decorators above each declaration kept with it, then packed
to about 1,500 characters. No chunk is longer than 3,000 characters; a longer
declaration is split at line boundaries.

## Format (schema version 1)

A gzip-compressed NDJSON file. Line 1 is the manifest:

```json
{"type":"manifest","schemaVersion":1,"repository":"Fabric-Pro/fabric-oss","tag":"v1.2.3","commit":"<sha>","builtAt":"<ISO 8601>","fileCount":0,"chunkCount":0,"excluded":{"sensitive":0,"secret":0,"oversize":0}}
```

Every following line is one chunk:

```json
{"type":"chunk","id":"<32 hex>","path":"packages/api/index.ts","startLine":1,"endLine":40,"kind":"code","title":"createRouter","text":"..."}
```

| Field | Meaning |
|---|---|
| `id` | First 32 hex characters of the SHA-256 of `path:startLine:endLine:text` |
| `path` | Repository-relative path, forward slashes |
| `startLine`, `endLine` | 1-based, inclusive line range of `text` in the file |
| `kind` | `doc` for Markdown, `code` for everything else |
| `title` | Markdown: the heading path (`Guide > Setup`). Code: the first declaration's name, else the file name |
| `text` | The chunk's exact lines, without leading or trailing blank lines |

Chunks are sorted by `path`, then `startLine`. The same commit always produces
the same chunks; only `builtAt` differs between builds. A change to any field
above is a new `schemaVersion`.
