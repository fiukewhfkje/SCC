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

Deployment and final smoke-test evidence are appended after verification.
