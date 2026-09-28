# Focused backend contract and projection cleanup

Normal planning `get_context` is the authoritative normalized schoolwork interface. Detailed
context is optional forensic escalation: raw provider evidence, exact aliases, direct/inherited
completion state, completion provenance and source details. It never silently overrides planning.
Diagnostics is separate operational health, collectors, integrity, reconciliation, freshness,
outbox and deployment identity. Ordinary questions normally need one planning read; Muse may
read planning plus detailed daily, with diagnostics only for health/coverage/anomalies.

Planning semantics version is `planning_contract_version: "3.0"`. The independent
`factored-college-v1` encoding is unchanged: it still describes lossless college evidence
factoring, not completion semantics. Agent API 1.1.0 adds optional `view: planning | detailed`
to `/agent/context` and Agent MCP `get_context`. Changes polling stays planning-only. OpenAPI
publishes the actual planning/detailed response schemas. Existing acknowledgement/undo
capabilities and read-only OAuth boundaries are unchanged.

| Field | Meaning |
| --- | --- |
| `completion_state` | DONE / NOT_DONE / UNKNOWN; explicit user state outranks provider metadata. |
| `actionability` | ACTIONABLE / COMPLETED / INFORMATIONAL / AMBIGUOUS; emitted explicitly for provider-backed items regardless of selection path. |
| `planning_status` | COMPLETED, ACTION_REQUIRED, AMBIGUOUS, INFORMATIONAL, or reviewed assessment lifecycle TODAY / UPCOMING / HISTORICAL. |
| `selection_mode` | Why a record was included, never an instruction to act. Absent REQUESTED_RANGE remains the compact default. |
| `assessment_kind`, `assessment_basis` | Narrow reviewed classification, currently IN_CLASS / REVIEWED_PROVIDER_CATEGORY; not title or attendance inference. |
| `resolution_basis` | Authority behind the resolved state, e.g. MANUAL_DONE, PROVIDER_SUBMISSION, SOURCE_EVIDENCE, PAST_IN_CLASS_ASSESSMENT. |

`HISTORICAL_ASSESSMENT` normally means informational/non-actionable. A reviewed past in-class
assessment has `planning_status: HISTORICAL`, without asserting attendance or completion.
Explicit reopen or stronger user state blocks that classification. `PAST_DUE_PROVIDER_EVIDENCE`
can remain `AMBIGUOUS`; it means neither completed nor handled. Raw Schoology `completed=1`
and empty `completion_status` are untrusted. Raw provider metadata stays in detailed/storage;
normal planning removes it and preserves normalized state. Manual notes remain opaque text.

The published MCP and Agent descriptions retain model-owned stale-note cleanup: on explicit
user completion, mark the work DONE and clear/rewrite the obsolete reminder, preserve unrelated
useful text, and immediately disclose the successful note change. Agent permissions remain
narrow: Muse cannot perform ordinary note/equivalence writes; use the normal authenticated
write connector when such cleanup is required.

Google convergence previously compared global authority generation to delivered Google
generation. Equivalence writes advance only authority, so 164 versus 156 falsely degraded an
empty outbox after successful note deletion. Required Google generation is now the maximum
of delivered generation and outstanding Google outbox generations. This derives from actual
sink obligations, with no migration, backfill or extra mutation accounting. Any outstanding
obligation (including an older failed delivery after a newer success) still prevents convergence.
The outbox acknowledgement deletes delivered obligations and advances Google state atomically.

Ghost course groups came from compact projection grouping legacy completion references by
blank/stale course names, defaulting them to SCHOOL. Exact aliases now suppress shadow references
already represented by provider, teacher or college completion facts. Remaining references use
existing course metadata or `general_completed_reference`; they cannot manufacture a course.
No ledger, alias, completion or course rows are deleted or rewritten.

The old mechanism was `mcp-worker/src/schedule-context.ts`: `resolveInboxScheduleHint` used capture
or receipt time and `context/school-schedule-2026-2027.json` class periods, decorating inbox entries
with `schedule_hint`. Commit d113d03 already removed its runtime consumers and tests on September 8.
This cleanup removes the orphaned JSON and Markdown guidance, whose only purpose was that inference.
Watch and Chromebook already call the shared capture path and create ACTIVE GENERAL todos with null
section/course, preserving raw text and capture provenance. Different hours never assign a course;
later model/user associations require deliberate exact persisted links. Quick Capture code needs
no redesign or behavioral change. Focused tests exercise both clients at different class hours.

HOME retirement was intentional in ea8fcfb and d67444c. Remote HEAD retained an hourly legacy
refresh, obsolete snapshot operations and an unused SQLITE_MIRROR_URL constant. Local retirement
and the sqlite_manual_apply-only gate are retained; the working empty-note deletion fix is intact.
The remote-only minimum-score guard was deliberately removed in 528a18e; restoring it failed the existing next-week rotation certification, so the tested local selector is retained. Existing manifests
are preserved, with project-specific clasp mappings and a deterministic staging script. HOME is
the only Apps Script requiring a source/deployment update; SCHOOL and Quick Capture are audited.

