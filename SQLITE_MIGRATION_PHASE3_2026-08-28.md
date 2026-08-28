# SCC Lite SQLite migration Phase 3

Phase 3 keeps every user-visible read and write Google-authoritative while continuously mirroring the normalized Google result into the existing `SccDurableObject`. It does not add a shadow `get_context`, a SQLite read cutover, or a SQLite-first write.

## Mutation inventory and coverage

The modeled production mutations are HOME teacher-source discovery/cache refresh and its health updates; SCHOOL bridge cache refresh and health updates; Blackboard ICS sync and failure-health recording; course-plan import; manual `set_work_status`; legacy `mark_done` and `unmark_done`; `set_manual_note`; and Blackboard due-conflict resolution. Setup functions are covered because they invoke the same HOME/SCHOOL refresh functions. All of these paths now mirror after the Google operation. Read-only `get_context`, LMS status/integrity inspection, Schoology reads, and OAuth operational state cannot drift a Phase 2 modeled table and are intentionally not dual-written.

The Worker mutation paths receive the exact normalized snapshot in the successful signed Apps Script response, then send it to the existing durable object. HOME sends the same normalized snapshot to a narrow Worker callback after releasing its script lock. SCHOOL supports both production routes: the pinned Cloudflare relay mirrors after `syncSccLiteBridge()` returns, and the existing direct Apps Script trigger requests a narrow authenticated resync after releasing its lock. Mirror errors are caught, sanitized, recorded as degradation where possible, and never replace a confirmed Google result.

HOME uses the existing shared-secret HMAC canonical request pattern with timestamp, nonce, body digest, and constant-time verification. SCHOOL reuses its existing bridge bearer secret only on the fixed `school_refresh` endpoint/category. No raw SQL, feed URL, token, bridge secret, migration credential, or general database-write API is exposed. The temporary operator secret used for final parity was deleted; `/internal/sqlite-phase2` returned `404` afterward.

Each mirror is a complete deterministic snapshot using stable IDs and one SQLite transaction. Equal hashes are `DUPLICATE_NOOP`; a snapshot older than the last successful `captured_at` is `STALE_REJECTED`. A changed snapshot replaces derived mirror tables transactionally and validates parity before commit. Canonical WorkItems, historical evidence/reconciliation, ManualState, ManualNote, and legacy ManualDone therefore follow the existing Google canonicalization exactly; source disappearance does not invent physical WorkItem deletion beyond what the authoritative normalized snapshot specifies. ManualState and legacy ManualDone remain separate.

Compact `mirror:*` system state records last attempt/success time, category, source hash, snapshot time, status, last sanitized error, per-category success, counts, and `in_sync`. The authenticated `repair` action reuses the deterministic authoritative Google snapshot and transaction; the Phase 2 double-read backfill/validator remains available only while a temporary operator secret is deliberately provisioned.

## Production verification

- HOME Apps Script deployment: existing deployment, version 24.
- SCHOOL Apps Script deployment: existing deployment, version 4, deployment ID unchanged.
- Worker code deployment: `bc58eb5b-552e-4cd5-99fd-97e45aacda96`; current effective version after deleting the temporary parity secret: `9035bb57-0b10-43a1-ae81-6e30bdc8bd74`.
- Production configuration remains `placement: gcp:us-east4` and exactly `0 * * * *`.
- The 09:00 ET production cron completed the SCHOOL Apps Script with HTTP 200 and the internal relay with HTTP 204. The resulting `school_refresh` mirror completed in 220 ms.
- `SchoolSourceCache` advanced to `2026-08-28T13:00:43Z`. AP Calculus BC remained owner `SCHOOL`, status `FRESH`, last attempt `13:00:38Z`, last success `13:00:43Z`.
- Production `get_context` remained Google-backed and complete. Blackboard ICS reported `OK`, last success `2026-08-28T11:00:48.600Z`, no error, no stale ICS sources, and zero upstream errors. A safe refresh check returned `SKIPPED_TTL`, preserving the four-hour TTL.
- A state-neutral existing ManualNote retry mirrored successfully three times. The disposable legacy benchmark record was marked and reversibly unmarked; both Google operations and mirrors succeeded. Course-plan, ManualState, conflict-resolution, HOME, SCHOOL, and Blackboard category behavior is covered by deterministic production-shaped fixtures without mutating real schoolwork.

The final validator passed on attempt 1 with `DOUBLE_READ_MATCH_AND_POST_BACKFILL_HASH_MATCH`, source hash `d77e114616f1cb49fe81dccc8eac829978c40a833f8756fc96c0922966fce43d`, stable work IDs and evidence relationships true, and no mismatches.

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

The state-neutral ManualNote production benchmark (n=3) measured median Apps Script round trip 12.15 s, SQLite mirror 33 ms, Worker total 12.41 s, and client end-to-end 12.70 s. Median mirror overhead was approximately 0.26 s when measured as Worker total minus Apps Script round trip; the isolated mirror stage itself was 33 ms median (31–257 ms). The Google round trip was slower than the earlier baseline during this run, while the new SQLite stage remained small and preserved the Google result. The production SCHOOL snapshot mirror was 220 ms. The remote isolated Durable Object benchmark remained 31 successful samples with median 8 ms, p75 9 ms, p95 10 ms, min 6 ms, and max 18 ms during Phase 3 verification.

`./verify.sh` passed: benchmark self-test, Apps Script pure tests, LMS storage tests, Apps Script syntax checks, 69 Worker Node tests, 13 Workers-runtime SQLite tests, TypeScript, oxlint, and Wrangler dry-run. Tests cover every mirror category, Google-first ordering, Google failure/no mirror, mirror degradation without Google rollback, HMAC/bearer authentication failures, secret-safe errors, duplicates, stale delivery, transaction rollback/last-known-good, complete-snapshot source disappearance, stable work/evidence and reconciliation preservation, manual-authority separation, health state, repair, and unchanged Google-backed production reads.

Phase 3 stops here. Google Sheets and Apps Script remain authoritative and intact; collectors, SCHOOL bridge, Blackboard, Schoology, and the single existing Worker/deployment remain in place. SQLite is only a maintained mirror.
