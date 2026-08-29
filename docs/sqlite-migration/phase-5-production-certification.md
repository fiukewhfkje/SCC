# Phase 5 production certification

Certified on 2026-08-29 (America/New_York) from branch `codex/scc-sqlite-migration`.

## Outcome

Phase 5 passed. Production `get_context` is served from the SQLite Durable Object when its local eligibility checks pass, while Google remains the write authority and a bounded automatic read fallback. The temporary migration/debug scheduler remains `*/10 * * * *`.

Final production state:

- Worker version: `c14eba20-957c-4716-8f63-035157583b2b`
- implementation checkpoint: `330b2cc`
- final authority configuration checkpoint: `b7acda6`
- read mode: `SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK`
- certified generation floor: `2026-08-29T04:00:59.483Z`
- placement: `gcp:us-east4`
- scheduled refresh: `*/10 * * * *`

## Eligibility and parity gate

The production Google-primary smoke on Worker version `bf9925d4-f9ea-45da-ae99-fdda35052da0` produced a caught-up Phase 4 `PARITY` result:

- Google and SQLite hash: `e464ff7fc3990bdad6333ca77af96ba8e94f9a523578c2cde9a81c0bff810b80`
- SQLite generation: `2026-08-29T04:00:59.483Z`
- `in_sync=true`, last mirror status `COMPLETED`
- 0 critical differences and 0 warnings

SQLite-primary eligibility requires a valid 64-character snapshot hash, an exact requested range and New York `today`, valid configured courses and required college arrays, `college.integrity.ok=true`, `in_sync=true`, a successful last mirror status, and a generation at or above the configured floor. Unknown or malformed authority configuration selects Google.

The generation floor is the deployment certificate for the Phase 4 comparator result. Healthy SQLite reads do not query Google merely to re-prove the hash.

## Automatic fallback exercise

Worker version `2be8b9a8-47cc-4908-9e69-2c38c7800779` enabled SQLite-primary mode without a cutover floor. The real production request:

- rejected SQLite with `SQLITE_GENERATION_NOT_CERTIFIED`;
- made one Google `context` fallback request;
- returned a healthy, compatible response;
- did not loop or issue a separate Google courses request.

When both providers are unavailable, the implementation returns one explicit service error. Unit tests cover that path without production fault injection.

## SQLite authority and response compatibility

Worker version `a8fad6bf-f9eb-4c73-8108-154a2b05ed52` first served the certified SQLite response with `google_ms=null`. After rollback rehearsal, final Worker version `c14eba20-957c-4716-8f63-035157583b2b` again served SQLite with no Google storage read.

Representative Worker totals for identical 15-day requests were:

- Google-primary/fallback: 6,396 ms, 6,004 ms, and 6,167 ms
- SQLite-primary: 374 ms, 463 ms, 366 ms, and 389 ms

This small bounded sample demonstrates the expected production improvement but is not an SLA or a replacement for Phase 7 soak telemetry.

The certified payload retained:

- 35 source-context rows and coherent machine-readable source health;
- 16 legacy ManualDone rows;
- 0 ManualState rows;
- `college.integrity.ok=true`, 63 canonical work items, 248 evidence rows, and 0 unresolved reconciliation rows;
- stable representative Chapter 1 work IDs, due dates, and evidence IDs.

The existing Calculus source-health warning (`REFRESH_FAILED`, previous source remains current) and Statistics `NO_SOURCE` state were identical across both authorities and remain visible evidence, not hidden eligibility failures.

## Foreground read-after-write barrier

The disposable `benchmark:scc-lite-targeted-write` ManualDone row began logically false. A bounded mark followed immediately by `get_context` proved that SQLite saw `done=true` before the mutation was acknowledged to the next read:

- Google mutation round trip: 17,908 ms
- foreground SQLite mirror: `COMPLETED`, 116 ms
- application changes: 0 inserted, 1 updated, 0 deleted, 981 unchanged
- estimated rows written including mirror metadata: 16
- immediate SQLite read: `done=true`, `google_ms=null`

Restoration then returned the same row to `done=false`:

- Google mutation round trip: 10,011 ms
- foreground SQLite mirror: `COMPLETED`, 129 ms
- application changes: 0 inserted, 1 updated, 0 deleted, 981 unchanged
- estimated rows written including mirror metadata: 16
- immediate SQLite read: `done=false`, `google_ms=null`

The logical benchmark state, note, course, title, ManualDone count, and all unrelated manual/college rows were restored. `marked_at` intentionally advanced to `2026-08-29T04:05:17Z` because the legacy Google-authoritative ManualDone API records the audit time of every update.

The mirror helper now treats `STALE_REJECTED`, missing acceptance, and any status other than `COMPLETED`/`DUPLICATE_NOOP` as a failed barrier. It records SQLite degradation so subsequent reads fall back to Google.

## Rollback rehearsal

The reviewed configuration was deployed as `GOOGLE_PRIMARY` on Worker version `6a2647e2-9887-473a-91d3-4d972f2e2584`. A production smoke was Google-authoritative, preserved the benchmark and integrity state, and produced fresh Phase 4 parity with matching hash `65c983ddcf8ea14ee30dcee3aa1b78fff047239ce0ba96423c79470f6e3e876c`, 0 critical differences, and 0 warnings.

The normal deployment completed in seconds; the full rollback-plus-Google smoke completed in roughly one Google request interval. SQLite authority was then restored and reverified on final version `c14eba20-957c-4716-8f63-035157583b2b`.

## Validation

- Node tests: 91 passed
- Cloudflare/Vitest tests: 24 passed
- TypeScript: passed
- formatting and `git diff --check`: passed
- stale-rejection barrier regression test: passed
- production fallback, SQLite authority, immediate read-after-write, bounded restoration, and rollback smoke: passed

No Phase 6 write-authority behavior is included in the Phase 5 implementation.
