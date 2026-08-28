# SCC Lite SQLite migration Phase 3

Phase 3 keeps every user-visible read and write Google-authoritative while continuously mirroring the normalized Google result into the existing `SccDurableObject`. It does not add a shadow `get_context`, a SQLite read cutover, or a SQLite-first write.

## Mutation inventory and coverage

The modeled production mutations are HOME teacher-source discovery/cache refresh and its health updates; SCHOOL bridge cache refresh and health updates; Blackboard ICS sync and failure-health recording; course-plan import; manual `set_work_status`; legacy `mark_done` and `unmark_done`; `set_manual_note`; and Blackboard due-conflict resolution. Setup functions are covered because they invoke the same HOME/SCHOOL refresh functions. All of these paths now mirror after the Google operation. Read-only `get_context`, LMS status/integrity inspection, Schoology reads, and OAuth operational state cannot drift a Phase 2 modeled table and are intentionally not dual-written.

Foreground Worker mutation paths first receive the exact confirmed Google result. Apps Script marks the response for deferred delivery without doing the expensive snapshot read; the Worker then uses `ctx.waitUntil()` to fetch a lock-free double-read normalized snapshot and mirror it after the response. The double-read rejects a concurrently changing source instead of blocking another Google write, and degradation/repair state remains explicit. Non-foreground paths can still mirror synchronously for deterministic verification. HOME sends its normalized snapshot to a narrow Worker callback after releasing its script lock. SCHOOL supports both production routes: the pinned Cloudflare relay mirrors after `syncSccLiteBridge()` returns, and the existing direct Apps Script trigger requests a narrow authenticated resync after releasing its lock. Mirror errors are caught, sanitized, recorded as degradation where possible, and never replace a confirmed Google result.

HOME uses the existing shared-secret HMAC canonical request pattern with timestamp, nonce, body digest, and constant-time verification. SCHOOL reuses its existing bridge bearer secret only on the fixed `school_refresh` endpoint/category. No raw SQL, feed URL, token, bridge secret, migration credential, or general database-write API is exposed. The temporary operator secret used for final parity was deleted; `/internal/sqlite-phase2` returned `404` afterward.

Each mirror is a complete deterministic snapshot using stable IDs and one SQLite transaction. Equal hashes are `DUPLICATE_NOOP`; a snapshot older than the last successful `captured_at` is `STALE_REJECTED`. A changed snapshot is diffed by stable primary key, writes only inserted/updated/deleted rows, and validates the complete resulting dataset before commit. This avoids exhausting the Free-plan row-write allowance through replace-all churn while preserving complete-snapshot semantics. Canonical WorkItems, historical evidence/reconciliation, ManualState, ManualNote, and legacy ManualDone therefore follow the existing Google canonicalization exactly; source disappearance does not invent physical WorkItem deletion beyond what the authoritative normalized snapshot specifies. ManualState and legacy ManualDone remain separate.

The write-amplification incident came from repeatedly running the earlier explicit replace-all backfill against the production-sized snapshot during migration verification. It was verification traffic, not normal SCC demand. Full-table deletion/reinsertion now exists only in the authenticated operator-only Phase 2 backfill. Every routine Phase 3 path uses `syncDataset`: it compares complete canonical rows by stable logical ID, skips byte-equivalent normalized rows, upserts only inserted/changed rows, and deletes only individual IDs absent from the authoritative snapshot. A source guard test fails if the routine mirror calls replacement insertion or acquires a table-wide delete. Applied schema migrations remain versioned and idempotent; normal object initialization does not replay migration statements or rewrite `schema_version`.

Compact `mirror:*` system state records last attempt/success time, category, source hash, snapshot time, status, last sanitized error, per-category success, counts, and `in_sync`. The authenticated `repair` action reuses the deterministic authoritative Google snapshot and transaction; the Phase 2 double-read backfill/validator remains available only while a temporary operator secret is deliberately provisioned.

Mirror responses and secret-free Worker logs now report inserted, updated, individually deleted, and unchanged/skipped row counts plus an approximate total including compact mirror metadata. A warning is emitted when a non-repair routine operation changes more than 500 application rows; it is diagnostic only and never rejects legitimate authoritative state. The estimate counts 15 metadata writes for a completed changed mirror, 14 for a duplicate no-op, 6 for a stale rejection, and 13 for a recorded failure. No extra telemetry rows are persisted.

Local production-shaped testing modeled a deliberately conservative normal day of 24 hourly SCHOOL mirrors, 4 HOME mirrors, 6 Blackboard mirrors, 10 manual operations (each with one changed application row), and 6 duplicate deliveries. The estimate is **788 SQLite row writes/day**, including mirror metadata—under 1% of 100,000 and excluding deliberately exceptional repair/backfill. Explicit repair is differential but may legitimately change many divergent rows; explicit Phase 2 backfill and migration stress testing are separately classified and are not normal operation.

## Production observations before the quota reset

