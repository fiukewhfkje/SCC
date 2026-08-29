# SCC Lite SQLite Migration — Phase 4 Local Shadow Read

## Status and boundary

- Branch: `codex/scc-sqlite-phase4-shadow`
- Worktree: `/Users/developer/Documents/SCC-Lite-phase4`
- Original Phase 3 base: `a51207a7a0fc57d0d0a264a3fc71a29c78bdf328`
- Final certified Phase 3 integration commit: `fc212f5a8552c7e83aefbdca884ea967a52984de`
- Status: integrated after final Phase 3 production certification, locally validated, deployed shadow-only, and verified by a bounded post-fix production parity smoke.
- The original Phase 4 branch performed no production operation. Final Phase 3 certification used one zero-application-write differential repair and one natural SCHOOL cron before integration.
- Phase 4 is opt-in only through `SCC_PHASE4_SHADOW === "true"`; the integrated production-shadow configuration explicitly enables that value.
- The Google/Schoology `get_context` object remains the only returned object. SQLite construction and comparison run as background shadow work and emit compact diagnostics only.

Phase 3 and Phase 4 were integrated without rewriting either branch's shared history. Certified Phase 3 differential writes, health, placement, cron, and Google-authority behavior control every overlap.

## Contract inventory

The authoritative contract was traced through `sccBuildContext_`, `sccBuildCollegeContext_`, `sccLmsChooseDue_`, `sccCheckIntegrityFromTables_`, and the Worker merge in `getProductionContext`.

The SQLite assembler preserves:

- enabled Schoology course configuration and bounded, date-sorted HOME/SCHOOL source context;
- stable `source_ref`, opaque `ManualNote`, source ownership and captured source-health/LKG state, including enabled Schoology courses whose source owner is `SYSTEM` because no teacher source is configured;
- separate legacy `ManualDone`, including explicit `false`;
- active college courses/sources and non-archived canonical WorkItems;
- active evidence only, source-active filtering, source precedence, compact ordinary evidence, and full conflict evidence;
- ManualState status, due/title/requirement overrides, and note authority;
- requested-range selection and up to three unfinished nearest-upcoming items per empty college course;
- unresolved relevant reconciliation output and aggregate integrity metadata;
- Blackboard health, source precedence, canonical ordering, exact stable IDs, and inclusive boundary dates.

Timing-only fields are not compared. Equivalent timestamp offsets, null/empty optional values, and object-key order are normalized without weakening semantic comparisons.

## Comparator and mirror awareness

Structured differences are assigned to `COURSES`, `SOURCES`, `SOURCE_CONTEXT`, `WORK_ITEMS`, `EVIDENCE`, `MANUAL_STATE`, `MANUAL_NOTES`, `LEGACY_MANUAL_DONE`, `RECONCILIATION`, `SOURCE_HEALTH`, or `GET_CONTEXT_RESULT`.

- `CRITICAL`: missing/extra entities, stable-ID/set differences, work/manual/due/source/evidence/reconciliation semantic mismatches, or range/result-policy mismatches.
- `WARNING`: meaningful freshness/timestamp metadata and user-visible work ordering mismatches.
- `BENIGN`: explicitly normalized equivalent timestamps or empty optional representations.

When the independently captured Google snapshot is demonstrably newer than SQLite, a non-parity result is `MIRROR_NOT_CAUGHT_UP`. Equal healthy hashes/generations never hide a semantic difference: any remaining semantic difference is `DIVERGED`. Final Phase 3 evidence added one stricter eligibility rule: explicit `mirror:in_sync=false` is never caught up even when the last successful hash still equals Google. It is classified `MIRROR_NOT_CAUGHT_UP`, with semantic parity reported separately, until a successful mirror/repair restores health.

Diagnostics contain only timestamp, snapshot hash/generation, caught-up/parity status, severity counts, bounded affected IDs, categories, and durations. Payloads, source documents, URLs, credentials, and tokens are not logged or persisted.

## Representative local coverage

