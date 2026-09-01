# Source-structure production adoption and soak

## Release scope

This release preserves literal teacher-source structure in canonical SQLite alongside
the existing normalized text. It does not add semantic homework classification, mutate
manual tasks, change collector ownership, begin Phase 8B, or merge the feature branch to
`main`.

The validated code commit before the auth guard was
`5dd3b767f76876e1ccac5263cf4671b4a827a181`. Apps Script web-app version 6 and Worker
source-structure version `85fc6801-708b-42f8-8d5a-fca90f0909a6` adopted that code.

## Production adoption

The first candidate Worker version, `45f237c5-4558-40da-b8ba-88aed19990ae`, had the
expected secret binding name but could not authenticate to the SCHOOL bridge. Natural
20:30 and 20:40 EDT collections reported `bridge_authentication_failed`; incomplete
collection semantics preserved the last-known-good SCHOOL canonical rows and did not
create corrupt `source_context` data. Reverting Apps Script alone did not restore auth.
Rolling the Worker back to version `4bfdff9c-79f4-424c-9822-81b0f0573376` restored a
healthy natural SCHOOL collection at 21:00, isolating the incident to candidate-version
binding state rather than request-source code or Apps Script version.

The candidate was then rebuilt with the required secret binding supplied through the
secure deployment channel. Corrected Worker version
`85fc6801-708b-42f8-8d5a-fca90f0909a6` was deployed at 21:03 EDT, and the natural 21:10
slot completed successfully. Apps Script version 6 was reactivated. The 21:20 collection
performed its bounded bridge-metadata adoption, and the 21:30:49 EDT collection converged
to `UNCHANGED` for SCHOOL and every HOME source with overall `HEALTHY` status and no
warnings or errors.

The final schema was version 9. Canonical `source_context` remained 434 rows, with 142
structured rows: 81 `TABLE_ROW`, 61 `CALENDAR_CELL`, 0 `SOURCE_ITEMS`, and 292 empty
structures. History increased from 301 to 443 rows, exactly the 142 bounded
pre-structure snapshots; historical rows were not backfilled. A bounded context read
returned 42 source rows, 37 with structure and 5 without, with no unavailable structures
or upstream errors. Integrity reported no malformed current/history structure, unresolved
reconciliation, or duplicate candidates. Manual tasks remained two total (one active,
one deleted). No forced collector or manual-task mutation was used.

## Permanent SCHOOL pre-traffic gate

The incident showed that source-level request tests and a matching secret binding name do
not prove a newly uploaded Worker version has usable secret state. Future releases must:

1. upload a version without shifting production traffic;
2. run focused SCHOOL auth regression tests;
3. run `npm run deploy:pretraffic-school-guard -- --candidate <candidate> --current <current>`;
4. promote only after the command prints its fixed PASS message.

The gate compares the current and candidate binding/config metadata, requires the SCHOOL
secret binding and all critical existing bindings, attaches the candidate at 0% with the
current version at 100%, and makes an OAuth-protected version-override request to the
candidate. The candidate must identify itself through `CF_VERSION_METADATA` and complete
the narrow authenticated Apps Script `probe_auth` action. That action reads no teacher
data and performs no writes.

Failure to prove candidate SCHOOL authentication exits nonzero and leaves the deployment
at 100% current / 0% candidate. Secret values are not read back, compared, printed,
logged, placed in diagnostics, persisted, or returned in errors; only binding metadata
and fixed result codes are examined.

## Guard deployment certification

Guard implementation commit `63312324759949020093914854b33c4b5f2e9088` was deployed
to Apps Script web-app version 7 without changing its deployment ID, execute-as identity,
or `Anyone` access setting. Worker candidate
`fe013b32-4d21-425f-ae49-132935b1b475` was uploaded with existing secrets preserved and
the SCHOOL binding supplied through a temporary mode-0600 file that was removed
immediately after upload.