Do not change Muse's scheduled task automatically. After schema refresh, its minimal instruction
change is: “Read planning get_context as authoritative; optionally read view=detailed for provenance.
Never let raw Schoology completion override normalized state. Selection is not actionability;
HISTORICAL is informational unless explicitly reopened, and past provider evidence may remain
AMBIGUOUS. Leave captures unscoped unless explicitly associated. Use diagnostics only for health,
coverage or anomalies. Keep the existing acknowledgement and undo safeguards.”

Local validation passed: 387 Node tests, 211 Worker tests, 15 Worker certification checks,
2 source-rotation certifications, benchmark self-test, Apps Script pure/LMS/Quick Capture and
syntax checks, TypeScript, oxlint and Wrangler dry-run. No production user-state mutation was
used for these tests.

Deployment exposed a pre-existing gate inconsistency: it rejected the new build-commit label as
an arbitrary binding change. The gate now accepts only a 40-character commit matching explicit
`--expected-commit`; all other binding/secret/runtime checks remain intact. A focused regression
covers missing/mismatched commit, wrong binding type and unrelated configuration changes (28 gate
suite tests passed). HOME push succeeded after the user enabled the Apps Script API account setting.

## Production verification

Worker `11e5bc81-e7c2-4048-add2-aff756249606`, build
`4a429216302b1f92fdc2184816e85e5cfca5319e`, passed the SCHOOL authenticated pre-traffic
gate at 0% and was promoted to 100%. Read-only verification at 2026-09-28 00:27 UTC passed:

- Diagnostics HEALTHY and integrity OK. The independently observed SCHOOL Google-page failure
  recovered; no collector warning was suppressed or reclassified by this change.
- Authority generation 164, Google delivered generation 156, Google required generation 156,
  pending/failed outbox 0, converged true, last success still 2026-09-27T20:05:14.609Z.
  The note deletion was not retried, and the eight Biology repairs were not replayed.
- Exactly five SCHOOL groups plus the existing COLLEGE Psychology group. No blank SCHOOL
  or duplicate Psychology group. Planning contains no provider_metadata; detailed retains it.
- All 50 aliases, 121 legacy completion rows, 53 manual-state rows and five manual-note rows
  were byte-equivalent as parsed rows to the predeployment read. All 14 stored captures remain
  GENERAL with null section/course. No synthetic production capture or completion mutation.
- Planning 3.0, detailed, normal MCP descriptions/output schemas, Agent MCP view schema and
  instructions, Agent REST planning/detailed responses, and OpenAPI 1.1.0 verified live.
  College defaults remain losslessly factored in `factored-college-v1`; verification expands
  that existing encoding before checking per-item normalized fields.
- Read-only live reliability suite PASS, zero failures; 17 tools with 17 output schemas,
  six schema checks, selected projection fact match true, coverage COMPLETE. Detailed retains
  101 current rows, 36 historical rows and three source documents.
- HOME v30 source and manifest match local byte-for-byte; original deployment ID retained.
  Quick Capture v5 source, HTML and manifest match local, and documented URL serves the app.
  SCHOOL remote HEAD matches local; the existing v7 *versioned deployment* still contains older
  retirement code (legacy recovery/mirror notification), though its authenticated read bridge
  passed and production collection is healthy. SCHOOL v7 was left unchanged in this focused
  Worker-finalization step. This is a remaining deployment mismatch, not a healthy-source claim
  that the versioned source is byte-identical. All deployment IDs/URLs remain intact.

Muse's actual 3 PM task was untouched. Refresh its MCP connector/OpenAPI schema before using
optional detailed reads and the clarified contract. Preserve acknowledgement/undo safety.

## Final SCHOOL deployment and Git cleanup pass

Re-read SCHOOL HEAD and verified byte equality with intended local source and manifest.
The v7 diff consists of obsolete cold-recovery/mirror-notification removal, extended legacy
trigger retirement, comments and test-hook formatting; authenticated read behavior is unchanged.
Created immutable SCHOOL version 8 from current HEAD. Updating the existing production deployment
was rejected by Google: “Only users in the same domain as the script owner may deploy this script.”
The authenticated personal account can read and create versions but cannot redeploy this
SCHOOL-owned project. Production remains v7 on its original URL; version 8 is ready for a
same-domain account to deploy. No replacement deployment or settings change was made.

The required remaining command, authenticated as an account in the owner's domain, is:

```sh
clasp -P apps-script/school/.clasp.json redeploy SCHOOL_BRIDGE_DEPLOYMENT_ID_PLACEHOLDER -V 8 -d 'Current read-only SCHOOL bridge; legacy recovery and mirror notification retired'
```
