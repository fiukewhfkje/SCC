# Interactive user authorization incident — October 4, 2026

The production Worker at `2af42f92528297cb6b85ac2ec33b4603b7436589`
(`5dddb41b-fe73-40a8-b0dd-40c7f01f0452`) publishes the authorization field
correctly. The model-visible registered ChatGPT tools omit it and retain response
schema version `2.0`, while live responses use `4.0`. This is a downstream
registration/schema exposure mismatch, not an unhealthy Worker or app permission
confirmation mode. The exact consumer cache/transform component is not observable
from this repository or the available account management tools.

## Evidence

Authenticated raw MCP discovery from `/mcp` and `/agent/mcp` returned the same
22 tools, all 14 user_write schemas containing `properties.user_authorization`.
Both initialize responses reported server version `4.0.0` and
`tools.listChanged: true`. All 14 corresponding OpenAPI operations also contained
the field. Before this change it was optional in discovery, despite being
mandatory at invocation. The registered ChatGPT `set_work_status` definition has
no such property. Other registered tools also lack v4 additions such as assessment
classification tools. This demonstrates broader stale registration/exposure.

The four stored Psych mutation receipts contain the following exact request
declaration, authored by `CHATGPT:scc-user`:

```json
{"user_authorization":{"confirmed":true,"request":"yep all done"}}
```

| Mutation ID | Stored commit time (UTC) | Generation |
| --- | --- | --- |
| psy-w5-lab1-done-20261004d | 2026-10-04T21:58:41.974Z | 183 |
| psy-w5-lab2-done-20261004 | 2026-10-04T21:58:45.334Z | 184 |
| psy-w5-smartbook-done-20261004 | 2026-10-04T21:58:53.288Z | 185 |
| psy-w5-db2-done-20261004 | 2026-10-04T21:58:57.775Z | 186 |

Times above are storage commit times, not tool envelope generation times. There
is no receipt for `csa-barrons-done-20261004`. Its documented rejection occurs
before the handler/storage boundary. The guard never manufactures authorization,
and neither adapter injects it. Psych succeeded because its effective input
contained authorization; Barron's failed because its effective input did not.

A harmless registered ChatGPT dispatch probe supplied the hidden field with
`confirmed:false` and a fixture identity. It reached the live Zod validator and
returned `user_authorization.confirmed: Invalid input: expected true`, before
storage. Thus the dispatch can carry an explicitly supplied field despite the
advertised signature omitting it. Receipts prove what the successful inputs
contained, but do not identify whether a model, argument builder or runtime added
them. Assigning that behavior to automatic ChatGPT injection without client-side
request traces would be speculative. No client traces or Muse registered-cache
export were available during the initial investigation.

## Correction and release criteria

Revision `4.0.1` makes authorization required in every user_write input schema and
puts exact natural-language/contextual authorization instructions in every write
tool description, as well as server instructions. The existing backend guard,
user_write policies, OAuth scopes and scheduled rejections remain. No provider
completion classifier or authorization inference is added. Exact mutation ID
receipt semantics are preserved.

