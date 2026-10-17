# SCC Lite endgame architecture audit — 2026-09-08

Historical audit: the native Watch app and backend dictation service were retired
in October 2026. Current Watch capture uses [Muse](remote-agents.md#muse-interactive-capture-from-whatsapp).
The shared Chromebook capture route and historical capture data remain supported.

## Implemented architecture

Canonical SCHOOL WorkItems now project their ManualState into planning, including event-backed Stats Book HW, Outlines, and Progress Check. The production Worker assembly forwards this state from SQLite. Status-only writes preserve existing optional overrides. Exact provider assignment_id links and retained canonical evidence unify assignment/event completion; existing legacy completion transitions also project across the provider keys of an already-canonical WorkItem. No importer reconstruction, English classifier, or fuzzy completion matching was added. The most recent explicit user transition governs compatibility between the legacy ledger and canonical overrides.

Use `set_work_status` whenever planning returns a canonical work_id. Source fragments without a canonical WorkItem retain the compatibility mark/undo tools. Partial teacher rows retain individual completion effects, and multi-action rows are never given a misleading whole-row completion ID. Provider refresh does not overwrite ManualState. New completion writes use a versioned internal route so old Durable Objects reject unsupported writes before mutation.

Trusted captures create ACTIVE GENERAL todos directly. Watch and Chromebook use `/capture`, stable client IDs, exact raw text, and explicit provenance. Ordinary task versions and ACTIVE/DONE/DELETED lifecycle are reused. Full raw text survives the 500-character display-title limit. Capture IDs remain unique after receipt expiry and deletion. Old queued Watch payloads preserve their original source/timezone behavior. The old URL delegates to direct creation with an old-client acknowledgement; it is not a staging system.

Schema 15 migrates only NEW legacy captures exactly once. Production inspection immediately before rollout found zero NEW, seven APPLIED, and six DISMISSED. Those 13 records are retained as provenance/deduplication history. Staging MCP tools, staging mutations, cleanup, Worker wrappers, and schedule-hint implementation were removed. Historical schema migrations remain necessary to upgrade existing installations.

Completed assignments/events leave actionable branches and retain compact recent/relevant completion references. Source/history, canonical evidence, completion ledgers, and LKG data are not deleted. Unfinished SCHOOL work survives provider cache rotation; overdue/undated college work remains visible in current planning while existing future-assessment windows and nearest-upcoming behavior are preserved. This is logical projection compaction, with no archive service or periodic rewrite.

## Interface and audit findings

All 16 current tools have output schemas. The three staging tools were removed. tools/list is 83,452 UTF-8 bytes versus 92,897 before (10.2% smaller). Exact-name lexical discovery now matches only the named tool for all 16 tools. Before, get_context and query_database_readonly each matched two descriptions; the reported larger ChatGPT ranking effect was not reproducible through the available tools. This measurement is a local lexical proxy, not a claim about ChatGPT's discovery ranking/cache.

The live baseline already exposed view/include_history and linked identity arguments. Their absence in a different ChatGPT session was not reproduced. The public contract remains explicit; redundant planning detail_access prose was removed. Normal mutation results omit operational budget/mirror/timing payloads while retaining entity versions, idempotency and mutation receipts. Same-result local measurements showed ordinary mutations shrinking roughly 45–58%, depending on operation.

Teacher structure is compacted only where normalized ordered cells exactly reconstruct the displayed text. Duplicate/unnamed/numeric headers, links, and nonredundant content remain. Unknown/null provider flags remain distinct from normal defaults. Explicit timestamp instants render in America/New_York with the correct offset; timezone-less source values preserve their clock with UNKNOWN timezone rather than inventing an instant.

Provider event IDs differ from assignment IDs. Actual authenticated read-only Schoology inspection found assignment_id on assignment-type events; the collector had omitted that field. The collector now retains it without another network request. See [Schoology Event API](https://developers.schoology.com/api-documentation/rest-api-v1/event/).

## Validation and production checkpoint

The final repository gate passes 251 Node tests, 129 Worker tests, 13 import/parsing certification cases, two rotation certification cases, TypeScript, lint (one existing measurement-script naming warning), and Wrangler dry-run. Watch app and test targets compile successfully for watchOS; this does not claim physical-device test execution or installation.

Focused tests cover all three Stats event cases, refresh/re-ingest, exact counterpart completion, cache rotation, replay, undo, unrelated work, status override preservation, production response assembly, retained legacy completion, direct capture lifecycle/version conflicts, exact raw provenance, delayed retries after receipt removal, migration replay, and older unfinished college work. The requested large semantic/model reliability campaign has not been started.

Production qualification uses authenticated SDK tools/list and structured schema validation for planning, detailed/history, diagnostics, and integrity. Rollouts use the repository's zero-traffic candidate SCHOOL authentication/source-access gate, followed by promotion of that exact version. Cloudflare [version overrides](https://developers.cloudflare.com/workers/versions-and-deployments/version-overrides/) are used to pin candidate probes. A candidate may still read the prior Durable Object implementation, so final schema and canonical work projection are checked after promotion.

The expanded unfinished-work requirement increases planning payload versus the original narrow window: the first schema-15 live sample was 76,260 bytes (three samples: 185–285 ms; median 230 ms), versus the original 33,766-byte baseline sample. The old candidate's ~28.9 KB response was from the old Durable Object and is not the final architecture's payload. Most added bytes were 102 retained college work records (~44.5 KB). Hiding these merely to claim a size reduction would violate the unfinished-work requirement. Detailed/history was 588,870 bytes because it preserves full canonical work/evidence alongside provider/source detail. These are small samples, not an isolated latency benchmark.

The live read remained 16 SQL queries, ~3,000 rows read, 1,180 returned, zero writes. The database has 259 WorkItems; no academic source/history purge was performed. Diagnostics and integrity were healthy on the initial promoted version.

## Remaining external qualification

The user is updating the SCHOOL-account SCC Chromebook Quick Capture project manually and explicitly requested no further computer use. The Apps Script deployment must publish the changed Code.gs and QuickCapture.html in place after the Worker is live. A disposable capture should then be confirmed in ordinary planning and deleted through the ordinary todo lifecycle. The updated Watch build still needs installation on the physical Watch. These external checks remain pending; they are not claimed complete.

## Final Worker result

Production version `c037aa3f-36ff-4c32-9d70-ac53b181e229` is deployed at 100% after its own successful pre-traffic gate. Authenticated live qualification confirms schema 15, all 16 tool schemas, HEALTHY diagnostics, and clean integrity. A real canonical Stats WorkItem already effectively DONE was persisted DONE, replayed, reopened, verified actionable, and restored DONE; its final completion state is unchanged. This adds the canonical override for that previously legacy-completed work.

Final sampled planning size is 76,419 bytes with latencies 167, 242, and 273 ms (median 242 ms); detailed/history is 593,903 bytes / 323 ms. Source changes and the retained canonical completion receipt mean these are live qualification samples, not an isolated before/after performance experiment. Worker version identity is proven; the runtime Git-commit metadata field is unavailable. The repository commit is recorded separately in the task handoff.

The backend architecture is ready for the separate semantic reliability campaign once the manual Apps Script deployment and physical-client checks finish. No claim is made that the external capture clients have completed end-to-end qualification yet.
