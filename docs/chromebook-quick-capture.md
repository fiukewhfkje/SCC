# Chromebook Quick Capture

Chromebook Quick Capture is a deliberately small raw-text inbox. It does not recognize courses,
assignments, dates, priorities, or completion state.

```text
Chromebook HTML page
  -> google.script.run
  -> HOME Apps Script server function
  -> authenticated Worker POST /inbox/capture (with optional browser captured_at)
  -> inbox_entries in the SCC_SQLITE Durable Object
  -> explicit ChatGPT import_captured_items MCP call
```

## Capture behavior

The existing test deployment, renamed `SCC Chromebook Quick Capture`, serves `QuickCapture.html`
at `https://script.google.com/macros/s/QUICK_CAPTURE_DEPLOYMENT_ID_PLACEHOLDER/exec`. Its canonical
server source is `SCC_Quick_Capture.gs`; the HOME and SCHOOL collector scripts remain unchanged.
Before sending, the page shows the exact text in a confirmation dialog.
It disables repeat submission while a request is pending and keeps the draft, mutation ID, and
browser capture timestamp in tab-scoped `sessionStorage`, so retrying an uncertain request uses
the same idempotency key and original capture time. After
the first successful capture, the access key is saved in browser `localStorage` and prefilled on
later visits; the page falls back to tab storage when persistent storage is unavailable. The
"Forget saved key" button clears both stores, and an access-key rejection clears the saved value
so the page asks for a fresh key. The draft is cleared only after the server returns the accepted
entry ID.

`submitQuickCapture` validates nonblank text up to 5,000 characters and proxies it with
`UrlFetchApp`; the Worker secret never reaches browser JavaScript. The browser sends an ISO
`captured_at` timestamp when the user confirms Save. The Worker preserves the exact raw string,
generates the stable entry UUID and server `created_at`/`received_at`, and stores the client time
only when it passes bounded timestamp validation. Captures live only in the `inbox_entries` table
inside the `SCC_SQLITE` Durable Object; Apps Script does not write them to Sheets or canonical SCC
tables.

## Schedule hints

The shared schedule context is the human-readable
[`context/school-schedule-2026-2027.md`](../context/school-schedule-2026-2027.md), with a checked-in
runtime projection in [`context/school-schedule-2026-2027.json`](../context/school-schedule-2026-2027.json).
On inbox preview/import, SCC Lite may attach a `schedule_hint` based on the capture timestamp or
server receive time in `America/New_York`. This is a weak, contextual signal only: explicit text
wins, lunch/study hall are not treated as strong course evidence, Semester 2's CCP placeholder
is not treated as a real study hall, and no hint is produced where the source has no clock-time
mapping. The hint never creates or chooses a task, course, due date, scope, or work type.

The browser access key is a second, narrowly scoped gate. It is entered by the user and compared
to `SCC_QUICK_CAPTURE_ACCESS_KEY` on the Apps Script server. It is not the Worker secret and grants
no MCP, collector, canonical-write, or administrative capability.

## Explicit import and retention

Captured rows remain `NEW` indefinitely until an explicit inbox action. Previewing with
`get_inbox_entries` never changes them. Schedules, startup, collectors, polling, `get_context`, and
unrelated MCP calls never call the consuming path.

Only when the user explicitly asks ChatGPT to import, process, or clean the capture inbox should
ChatGPT call `import_captured_items`. The call requires a caller-generated `mutation_id` and accepts
a `limit` from 1 to 100 (default 50). One Durable Object transaction:

1. selects the oldest pending rows;
2. marks only those selected stable IDs `APPLIED`;
3. records the exact raw returned batch in the idempotency receipt; and
4. returns `entries`, `imported_count`, and `remaining_count`.

The tool does not interpret notes or create canonical SCC records. A retry with the same
`mutation_id` replays the original batch, including after an uncertain network result. Entries
captured after selection are not part of the ID update and remain pending. A transaction failure
rolls back both selection-side updates and its receipt. Resolved raw rows remain available for the
existing seven-day audit window; bounded cleanup runs only during a later inbox mutation, never a
read.

Import responses include bounded server timings: `timing_ms.sqlite_apply` covers the inbox
selection/update/count work, `timing_ms.sqlite_transaction` covers the full Durable Object
transaction, and `timing_ms.worker_total`/`mcp_handler` cover the Worker-side request path. These
measure SCC Lite execution only; connector, model, and ChatGPT UI wait time is outside those
numbers.

## Configuration and deployment

No secret values belong in Git. Configure:

- Worker secret `SCC_INBOX_CAPTURE_SECRET`.
- HOME Apps Script properties `SCC_QUICK_CAPTURE_URL`, `SCC_QUICK_CAPTURE_SECRET`, and
  `SCC_QUICK_CAPTURE_ACCESS_KEY`.

Deploy `SCC Chromebook Quick Capture` in place, executing as its owner, and retain the existing access
policy that was verified from the school Chromebook. Replace its `Code.gs` with
`SCC_Quick_Capture.gs` and add `QuickCapture.html`; do not create a replacement deployment URL.
Authorize the external-request
scope if Apps Script prompts for it. Then deploy the Worker through the repository's version upload,
zero-traffic SCHOOL bridge gate, and exact-version promotion process documented in
`mcp-worker/README.md`. Confirm that production MCP discovery advertises
`import_captured_items` before using the capture page.

## Tests

Run the full repository gate:

```sh
./verify.sh
```

Focused checks:

```sh
node tests/quick_capture_tests.js
cd mcp-worker
node --experimental-strip-types --test tests/inbox-contract.test.mjs
npx vitest run tests/inbox.worker.test.ts
../benchmark --operation get_inbox_entries
printf '{"mutation_id":"manual_import_123","limit":50}' | ../benchmark --operation import_captured_items --input -
```

For a live sanity check, submit a disposable note through the page, preview without consuming it,
explicitly import it with a unique mutation ID, and confirm it is absent from the next preview.
Then submit a second note and verify replaying the first mutation returns only the first receipt and
does not consume the second. Do not use canonical school data for this check.
