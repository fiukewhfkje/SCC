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