The permanent gate first attached that candidate at 0% while keeping
`85fc6801-708b-42f8-8d5a-fca90f0909a6` at 100%. Its live version-override request reached
the exact candidate, and the candidate successfully authenticated to Apps Script version 7. Only after the fixed PASS result was Worker candidate
`fe013b32-4d21-425f-ae49-132935b1b475` promoted to 100% at 21:58:25 EDT.

Immediate read-only diagnostics and integrity were healthy with no warnings or errors,
zero malformed current/history structure rows, 443 history rows, and unchanged manual
task counts. The next ordinary scheduler slot completed at 22:00:56 EDT: SCHOOL was
`HEALTHY` and `UNCHANGED`, with successful authentication, no error, and its next natural
eligibility at 22:10:56 EDT. No forced refresh, synthetic task, or production-data
mutation was used for this certification.

## Undated source-document extension procedure

Schema version 10 additively introduces `source_document_context` and
`source_document_context_history`. These tables preserve non-empty undated Google Doc
paragraphs/list items outside tables as one ordered `PARAGRAPHS` record per source. They
retain source, course/section, title, normalized text, and deterministic structure without
inventing a date or backend category. Existing `source_context` and its history remain the
dated path; no historical undated records are fabricated during migration.

HOME Google Docs API extraction and SCHOOL raw Apps Script bridge extraction feed the
same Worker classifier. Explicitly dated prose remains dated and is not duplicated into
the source-level record. Identical collection updates only freshness/collector state and
causes zero semantic application writes; a real paragraph change/removal archives the
prior source-level fingerprint and applies a bounded current-record transition.

`get_context` reads the new branch only from canonical SQLite, labels records
`context_scope: SOURCE`, and bounds the active result. It performs no synchronous Google,
Apps Script, Schoology, or Blackboard call. Malformed current/history paragraph structure
is reported by integrity; current text remains readable with `structure: null` rather than
crashing the request.

For this extension and every later Worker release, the deployment procedure remains:
upload with all existing bindings/secrets preserved, attach the candidate at 0%, run the
permanent SCHOOL pre-traffic gate against the exact candidate, and shift no traffic unless
the gate proves version identity and the no-data `probe_auth` exchange. Then promote the
same version and observe at least one natural scheduler cycle before final read-only
diagnostics/integrity certification. The secret value is never read back, compared,
printed, logged, persisted, or returned.

## Schema v10 rollout certification

Feature commit `942ba71d3cc7ed047c3efc4867a21441bc289b67` was uploaded as Worker
version `c837460c-011b-4ffd-83ea-7682e39bf83a`. Apps Script source and the
existing version 7 deployment were unchanged. Before upload, the previously exposed SCHOOL
bridge shared secret was treated as compromised and replaced with one new 256-bit value on
exactly the existing `BRIDGE_SECRET` Script Property and `SCHOOL_BRIDGE_SECRET` Worker
binding. No other property, secret, binding, provider credential, configuration, or
deployment identity changed. Temporary credential material was mode `0600`, deleted after
promotion, and never emitted by application/deployment diagnostics or responses.

The candidate preserved the complete 19-binding name/type set from production. The
permanent pre-traffic gate attached it at 0%, proved its exact version ID and authenticated
the no-data `probe_auth`, then returned PASS. Only that tested version was promoted to 100%
at 2026-08-31 23:51:37 UTC.

The natural 2026-09-01 00:00 UTC scheduler cycle completed successfully. SCHOOL, all HOME
sources, Schoology, and Blackboard were healthy; Canvas remained intentionally dormant.
The first promoted collection created three truthful active source-document records (two
HOME, one SCHOOL), all `PARAGRAPHS`, with zero source-document history rows and zero
malformed current/history structures. Existing dated current/history counts remained
434/443. A bounded `get_context` returned all three records as current, undated
`context_scope: SOURCE` evidence with no synchronous provider calls or upstream errors.
Final diagnostics were HEALTHY with `action_required: false`; integrity, ManualTask,
reconciliation, outbox, read-path isolation, and write-amplification checks were healthy.
