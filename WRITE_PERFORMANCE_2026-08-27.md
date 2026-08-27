# SCC Lite write-path performance redesign

## Design

`ManualDone` foreground writes now validate only the six-column header, scan the `item_key` column, read the one matched row needed to preserve optional metadata, and update that physical row. A missing key appends one row. The path never rewrites, clears, or prunes the table and has no explicit `SpreadsheetApp.flush()` call. The response includes the confirmed saved row.

`get_context` now returns `source_ref` on each dated source row. The format is `SCCSRC1|<HOME-or-SCHOOL>|<encoded-section-id>|<YYYY-MM-DD>`. HOME/SCHOOL plus section and date is unambiguous because each complete cache snapshot has one canonical row per section/date; the reference is independent of physical row order. `set_manual_note` resolves that reference, rejects missing or duplicate matches, and changes only the `ManualNote` cell. It appends to existing notes, normalizes a new note to one line, rejects combined notes over 1,000 characters, and treats an exact normalized line retry as a no-op. The response includes the confirmed stored note.

HOME and SCHOOL snapshot replacement preserve `ManualNote` when the same canonical section/date remains after refresh. A real HOME refresh completed successfully after deployment and the existing production note remained available through `get_context`.

## Production benchmark

Measurements use the real OAuth MCP endpoint and production Apps Script web app from New York on 2026-08-27. Samples are small by design. Before completion samples used the old full-table rewrite; after samples use the targeted path. The ManualNote baseline is the observed 72-second, six-or-more-call conversational workflow because no native note tool existed before this change.

| Operation | Before median | After median | Result |
| --- | ---: | ---: | --- |
| `get_context` | 3.23 s (n=3) | 3.25 s (n=5) | unchanged within normal Google variance |
| `mark_done` | 3.03 s (n=3) | 2.29 s (n=3) | 24% faster |
| `unmark_done` | 3.38 s (n=3) | 2.78 s (n=3) | 18% faster |
| `set_manual_note` | no native backend; representative workflow 72 s | 3.36 s (n=3), idempotent retry | one authoritative write tool |

Focused after-stage medians:

| Stage | `mark_done` | `unmark_done` | `set_manual_note` retry |
| --- | ---: | ---: | ---: |
| Worker total | 2.24 s | 2.74 s | 3.30 s |
| Apps Script round trip | 2.24 s | 2.74 s | 3.30 s |
| Apps Script backend | 927 ms | 1.42 s | 1.47 s |
| Spreadsheet open | 297 ms | 270 ms | 265 ms |
| Header check | 107 ms | 157 ms | 102 ms |
| Lookup/read | 97 ms | 107 ms | 826 ms |
| Sheets write | 5 ms | 5 ms | 0 ms (exact retry/no-op) |
| Confirmation | 249 ms | 229 ms | 2 ms |
| Explicit flush | 0 ms | 0 ms | 0 ms |

Each write tool makes exactly one Worker-to-Apps-Script call. The normal ManualNote conversation is now `get_context` followed by `set_manual_note` (two logical tool calls), or only `set_manual_note` when the source reference is already in context. No generic Drive metadata, Sheet search, A1 edit, or second context call is needed for confirmation.

The remaining bottleneck is Google Apps Script web-app startup/network and variable Google Sheets RPC latency, not the physical row mutation. The backend change cannot guarantee a ChatGPT UI duration because model reasoning and tool orchestration are separate. Reducing a six-or-more-call workflow to two calls should remove most of the previous orchestration delay; the measured backend/network portion of those two calls is roughly 6.6 seconds at the observed medians.