- HOME Apps Script deployment: existing deployment, version 26.
- SCHOOL Apps Script deployment: existing deployment, version 4, deployment ID unchanged.
- Final differential Worker deployment and bounded certification remain pending the 00:00 UTC Durable Object quota reset. No production calls or deployment are made during the local-only checkpoint.
- Production configuration remains `placement: gcp:us-east4` and exactly `0 * * * *`.
- The 09:00 ET production cron completed the SCHOOL Apps Script with HTTP 200 and the internal relay with HTTP 204. The resulting `school_refresh` mirror completed in 220 ms.
- `SchoolSourceCache` advanced to `2026-08-28T13:00:43Z`. AP Calculus BC remained owner `SCHOOL`, status `FRESH`, last attempt `13:00:38Z`, last success `13:00:43Z`.
- Production `get_context` remained Google-backed and complete. Blackboard ICS reported `OK`, last success `2026-08-28T11:00:48.600Z`, no error, no stale ICS sources, and zero upstream errors. A safe refresh check returned `SKIPPED_TTL`, preserving the four-hour TTL.
- A state-neutral existing ManualNote retry mirrored successfully three times. The disposable legacy benchmark record was marked and reversibly unmarked; both Google operations and mirrors succeeded. Course-plan, ManualState, conflict-resolution, HOME, SCHOOL, and Blackboard category behavior is covered by deterministic production-shaped fixtures without mutating real schoolwork.

The last pre-incident validator passed on attempt 1 with `DOUBLE_READ_MATCH_AND_POST_BACKFILL_HASH_MATCH`, source hash `d77e114616f1cb49fe81dccc8eac829978c40a833f8756fc96c0922966fce43d`, stable work IDs and evidence relationships true, and no mismatches. This remains useful evidence but is not the final post-reset certification of the differential build.

| Modeled state | Google | SQLite |
| --- | ---: | ---: |
| Courses | 6 | 6 |
| Sources | 8 (5 targets + 3 course sources) | 8 |
| SourceContext | 429 | 429 |
| WorkItems / active | 63 / 63 | 63 / 63 |
| WorkEvidence / active | 248 / 121 | 248 / 121 |
| ManualState | 0 | 0 |
| ManualNotes | 1 | 1 |
| legacy ManualDone | 16 | 16 |
| Reconciliation open / resolved | 0 / 183 | 0 / 183 |
| SourceHealth | 6 | 6 |

MM #3 (`work:a02ebb6c:269797aa-22a7-4a7d-b81b-4e01a341d490`) retained canonical due `2026-10-26T03:59:00.000Z`, active Blackboard evidence `evidence:fa69a5a0`, active PDF evidence `evidence:fc0c82b0`, and resolved issue `issue:4285db03`. MM #5 (`work:1df3dc68:7db4b892-d2d4-41ed-be95-aaa9581a2afb`) retained canonical due `2026-12-02T04:59:00.000Z`, active Blackboard evidence `evidence:54b827b4`, active PDF evidence `evidence:7d79e75c`, and resolved issue `issue:fbf77f60`.

## Performance and validation

The final state-neutral ManualNote production benchmark (n=3) had three successes and measured median Apps Script round trip 2.48 s, Worker total 2.48 s, and client end-to-end 2.52 s. The foreground mirror overhead was below the millisecond timing resolution because delivery was queued only after the authoritative result; live telemetry confirmed all three deferred mirrors completed, with Durable Object mirror-stage times 242, 32, and 32 ms (median 32 ms). This is faster than the pre-Phase-3 3.30 s ManualNote Worker/Apps Script median within normal Google variance and shows no material foreground regression. The production SCHOOL snapshot mirror was 220 ms. The remote isolated Durable Object benchmark remained 31 successful samples with median 8 ms, p75 9 ms, p95 10 ms, min 6 ms, and max 18 ms during Phase 3 verification.

`./verify.sh` passed at the local checkpoint: benchmark self-test, Apps Script pure tests, LMS storage tests, Apps Script syntax checks, **72 Worker Node tests**, **18 Workers-runtime SQLite tests**, TypeScript, oxlint, and Wrangler dry-run. Tests cover every mirror category; exact duplicate zero-application-write delivery; representative insert/update/delete/mixed changes; source-health, reconciliation, ManualState, ManualNote, and legacy ManualDone changes; foreground deferred success/failure; Google-first ordering; Google failure/no mirror; degradation without Google rollback; HMAC/bearer authentication failures; secret-safe errors; stale/out-of-order delivery; lock-free unchanged/concurrent/retry double reads; transaction rollback/last-known-good; same-hash divergent repair; source disappearance without canonical WorkItem deletion; stable work/evidence and MM #3/MM #5 reconciliation preservation; manual-authority separation; migration idempotency; write-budget estimation; and a static guard against routine full-table replacement.

Google Sheets and Apps Script remain authoritative and intact; production `get_context` is still Google-backed, foreground mutations remain Google-first, and there is no shadow read, SQLite read cutover, SQLite-first mutation, or Phase 4 implementation. Phase 3 is not complete until the final differential code receives the small bounded post-reset production certification and the permanent record is finalized.
