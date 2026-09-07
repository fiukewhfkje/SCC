# Calc collection 403 incident and recovery — 2026-09-07

## Outcome

Cloudflare again owns SCHOOL scheduling. The production path is:

```text
Cloudflare scheduled event
→ secret-authenticated public endpoint on the same Worker
→ Worker fetch event
→ Apps Script Version 7 /exec
→ doPost(collect_source)
→ native DocumentApp.openById(current Calc Doc)
→ canonical SQLite ingestion
```

The self-relay is necessary because Google returns an HTML 403 for the initial
`script.google.com` request when it originates directly in this Worker's scheduled-event
context, but accepts the same authenticated bridge actions from its fetch-event context.
The relay changes only the Cloudflare execution context; it does not weaken Apps Script access,
publish the Google Doc, add OAuth, or create a second ingestion path.

## Root cause and regression boundary

The immediate SCC regression was loss of the authenticated Worker self-relay. Commit
`0d36078db822975a324b8a9772d49e536a436aa6` had introduced `/internal/school-refresh` and
`SCHOOL_BRIDGE_RELAY_URL` specifically so Cron entered a Worker fetch event before calling Apps
Script. Phase 8A commit `ea8fcfbb9ad03158be9b3db297ab013c8e80a283` retired that legacy relay along with old storage
paths. A later collector implementation again called Apps Script directly from `scheduled()`
without restoring the execution-context relay.

Worker v151 was correlated with the first observed failure but did not cause it through a bridge
code, URL, secret, binding, request-shape, or deployment change. The v150→v151 relevant diff was
empty; v151 contained only Apple Watch capture and schedule-hint work. The Apps Script deployment
ID, Worker bridge URL, secret binding type, Durable Object bindings, placement, POST body, and
redirect behavior were unchanged. The last successful scheduled `doPost` was
2026-09-05T14:20:03Z; v151 was promoted at approximately 14:26:57Z, and no 14:30 Apps Script
execution appeared.

Google's undisclosed edge rule that distinguishes these Cloudflare execution contexts is not
observable from either platform. What is proven is the failing boundary: Google rejects the
initial scheduled-event request before Apps Script, while the fetch-event request succeeds.

## Controlled matrix

All four cases used the same production Apps Script deployment ID
`SCHOOL_BRIDGE_DEPLOYMENT_ID_PLACEHOLDER`, the same
shared secret binding, and the same request helper/contract.

| Case | Runtime/action | Result | Redirect and execution evidence |
| --- | --- | --- | --- |
| A | Worker fetch → `probe_auth` | 200, `SCHOOL_BRIDGE_AUTHENTICATED` | Successful ContentService path redirected to `script.googleusercontent.com`; `doPost` completed. |
| B | Worker fetch → real Calc `collect_source` | 200, `SCHOOL_BRIDGE_SOURCE_ACCESSIBLE` for `legacy-source:SCHOOL:1000000003` | Successful ContentService redirect chain; native source read completed; no source content was returned by the diagnostic endpoint. |
| C | Worker scheduled event → `probe_auth` | Initial 403 HTML on `script.google.com`, repeated three bounded attempts | No Location header, no redirect, no Apps Script execution. Correlation ID `ea401943-80bb-4c49-8e6e-44eda4d9f5a9`. |
| D | Worker scheduled event → real Calc `collect_source` | Initial 403 HTML on `script.google.com`, repeated three bounded attempts | No Location header, no redirect, no Apps Script execution. Correlation ID `f03ff8eb-607d-4abe-9611-01d5ad2622f7`. |

Cases C and D ran from the real 2026-09-07T16:00:56Z Cron event. Their equal result rules out
the action/body as the discriminator. Because both stopped at the initial host and produced no
execution row, the incident occurs **before `doPost`**. Redirects are part of the successful
ContentService response path, not the failing path.

## Apps Script deployment evidence

The production project is `SCC Bridge V2`
(`SCHOOL_BRIDGE_SCRIPT_ID_PLACEHOLDER`). Its active web app is Version 7,
deployed 2026-08-31 at 17:54 local time with the same deployment ID called by the Worker. It
executes as `student@school.example` and web-app access is `Anyone`.

That deployment successfully handled both normal Worker probes and the recovered scheduled
path, so neither a stale deployment URL nor a deployment-wide Workspace access restriction
explains the 403. The district's separate `access_not_configured` rejection of a new third-party
OAuth client remains unrelated. The experimental Apps Script→Docs REST 401 is also unrelated;
production uses the working native `DocumentApp.openById()` reader.

The temporary Apps Script time trigger existed but never dispatched. It was not used to prove
the recovery and is retired after Cloudflare scheduling was proven.

## Fix and production proof

Worker commit `5d4c3c8` restores the relay narrowly around the current
canonical collector:

- Cron first POSTs to `/internal/school-collector-relay` with the existing bridge secret.
- The endpoint uses constant-time Bearer validation and runs only `SCHOOL_GOOGLE_BRIDGE`.
- Apps Script remains the native, read-only school-account source reader.
- Other providers continue after an isolated SCHOOL failure.
- The exact-version pretraffic gate now requires the fixed relay URL and proves both bridge auth
  and real configured source access before promotion.

Candidate Worker version `2aec59ec-0775-469d-bf85-dbf24b5b7551` passed the gate at 0% and was
promoted to 100%. The real 2026-09-07T16:20:36Z scheduled event then produced:

- authenticated `/internal/school-collector-relay` POST, HTTP 200;
- Apps Script Version 7 `doPost`, started 12:20:57 PM ET, completed in 0.918 seconds;
- Calc source `legacy-source:SCHOOL:1000000003` healthy and unchanged;
- `last_attempt_at` and `last_success_at` `2026-09-07T16:20:56.898Z`;
- zero semantic changes and zero canonical application writes (three health/accounting SQL rows,
  within the qualified unchanged envelope).

A post-run `get_context` call succeeded without partial output in 199 ms, using SQLite only.
`check_integrity` returned `ok=true`, zero duplicate candidates, zero duplicate work/evidence IDs,
zero orphaned evidence/manual state, zero unresolved reconciliation, and valid current/history
source structure. `diagnose_system` returned `HEALTHY`; the SCHOOL collector was fresh,
`UNCHANGED`, and had no last error. Last-known-good and fail-closed ingestion semantics were not
altered.

The final runtime/test commit was uploaded from pushed `main`, passed the same exact-version
auth/source gate at 0%, and replaced the proof candidate at 100% traffic. Cloudflare deployment
status is the authority for the current version UUID; version UUIDs are not pinned in this report.

## Validation

Repository verification passed:

- 193 Node tests;
- 120 Workers runtime tests across 15 files;
- 15 import/parsing and source-rotation certification checks;
- TypeScript type checking;
- Apps Script pure/syntax checks;
- Wrangler dry-run and exact-candidate configuration gate.

The initial scheduled-context diagnostic candidate was rolled back after it proved the failure.
No experimental redirect/retry implementation remains in the final code.
