# Rotating teacher-source rollover

## Implementation

- `mcp-worker/src/collectors/rotating-source.ts`: shared policy, canonical identity validation, selection orchestration, and time-zone-aware currentness. Existing recursive Schoology discovery and selector are unchanged; their date input is the course-local calendar date.
- `mcp-worker/src/index.ts`: scheduled and authenticated target paths use this orchestration. Scheduled collection discovers every eligible 10-minute slot. The display title never controls discovery. Failed discovery refreshes the previous file. Pushed identity changes must match a freshly discovered candidate.
- `mcp-worker/src/collectors/ingestion.ts`: file/type changes override content-fingerprint equality, causing ordinary archival and locator replacement. URLs derive from validated IDs. Successful collection persists rotation metadata even when content is unchanged. Collection timestamps and currentness status are distinct.
- `mcp-worker/src/diagnostics.ts` and `scc-sqlite.ts`: bounded rotation telemetry survives the diagnostic snapshot; active coverage reports minimum/maximum dates and row count. Collection semantic outcome remains independent of currentness degradation.
- `mcp-worker/src/course-source-policy.ts`: course coverage honors explicit disabled discovery policy.

## Configuration and health

SCHOOL Google sources default to discovery enabled, matching the existing course policy. Course or source `metadata_json.source_policy` can set `discovery: "DISABLED"` or `teacher_source_mode: "STATIC"`. Source fields override course fields. Explicit static/disabled sources have `NOT_APPLICABLE` currentness. Existing static sources should be classified explicitly; undated sources with discovery enabled conservatively report unknown currentness.

Course `timezone` is used, with `America/New_York` as the fallback. Selection keeps the existing current-period and contiguous-next-period rules. `VALID` and a selected `UPCOMING` period within two days are accepted. Expired periods are `STALE`; discovery failure, missing credentials, and lack of a confident period are `UNKNOWN` unless the retained period is already stale. Successful discovery becomes overdue after 20 minutes (two normal slots). Diagnostics recompute currentness at read time.

Successful bridge collection retains its success timestamp, but source health is `DEGRADED` with a `SOURCE_CURRENTNESS_*` warning when currentness is not validated. Provider collection failures retain existing incomplete/failure semantics. History and last-known-good context survive discovery failures. Discovery attempt/result/count, skip reason, selected file/type/URL/title/path/period, and collection status are available separately.

One source metadata row may change each discovery slot even when content is unchanged. This is intentional telemetry; context/history rows are rewritten only on content or identity changes. The authenticated push compatibility path validates discovery again at ingestion, so it can reject a candidate if the provider changes or fails between target retrieval and ingestion.

## Migration and deployment

No schema migration or production backfill is required for the reported Calc source. Normal successful ingestion populates rotation metadata and canonicalizes URLs. No deployment or production mutation is part of this change.

SCHOOL configurations lacking a valid bare `file_id` no longer fall back to `source_url`; these require separately reviewed, candidate-validated configuration correction. There is no automatic repair from an ambiguous old URL.

## Post-deploy verification (after separate deployment approval)

1. Record the current identity and current/history row counts for `legacy-source:SCHOOL:1000000003`; preserve this baseline.
2. Run the existing normal authenticated SCHOOL collector relay for section `1000000003` (or observe the next eligible scheduled run).
3. Verify discovery ran despite display title `BC Week 3`. Confirm candidate count, selected Week 4 file, type, canonical URL, Schoology title/path, and period `2026-09-07`–`2026-09-11` agree.
4. Confirm the stable source ID now has Week 4 active rows and locators. Check Week 3 was archived normally and Week 2 history remains.
5. Request `get_context` for `2026-09-07`–`2026-09-11`; verify the actual September 11 homework, not merely the presence of a date string.
6. Check `diagnose_system` shows successful collection and validated currentness, selected period, recent discovery attempt, and active coverage through September 11. A successful refresh alone must not clear a stale/unknown currentness warning.
7. Observe a second eligible run for unchanged content and stable identity/history. If deployment occurs after this week, expect discovery to select the then-current appropriate period; use historical context to verify September 11 rather than forcing Week 4 current.
8. Perform a bounded read-only audit of active SCHOOL Google sources (one configured-source inventory, no database rewrites): non-date-bearing titles, mismatched IDs/URLs, expired selected periods, missing/overdue discovery, and static sources needing explicit policy. Validate any later correction against discovered candidates. Do not swap sources or delete history manually.

## Validation

Regression coverage includes scheduled Week 2 → Week 3 → Week 4 with undated Google titles, current/history reads, atomic canonical identity, equal-fingerprint identity changes, failed/empty discovery with old-context retention, static/disabled policy, New York midnight, invalid/missing file IDs, legacy scheduling keys, and diagnostic telemetry. Existing recursive/paginated and noncontiguous-future selection tests remain unchanged.

The certification failure fixture intentionally now expects a successful old-file refresh with degraded currentness instead of suppressing the bridge call. Its replay permits one metadata write for the new discovery attempt. The authenticated push fixture supplies the validating Schoology candidate.

Final local results: `npm test` passed 296/296 Node tests and 142/142 Worker tests (23 files); `npm run certify` passed 15/15 Worker certification tests and 2/2 source-rotation tests; `npm run type-check` passed. `git diff --check` passed. The suite printed existing SDK missing-sourcemap notices but no failing tests. Bridge response identity mismatch rejection is also covered. Production discovery and homework contents remain to be verified after approved deployment.
