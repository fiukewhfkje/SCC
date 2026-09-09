# Planning payload regression workflow

Golden implementation: `8f41ee2ce640fffad12e66ddc6714de914810184`.
The original `fastPlanningContext` and all selection/storage/completion logic remain intact.
`compactPlanningPayload` runs only on ordinary MCP planning output. Its inverse must
reconstruct every golden field, including provenance IDs, original timestamp strings,
missing versus null values, ordering, completion facts and independent instructions.
Detailed/history is unchanged and requires explicit `view: detailed` or `include_history`.

Keep private captures outside Git. Use the existing authenticated read-only client:

```sh
node mcp-worker/scripts/capture-planning-payload.mjs /tmp/scc-payload-capture
node --experimental-strip-types mcp-worker/scripts/compare-planning-payload.mjs /tmp/scc-payload-capture/detailed.json /tmp/scc-payload-optimized.json
node mcp-worker/scripts/profile-planning-payload.mjs /tmp/scc-payload-capture/planning.json
node --experimental-strip-types --test mcp-worker/tests/planning-payload.test.mjs mcp-worker/tests/semantic-reliability.test.mjs
bash verify.sh
```

The comparison script extracts the immutable golden source from Git into a temporary
folder and compares the SAME captured detailed input; it does not compare changing live
snapshots. The new Node regression runs all 1,080 generated cases and permanent curated/
semantic fixtures through exact encode/decode equivalence without weakening expectations.
Semantic answers are scored with the existing scorer. Rescoring stored answers is not a
new model evaluation. The replacement payload holdout was evaluated by Astra directly
from the compact output in this task, before shipping; its first run passed.

`payload-holdout.json` is a retired initial holdout: its raw teacher fragment expectation
incorrectly assumed a mechanically exposed per-cell task key. The golden projection
provides raw row evidence, not that generated key. Its expected identity was corrected
to the actual stable source reference while retaining the unfinished-text obligation.
The checker now recognizes returned source references as well as canonical item IDs.
No product change or omission repair followed that fixture failure. The entirely new
`payload-release-holdout.json` replaces it for final holdout qualification.

Every future representation change must preserve complete equality after expansion,
pass the permanent reliability/shipping gates, and receive a fresh semantic holdout.
Tables, defaults and prefix dictionaries are all in the same response; there is no
follow-up call required to discover supporting instructions. Primary work IDs remain
literal. No provider calls, SQL queries, caps, date filters or source precedence changed.
