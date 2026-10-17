# Assignment equivalence and Watch capture handoff

Historical record: the native Watch app was retired in October 2026. Its source
and build targets are removed; existing captures and equivalence data are retained.
Use [Muse capture](remote-agents.md#muse-interactive-capture-from-whatsapp) for
the current Watch input path.

## Outcome

The two original Watch captures were recovered, each exactly once under its original
mutation ID, into canonical `capture_todo` / `manual_tasks`. User observed automatic
sync within a couple seconds of opening the updated app. A subsequent fresh capture
also saved promptly and has one canonical task and receipt. It was preserved because
its text did not exactly match the requested disposable test fixture.

Before installation, both original IDs had zero canonical rows, zero mutation
receipts, and zero legacy inbox rows. A read-only copy of the Watch preferences
confirmed both queued records. After the build 8 in-place update, queue bytes were
identical. After synchronization, the local queue contained zero records.
Backend metadata matched original raw text, capture timestamp, timezone and source.
No production captures were recreated, edited or deleted during validation.
Private queue snapshots are in ignored `.repair-backups/watch-capture-20260915/`.

Original IDs:

- `watch_capture_F1C46A55_4CD3_4D64_9853_182E6EBD4EE7`
- `watch_capture_4AC4BFF2_751B_4CE6_BF75_59A2D8031440`

Canonical task IDs are `capture:` followed by the corresponding mutation ID.
Fresh capture ID: `watch_capture_A8804656_9E96_4235_80D9_C13183C3468D`.

## Backend

See `equivalence-linking-2026-09-15.md`. New MCP `link_equivalence` supports exact
canonical, provider, teacher and manual/capture identities independently of DONE.
Existing alias/provenance tables are reused; schema remains 17. Raw ingestion and
source-task hashing are unchanged. No fuzzy matching was added. Planning dedupes
persisted links, preserving representations and source evidence. Structured receipts
require immediate assistant disclosure of each new representation. The external
assistant must obey this contract; the server cannot force its final wording.
Correction preserves direct DONE, removes inherited-only DONE, and dissolves only
the selected group. Repeated correction also preserves direct DONE.

Deployment: Worker version `d79dd38d-7d7b-4675-bfa2-aa17251a52ae`, source commit
`ca664435fbe59dbbde6aabd81bda148539c7c070`. Live verification: PASS, HEALTHY,
integrity true, 17 tools with 17 output schemas, six schema checks, zero reliability
failures. No production equivalence relationships were changed for testing.

## Watch diagnosis and implementation

Confirmed prior defects: cancel/restart could strand overlapping drains; failures
had no timer retry; initialization was the only credential read; DEBUG environment
bootstrap could overwrite a good credential. The exact historical cause of these
two captures cannot be proved retrospectively. Networking and locked-Keychain
conditions remain possible contributors. The user's original observation was no
apparent initial send, not a known long upload followed by a failed retry.

One coalescing worker now owns the drain. Save/start immediately initiate delivery;
activation and connectivity cannot cancel the initial attempt or active upload.
Failures retain exact queued data and IDs and schedule 5/10/20/40/80/160/300-second
backoff, capped at 300; missing/rejected credentials use 300 seconds. Lifecycle and
new-capture triggers can expedite retries. Keychain is reread each pass and preserves
missing/unavailable/rejected distinctions without changing accessibility or identity.
URLSession waits for connectivity with bounded request/resource timeouts.

Diagnostics: bounded 40-event memory history and system debug logging of enqueue,
initial upload dispatch, trigger, mutation ID, attempt, destination, credential
availability, queue counts, HTTP status and failure/ack category. No text or secrets
are logged. Dispatch is not proof of Worker receipt; canonical receipts establish
commit. OS suspension still limits background execution; activation/relaunch resumes.
No iPhone relay or complication redesign was introduced.

User-requested status refinement: retain syncing/synced wording, reset successful
status to Ready after 10 seconds, and prevent stale timers from overwriting newer
capture or error state. Build 9 carries this refinement; build 8 established physical
recovery. Bundle ID, queue key, Keychain service/account and queue layout remain
unchanged. Version stays 1.0.

## Validation

- 337 Node tests; 180 Worker tests passed after final backend correction.
- Certification: 15 Worker + 2 source-rotation tests passed.
- Full `verify.sh` passed before the final narrowly scoped correction; final backend
  tests and TypeScript checks passed afterward.
- 24 native macOS Swift tests execute the actual Watch delivery sources, using
  injected stores, virtual timers, controlled uploaders and URLProtocol, without
  simulator or GUI. Includes initial dispatch, overlaps, second capture, timed retry,
  cap, relaunch, Unicode/multiline, request fields, legacy/canonical/malformed ack,
  timeout/network/DNS/400/401/403/500, lost ack, credentials and status timer.
- Backend modern capture tests cover invalid timezone, size limit, stable retry,
  preserved metadata and one task after lost acknowledgement.
- WatchOS app and test target compile; signed build validates and build 8 was installed
  through CLI in place. The initial install timed out; retry after user restored
  connectivity succeeded.
- Production integrity and exact-ID capture verification used read-only MCP queries.
- Existing warnings: WKExtension deprecation, Xcode manual target ordering/signed
  stripping, SDK sourcemaps, and one lint warning in measure-mcp-interface.mjs.

No simulator or GUI was used for testing. Apple's new `devicectl list devices`
automatically installed its required tooling and enumerated shutdown simulator
entries while listing the physical Watch; no simulator device was booted or used.

## Deferred / limits

Complication work, general UI redesign, source identity redesign, fuzzy matching,
WatchConnectivity and broad cleanup remain deferred. Optional teacher resolver was
not added. Physical status-timer observation remains useful; automated tests cover
its behavior. Tests do not prove arbitrary watchOS background delivery guarantees.

## Exact changed files

- `.gitignore`
- `docs/equivalence-linking-2026-09-15.md`
- `mcp-worker/src/fast-context.ts`
- `mcp-worker/src/index.ts`
- `mcp-worker/src/manual-done.ts`
- `mcp-worker/src/mcp-contract.ts`
- `mcp-worker/src/phase4-shadow.ts`
- `mcp-worker/src/planning-context.ts`
- `mcp-worker/src/scc-sqlite.ts`
- `mcp-worker/tests/inbox.worker.test.ts`
- `mcp-worker/tests/link-equivalence.worker.test.ts`
- `mcp-worker/tests/manual-done.test.mjs`
- `mcp-worker/tests/mcp-schema.test.mjs`
- `watch-app/Package.swift`
- `watch-app/README.md`
- `watch-app/SCCCaptureWatch.xcodeproj/project.pbxproj`
- `watch-app/SCCCaptureWatch/CaptureAPIClient.swift`
- `watch-app/SCCCaptureWatch/CaptureCredentialStore.swift`
- `watch-app/SCCCaptureWatch/CaptureModels.swift`
- `watch-app/SCCCaptureWatch/CaptureViewModel.swift`
- `watch-app/SCCCaptureWatch/ContentView.swift`
- `watch-app/SCCCaptureWatchTests/CaptureQueueTests.swift`
- `watch-app/SCCCaptureWatchTests/CaptureViewModelTests.swift`
- `docs/capture-equivalence-handoff-2026-09-15.md`

## Final installation and Git status

Build 9 installed successfully in place through `devicectl`; no uninstall/reset.
The user confirmed build 8 automatically recovered both pending captures and a fresh
capture saved at normal speed. Build 9 changes only the requested Ready-status timer
and associated tests relative to that verified Watch behavior.

Implementation commits, pushed to `origin/main`:

- `6022cbf`: link-only equivalence, manual identities, disclosure and planning tests.
- `73b0899`: Watch delivery/retry/credential recovery and regression suite.
- `c77ec42`: build 8 metadata.
- `ca66443`: repeated correction safety and teacher-title disclosure.
- `ce77cbf`: 10-second Ready timer, tests, build 9 and this handoff.

The Worker remains deployed from `ca66443`; later commits affect Watch/docs only.
