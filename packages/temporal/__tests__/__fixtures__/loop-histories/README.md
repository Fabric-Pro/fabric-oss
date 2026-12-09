# Synthetic Fabric Loop workflow histories

Audience: workflow maintainers. Owner: Agent & Platform team.

Generated on 2026-12-08 by the Temporal TypeScript SDK 1.23.0 against its local
time-skipping test server, running `loopCodingRunWorkflow` with synthetic
activity doubles. No production history, credentials, tenant data or Loop
server call is included; identities are `example-*`.

- `no-gate-to-pull-request.json`: no plan gate; submitted, read once as done
  with a pull request.
- `plan-gate-approved.json`: the plan gate; a checkpoint read, a `loopDecision`
  signal answered as sent, then done with a pull request.

`loop-coding-run-replay.test.ts` bundles the current workflow and replays both.
A change that fails to replay them needs a `patched()` marker, not edited
fixtures. Regenerate only from the workflow as it was, with fake activities and
the time-skipping server.