The Phase 4 tests cover ordinary high-school context, HOME and SCHOOL ownership, ManualNote, legacy ManualDone, current-range college work, nearest-upcoming fallback, ManualState authority, Blackboard evidence, active/inactive and multi-source evidence, conflicts, unresolved and resolved reconciliation, stale/failed source health, source disappearance with canonical WorkItem preservation, combined college/high-school context, empty results, partial source conditions, and inclusive boundary dates.

The two existing MM regression IDs are retained exactly:

- `work:a02ebb6c:269797aa-22a7-4a7d-b81b-4e01a341d490`
- `work:1df3dc68:7db4b892-d2d4-41ed-be95-aaa9581a2afb`

Tests verify their Blackboard-selected canonical dates, both retained evidence claims, and resolved-conflict accounting without special-casing their IDs in implementation logic.

The integrated regression fixture also includes an enabled but unconfigured Schoology course. Its `SYSTEM` source-health row must survive SQLite assembly; `COLLEGE` health remains represented only through the existing Blackboard health path.

## First production shadow smoke and correction

The initial shadow-only deployment was Worker version `647ed872-d180-4648-a353-41f5b509a7cc`. One real public MCP `get_context` call returned the unchanged Google-authoritative result successfully for the normal 15-day window and performed no mutation or mirror write. Its background comparison classified `DIVERGED`: Google and SQLite had the same certified hash, the mirror was healthy and caught up, and the sole critical difference was source health.

The diagnostic changed one local-fixture assumption. Production includes a health row for an enabled Schoology course with no configured HOME/SCHOOL teacher source; the backfill correctly stores that row with owner `SYSTEM`, but the Phase 4 assembler had filtered it out. The correction admits `SYSTEM` alongside `HOME` and `SCHOOL` for enabled Schoology sections while continuing to exclude `COLLEGE` from this array. A matching regression fixture now proves that behavior. The full integrated verification passes after the correction.

The corrected shadow-only deployment is Worker version `1b02f9d1-cfc3-4cd2-9780-a415491a6626`. One second real public MCP `get_context` call for the normal 15-day window returned HTTP 200 with the unchanged Google-authoritative target (`2026-08-28`, range `2026-08-21` through `2026-09-04`). The background comparison reported `PARITY`, `caught_up=true`, `sqlite_mirror_in_sync=true`, last attempt `COMPLETED`, matching hash `022acbaac08013fbf101e41090a07527c09afd7f3c7b61ec8435b12a16852d5a`, zero critical differences, zero warnings, and 63 benign normalized representation differences. The call performed no mutation, mirror write, `ManualState` write, or legacy `ManualDone` write. The hourly cron, Durable Object placement, authentication, Google authority, and shadow-only flag remained intact.

## Local benchmark

Representative rich fixture, local Workers runtime, `n = 20`:

| Stage | Median | p75 | p95 | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| SQLite data retrieval | 0 ms | 0 ms | 1 ms | 0 ms | 1 ms |
| Normalization / assembly | 0 ms | 0 ms | 1 ms | 0 ms | 1 ms |
| Evidence selection | 0 ms | 0 ms | 0 ms | 0 ms | 0 ms |
| Comparator | 0 ms | 0 ms | 1 ms | 0 ms | 1 ms |
| Total local SQLite shadow path | 0 ms | 1 ms | 1 ms | 0 ms | 1 ms |

The local workerd clock is millisecond-granularity, so sub-millisecond stages appear as zero. These values are only a local pathological-choice check; they are not compared with production Google latency. The assembler uses eleven bounded/batched queries (including ManualNotes and system metadata) and performs no per-work SQL queries.

## Future adjudication

Before any read cutover consideration:

1. Complete final bounded Phase 3 production certification in the original Phase 3 task.
2. Incorporate every certified Phase 3 commit after `a51207a7...`; certified Phase 3 behavior wins every semantic conflict.
3. Revalidate Phase 3 mirroring, stale rejection, repair, snapshot consistency, and write ordering.
4. Rerun all Phase 4 context, comparator, lag, boundary, performance, type, lint, dry-run, and hygiene checks.
5. Treat any caught-up divergence as a Phase 4 defect. This phase did not enable a read cutover.
