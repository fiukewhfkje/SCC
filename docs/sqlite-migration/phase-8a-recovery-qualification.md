# Phase 8A recovery qualification

## Verdict

**PHASE 8A RECOVERY QUALIFICATION: PASS**

The recovery gate required by the Phase 8 plan and the Phase 8A predeployment report was
completed at `2026-09-01T00:30:25Z` (`2026-08-31 20:30:25 EDT`) from lineage
`3d01ba6b8ab6bfa9ce52d12d925641ccf837a299`. No production canonical row, provider source,
secret, Apps Script property, scheduler, or binding was changed. The serving Worker before and
after the drills was `c837460c-011b-4ffd-83ea-7682e39bf83a` at 100% traffic.

## Recovery-window evidence

The authoritative plans define the recovery window by representative duration and event coverage,
not by an additional fixed post-Phase-8A calendar interval. The Phase 7 qualification recommended
observation through `2026-08-31 18:00 EDT` at minimum. This qualification occurred 2 hours 30
minutes after that boundary and more than 52 hours after the Phase 7 baseline at
`2026-08-29 15:41 EDT`.

The final integration and subsequent production certifications crossed repeated complete natural
collector cycles for HOME, SCHOOL, Schoology, and Blackboard, with Canvas intentionally dormant.
At qualification time the current natural cycle was healthy and unchanged for every enabled
provider, the Worker was the sole scheduler owner, retries were bounded, the write breaker was
normal, and the Google outbox was converged. The required event-based observation window therefore
elapsed without an unresolved authority, integrity, authentication, retry, or write-amplification
incident.

## Bounded logical export

The OAuth-protected `query_database_readonly` tool exported every application table from canonical
production SQLite without truncation. The export was held only in mode-restricted temporary files,
was never committed, and was deleted immediately after the drill. It contained no secret binding
values or provider credentials.

| Domain | Restored rows |
| --- | ---: |
| schema migrations | 10 |
| courses / sources | 6 / 10 |
| WorkItems / Evidence | 246 / 490 |
| source context current / history / certifications | 434 / 443 / 292 |
| source document context current / history | 3 / 0 |
| ManualTasks | 2 |
| ManualDone / ManualState / ManualNotes | 24 / 0 / 1 |
| reconciliation | 225 |
| collector/source health | 6 / 12 |
| mutation receipts / entity versions | 23 / 12 |
| outbox | 0 |
| system / write-budget state | 63 / 1 |

The per-table SHA-256 manifest was computed before restore. Representative canonical hashes were:

- `work_items`: `333c3eb5c5be6a3273a730d22309374ce6ddef6465e2708e60de7685000e6640`
- `work_evidence`: `1a7e08ed88c42dadd13676102d6a27ef00adf45f81b8c8638ed1483b15aebbf0`
- `source_context`: `5ea59719b1fa958eaefbcd6e26d6b28afc81649828c439f9cab39cfb8eb0bccd`
- `source_context_history`: `1a98ed8967f9161f7cdde4001a7199b66e4d48e7954f99dcec0e30359d20efbe`
- `source_document_context`: `3cc3d58ce06a0fc930136a9507a54141960612e0c954116b7a9d97606b42589e`
- `manual_tasks`: `5ae32535e549fc6b2f9d15e1b9458e7cfbfb75749405ae3896fd2d64563eb78f`
- `reconciliation`: `6c1946662d7cfeeba960164b8079fb53c964a2b37531ff2a6aba8fede32ae844`

## Isolated restore drill

The logical export was restored inside one transaction into a fresh, randomly named local
`SccDurableObject`, never into the production object. Foreign-key validation remained enabled and
was deferred only until the restore transaction committed. Every restored table was then compared
row-for-row against its exported representation.

The restored object reported schema version 10 and passed canonical integrity: no duplicate work or
evidence identity, orphan, invalid course reference, unresolved reconciliation, malformed
ManualTask, or malformed current/historical source or document structure. The focused Workers
runtime result was `1/1` passing. This proves the bounded logical export preserves stable IDs,
relationships, histories, manual state, reconciliation, collector state, and required recovery
metadata without touching healthy production.

## Permanent recovery replacement

The permanent database-level mechanism is Cloudflare Durable Object SQLite point-in-time recovery
(PITR), not the legacy Google snapshot backfill. Cloudflare retains SQLite Durable Object history
for 30 days and exposes bookmarks that cover the complete embedded database, including SQL and KV
state. `getCurrentBookmark`, `getBookmarkForTime`, and
`onNextSessionRestoreBookmark` provide the documented recovery and undo sequence. SCC's
`SccDurableObject` is already a SQLite-backed namespace, so the capability applies to the canonical
object without a new storage system.

The logical read-only export plus row/hash verification used above is the bounded independent
validation aid. It does not become a second live authority. A real incident restore must select the
bookmark from incident timing, record the pre-restore undo bookmark returned by Cloudflare, restore
the object, and run `diagnose_system`, `check_integrity`, bounded context reads, and provider/LKG
checks before reopening writes or traffic.

PITR is intentionally not executed against healthy production as a ceremonial test because it
would replace the whole canonical database. Cloudflare does not emulate its durable log locally;
the isolated logical restore provides the non-destructive content/relationship drill instead.

## Worker rollback rehearsal

Worker version `fe013b32-4d21-425f-ae49-132935b1b475` was attached beside current production at
0%, while `c837460c-011b-4ffd-83ea-7682e39bf83a` remained at 100%. The permanent guard verified
metadata and attempted an exact-version no-data SCHOOL probe. Authentication was not proven for the
older candidate, so the guard failed closed with `Candidate SCHOOL bridge authentication was not
proven; traffic remains closed`. The candidate received no traffic.

The deployment was then explicitly converged back to the single known-good version
`c837460c-011b-4ffd-83ea-7682e39bf83a` at 100% in deployment
`b3869d36-b35b-4e46-8403-9f83bed3faa8`. Post-rehearsal read-only checks reported:

- `diagnose_system`: `HEALTHY`, `action_required=false`;
- schema version/migrations: `10/10`;
- `check_integrity`: `ok=true`;
- SCHOOL bridge authentication: healthy;
- outbox: converged;
- unresolved reconciliation: 0.

This proves an unqualified candidate remains traffic-isolated, the known-good Worker can be
restored through version deployment, all bindings remain attached to the known-good version, and
canonical Durable Object state survives the version rollback unchanged.

## Gate conclusion

The observation window elapsed, a complete bounded export was restored and verified in isolation,
fail-closed Worker rollback was rehearsed, and the permanent PITR replacement is identified. The
legacy Google snapshot/backfill and migration comparator paths are no longer required for final
database recovery.

**THE PHASE 8B RECOVERY GATE IS SATISFIED.**