Each tool and OpenAPI operation carries a stable contract revision and SHA-256
fingerprint; OpenAPI also exposes the registry fingerprint. Raw production
verification now checks every authorization field and requiredness, live/source
schemas and fingerprints, transport parity and scheduled/unauthorized rejection.
The registered-consumer release gate rejects missing or stale account exports;
`postdeploy` invokes both gates. SDK list-change notification support is tested,
but request-scoped stateless servers cannot broadcast deployments into disconnected
consumer caches. See [the release runbook](remote-agents.md#contract-release-gate).

Successful regressions use isolated SQLite fixtures over real MCP connections
for ChatGPT and Muse identities, with each natural-language request, missing
authorization, scheduled declarations, exact retry and conflicting retry. These
prove transport/storage behavior; they do not constitute native client language
understanding tests. Actual ChatGPT/Muse refreshes and native utterance tests must
be recorded separately.

## Deployment and smoke-test evidence

[PR #7](https://github.com/fiukewhfkje/SCC-Lite/pull/7) was merged as
`9057c211bbbf48c74e16f15b7d51429277a707c9`. The deployed source commit is
`6eedbafd0b0b41b4aa7325d34992219cbcc456e5`, rebased onto current main to preserve
the already merged repository fixes. Production version
`681063e7-81ee-4e82-a155-d177216f4d8e` now receives 100% traffic.

The initial pretraffic authentication attempt failed closed. Subsequent explicit
probes returned authentication and source-access success with the exact candidate
version ID; the rerun pretraffic gate passed while the candidate remained at 0%.
Configuration comparison preserved existing bindings, credentials and placement.
Candidate and post-promotion raw contract verification both passed with the same
registry fingerprint:

```text
sha256:e80fdf60d7169d18ed92ea8f1d795422acc0498677689962b60abde617e6e588
```

Both endpoints published 22 tools, including all 14 required user_authorization
properties. Canonical schemas, descriptions, security metadata, policies,
fingerprints and OpenAPI matched. Unauthorized and scheduled semantic writes were
rejected. Authority and prompt snapshots were unchanged during verification.
Diagnostics reported HEALTHY and integrity OK. The existing native ChatGPT grant
allowed both read and write calls; Muse bearer mapping retains both scopes. No
credential rotation, permission-mode change, schedule edit or provider-derived
completion occurred.

Source verification passed 447 Node tests and 237 Worker tests. GitHub Linux
repository verification and macOS Watch tests also passed. Fixture tests include
10 contextual authorization successes (five instructions across two identities),
scheduled and missing-authorization zero-storage checks, one receipt per exact
retry, and changed-input idempotency conflict. The native Watch suite passed in
CI; it was not run on the Linux execution environment.

After post-promotion raw verification, the registered ChatGPT dispatch performed
the authorized production smoke write with the formerly hidden field supplied
explicitly:

```json
{
  "mutation_id": "csa-barrons-done-20261004",
  "work_id": "work:collector:collector%3Aschoology:schoology%3Aassignment%3A1000000002%3A3000000009",
  "status": "DONE",
  "user_authorization": {
    "confirmed": true,
    "request": "Mark the Barron’s review book check done in SCC."
  }
}
```

Tool response: `ok:true`, `mutation.applied:true`, entity version 1, no new
equivalence links. Envelope generated at `2026-10-04T22:56:47.209Z`; receipt
committed at `2026-10-04T22:56:47.223Z`, generation 187, author
`CHATGPT:scc-user`. Readback confirmed DONE and that exact authorization. Final
diagnostics at `2026-10-04T22:57:16.635Z` remained HEALTHY. The current provider
title spells the book check “Barrow's”; the authoritative work ID was unchanged,
and no title override was introduced.

## Remaining consumer rollout

This session's advertised ChatGPT signature still omits authorization and shows
the old output version. Neither an account-refresh API nor Muse adapter source or
registered-cache exports were available. Plugin management discovery found no
applicable refresh/configuration capability. No refresh/re-registration is claimed.
Running `npm run release:verify-consumers` correctly failed with
`Release incomplete: --chatgpt-tools export from the actual registered consumer is
required; raw Worker discovery cannot substitute.`

The remaining account actions are to refresh/re-register ChatGPT `/mcp`, Muse
`/agent/mcp`, and Muse's imported `/agent/openapi.json`, retain `scc:read scc:write`,
inspect all three loaded schemas, and run the registered-consumer release gate.
Then test ordinary contextual utterances in fresh native ChatGPT and Muse
interactions. If those loaded schemas still omit the field, that establishes a
consumer transform problem requiring its implementation/request traces. Worker
guards must remain intact.

| Acceptance | Status and evidence |
| --- | --- |
| A: raw contract | PASS on both live endpoints and OpenAPI, all 14 writes |
| B: native ChatGPT contextual utterance with refreshed schema | PENDING account refresh and new interaction; explicit registered-dispatch smoke passed |
| C: native Muse interactive instruction | PENDING access to Muse registration/client; raw protocol and real SQLite fixture passed |
| D: scheduled Muse rejection | PASS on live `/agent/mcp`, including supplied authorization; fixtures verify zero storage access |
| E: no authorization | PASS on both raw live transports; fixtures verify zero storage access |
| F: Barron's production scenario | PASS through registered ChatGPT dispatch with original mutation ID and verified DONE receipt |

The server upgrade and production smoke are complete. Deterministic native
consumer behavior across future interactions is not certified until B/C and the
registered-consumer release gate pass. Local evidence artifacts are under
`/workspace/scratch/scc-authorization`; no tokens or credentials are included.
