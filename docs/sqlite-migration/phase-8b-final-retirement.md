# Phase 8B final migration-path retirement

## Authority and scope

This change implements the `REMOVE-LATER` portion of
`phase-8-hot-path-retirement-plan.md` after the Phase 8A recovery qualification in
`phase-8a-recovery-qualification.md`. It removes externally reachable migration and cold-Google
authority paths. It does not redesign product semantics or rewrite canonical data.

The final operational authorities remain:

- Durable Object SQLite for reads, scoped manual writes, source health, integrity, and
  reconciliation;
- direct normalized collector ingestion for HOME, SCHOOL, Schoology, and Blackboard;
- the SCHOOL Apps Script only as an authenticated read/permission boundary;
- the one-way Google manual compatibility outbox until its separately owned compatibility
  obligation is retired;
- the ten-minute Worker scheduler and last-known-good/failure isolation behavior.

## Retired behavior

- Worker routes `/internal/sqlite-phase2`, `/internal/sqlite-mirror`, and
  `/internal/school-refresh`.
- Durable Object dispatch for Phase 2 backfill/validate/benchmark/status, Phase 3
  mirror/degraded/status, and the Phase 4 benchmark.
- Worker Google-context, broad snapshot-fetch/mirror, phase comparison/benchmark, and
  Google-first manual-mutation branches.
- `SCC_COLD_RECOVERY_ENABLED` and both public Apps Script cold-recovery entrypoints.
- Apps Script snapshot operations and the SCHOOL refresh's obsolete mirror-notification request.

The internally named `/phase4/context` and `/phase4/integrity` routes remain because they are the
canonical SQLite read assembler and integrity boundary, not migration authority. Deterministic
snapshot translation/repository fixtures remain local test and recovery-verification mechanisms;
they are no longer externally dispatched production routes.

## Recovery replacement

Phase 8A proved a read-only logical export can be restored into an isolated fresh Durable Object
with schema 10, matching application-table rows, and passing integrity. Cloudflare Durable Object
SQLite point-in-time recovery/bookmarks provide the primary production recovery mechanism; bounded
logical export, hashes, and representative context comparison provide independent verification.
The rollback drill also proved the candidate gate fails closed before traffic can move when SCHOOL
authentication is not proven.

No production canonical data was rewritten for Phase 8B, and no recovery secret was deleted or
rotated.

The pre-traffic deployment guard treats `SCC_COLD_RECOVERY_ENABLED` as the sole explicit Phase 8B
binding retirement. It computes the required final set from current production minus that one name,
requires every surviving binding name/type/configuration, rejects arbitrary additions, requires the
obsolete flag to be absent, and still requires version-specific SCHOOL authentication before any
traffic promotion. This narrow allowlist replaces the earlier blanket preservation rule that
correctly failed closed on the first Phase 8B candidate.

## Permanent acceptance invariants

`phase8b-final-retirement.test.mjs` freezes the absence of retired routes, flags, entrypoints,
snapshot operations, and Apps Script mirror notifications. It simultaneously freezes the retained
scheduler, SQLite context/integrity boundary, manual compatibility outbox, budget breaker, and
dormant Canvas configuration.

The final local gate passed in 7 seconds: benchmark self-test; Apps Script pure, LMS, and syntax
checks; 162 Node tests; 103 Worker-runtime tests; 2 source-rotation certification tests; 13
cross-boundary import certification tests; TypeScript; oxlint; changed-file formatting; Wrangler
dry-run; and diff hygiene.
