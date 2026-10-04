# Repository audit — October 4, 2026

This audit found and fixed a Quick Capture draft-loss path, a collector duplicate
validation gap, and brittle provider backoff parsing. It also consolidated test
setup and verification commands, hardened certification result parsing, added
repository/Watch CI, and refreshed
compatible locked dependencies. The baseline and the combined changes pass the
complete local verifier. Published dependency advisories went from nine entries
to zero.

The audit started from GitHub `main` at
`2af42f92528297cb6b85ac2ec33b4603b7436589`.
Each change was prepared on an independent branch. A separate local integration
branch combined all four to check merge compatibility and behavior together.
The exact baseline SHA is also recorded by the PR bases; use that Git history
when reproducing the comparison.

**Scope and approach**

The goal was useful, reviewable improvements with limited behavior changes.
Review covered selected paths across the repository, backed by its existing
tests. It was not an exhaustive security review or a proof that every source
line is correct.

| Area | Reviewed paths and checks |
| --- | --- |
| Quick Capture | Browser review/submission state, draft and retry persistence, acknowledgement handling, Apps Script proxy validation, existing frontend/server fixtures |
| Worker collectors | Item ordering/identity, semantic fingerprints, Google/Schoology/Blackboard response parsing, streaming bounds, error health, conditional collection and retry scheduling |
| Worker boundaries | Selected authentication/cursor handling, canonical registry transport, read-only SQL validation, diagnostic redaction, assessment/date selection and write-budget behavior |
| Persistence and planning | Existing migration, ingestion, idempotency, completion/equivalence, last-known-good preservation, planning projection and certification regressions |
| Apps Script | Canonical source staging, three root fixture suites, three syntax checks, repeated VM/date setup |
| Watch | Shared queue/upload/retry code, acknowledgement rules, platform requirements, widget contract and test entrypoints |
| Maintenance | Test discovery, duplicated HTTP mocks and Vitest configuration, verifier coverage, dependency lockfile and published npm advisories |

Existing historical audit/release documents were treated as context, then checked
against the current tree and executable tests. Their earlier test counts were
not reused as current results. No production data was used as a test fixture.

**Finding: Escape could expose an in-flight capture draft**

[PR #3](https://github.com/fiukewhfkje/SCC-Lite/pull/3) changes
`QuickCapture.html` and its existing frontend regression suite.

The Save button disables the dialog's buttons, but a native HTML dialog can
still be dismissed with Escape. That exposed the underlying draft during an
upload. A user could edit it, then have the success callback clear that newer
text. The fix prevents the dialog's cancel event only while `pending` is true.
The ordinary success/failure callbacks still close the dialog.

The regression models the browser's cancelable event and default close action.
It failed against the baseline. It now verifies that Escape dismisses an unsent
review without changing its draft, cannot dismiss a pending upload, and works
again after failure. Existing acknowledgement, retry timestamp, exact-text,
duplicate-click and credential behavior remains covered.

This is a narrow browser state fix. It does not change the capture API,
idempotency keys, stored draft format, or canonical task creation. Physical
Chromebook/browser acceptance was not performed in this Linux environment.

**Finding: source ordering could hide duplicate collector IDs**

[PR #4](https://github.com/fiukewhfkje/SCC-Lite/pull/4) hardens collector result
validation and provider backoff handling.

Collector normalization sorts by numeric source position when present. Its
duplicate check only compared neighboring identifiers. A list such as
`duplicate@[0], middle@[1], duplicate@[2]` therefore passed, even though those
two observations shared one persistence identity. Conflicting data could reach
ingestion instead of failing validation.

Normalization now tracks every seen identifier in a Set while retaining the
existing sort. Valid result ordering and fingerprint inputs stay the same;
duplicate IDs receive the existing `duplicate_collector_item_id` error. The
new regression failed on the baseline and passes for all six permutations of
the three-item example. A separate regression retains rejection for legacy
items without source positions.

The additional Set uses memory proportional to the existing bounded item list.
No schema, identity format, or migration changed.

**Finding: three provider backoff parsers diverged from the shared policy**

Google, Schoology and Blackboard each had a numeric-only `Retry-After` parser,
even though a shared helper already supported HTTP dates. Valid date headers
lost their delay. Extremely long numeric values became Infinity; smaller but
still oversized values could also make the scheduler's timestamp invalid.

All three providers now use `retryAfterSeconds`. Numeric values must be safe
integers and produce a representable JavaScript deadline. Invalid values return
null, preserving the existing fallback. HTTP dates use the shared handling,
including zero delay for a date already in the past.

New fixed-clock tests cover the helper and the actual Google, Schoology and
Blackboard collector entrypoints. They verify a 17-second HTTP date delay and
oversized-header rejection while keeping the result incomplete, THROTTLED, and
not disappeared. The helper also tests a finite numeric overflow and whitespace
around a normal delay. These regressions failed against the baseline parsers.

Provider scheduling can now honor a valid HTTP date where it previously used
the fallback schedule. Real providers were not contacted for this validation.

**Test consolidation and verification coverage**

The test infrastructure PR contains this report and the
[local testing guide](testing.md). It consolidates setup rather than removing
regressions:

- Six Node suites share `tests/helpers/http.mjs` instead of copying JSON
  response constructors. Their individual fetch expectations remain in place.
- All three root Apps Script suites use `tests/helpers/apps-script.cjs` to load
  canonical source into fresh VM contexts. The two date formatter copies become
  one helper. Service mocks, UUID behavior, storage and cryptographic fixtures
  remain explicit in each suite.
- Regular and certification Worker suites use `vitest.shared.ts`, retaining
  their original include patterns and `remoteBindings: false` setting.
- `npm run test:node` and `npm run test:worker` expose focused checks; `npm test`
  still runs both and stops if the first fails.
- `verify.sh` discovers all `tests/*_tests.js` suites through Node's runner,
  adds the portable Watch widget guard, and runs native Watch tests on macOS.
  Other platforms print the required macOS command.
- The `Verify` GitHub workflow runs the complete verifier on Linux plus native
  Watch delivery tests on macOS. Actions are pinned to retrieved commit SHAs,
  and jobs use read-only repository permissions without production credentials.
- Watch recovery and relaunch regressions wait for acknowledgement processing
  and queue drain completion before checking persistence. Their assertions and
  the application delivery code remain unchanged.

All pre-existing Node test titles and assertion-method sequences were compared
before and after the consolidation and are identical. The consolidation-only
branch initially passed 437 Node and 227 Worker tests. Frozen fixture files and the
15 Worker + 2 source-rotation certification gate were not changed. The final
444 Node count comes from five collector and two certification-runner regression cases, not from
renaming existing tests or counting helpers as tests.

The setup changes remove repeated boilerplate. Test files remain grouped by
behavior and runtime; merging them into one large file would make failures
harder to isolate. Historical fixture campaigns retain their own assertions.

**Finding: colored CI output falsely failed the certification wrapper**

The first GitHub run exposed an existing runner defect that did not appear in
the uncolored local baseline. All 15 Worker certification tests passed, but
ANSI control sequences interrupted the console-text regex, so the wrapper
reported FAIL. The actual source-rotation tests also passed.

The wrapper now checks a temporary Vitest JSON report for successful execution,
exactly 15 total/passed tests, and zero failed/pending tests. It independently
requires a zero runner exit. Source rotation uses explicit TAP output and its
exact two-test/pass/zero-failure summary. Reports are created in a fresh
temporary directory and removed when the runner exits. `npx --no-install`
prevents a missing local runner from downloading a substitute.

Two end-to-end runner regressions simulate colored Vitest display output and
check that structured success passes, while fewer cases, skipped/failed cases,
invalid JSON, and a nonzero runner exit still fail. The real source-rotation
fixtures execute in those tests. Actual Worker certification also passes with
`FORCE_COLOR=1`. The 15+2 release requirement was preserved; no assertions or
frozen cases were relaxed to obtain a green run.

**Finding: a Watch fixture observed dispatch before acknowledgement cleanup**

After the certification fix, Linux CI passed. A second macOS run failed the
existing temporary-credential recovery test intermittently: the fake uploader
had recorded the capture, but the model had not yet resumed from its await to
remove the acknowledged queue item. The test asserted queue emptiness at that
intermediate point.

The recovery test and the relaunch test with the same wait pattern now require
the upload to be recorded, zero pending captures, and `isSyncing == false`.
That observes the completed drain already used by neighboring delivery tests.
Every existing Swift assertion and test remains in place. No Watch application,
persistence, credential, timer, or retry behavior was changed.

**Dependency advisories and compatible updates**

[PR #5](https://github.com/fiukewhfkje/SCC-Lite/pull/5) refreshes only the lockfile
within the existing manifest ranges. The initial npm audit reported nine
advisory entries: six high, three moderate, zero critical. Those entries include
parent packages affected through transitive dependencies; they are not nine
independently demonstrated application exploits.

| Resolution | Before | After |
| --- | --- | --- |
| Wrangler | 4.127.0 | 4.147.0 |
| Cloudflare Vitest plugin | 1.1.1 | 1.3.6 |
| fast-uri | 3.1.5 | 3.1.8 |
| hono | 4.13.3 | 4.13.13 |
| ip-address | 10.5.0 | 10.7.3 |
| qs | 6.15.3 | 6.16.0 |
| sharp | 0.35.2 | 0.35.4 |
| undici | 7.29.0 | 7.29.1 |

The matching Cloudflare runtime, Workers types, platform binaries and libvips
resolutions update with their parents. The locked graph still has 427 package
entries; no package identities were added or removed. The manifest, exact MCP
SDK/server pins, and original libc/platform selectors remain intact. The
lockfile keeps its original indentation and property order to reduce review
noise from npm's rewrite.

A clean `npm ci --ignore-scripts` succeeded. Both `npm audit --json` and
`npm audit --omit=dev --json` report zero advisories on the updated tree as of
this audit. Published advisory data can change. Passing tests and an empty
audit do not establish that the application has no vulnerabilities.

These compatible updates still change tooling and some transitive runtime
code. They are isolated from the small application fixes so they can be
reviewed independently. No forced update, manifest range widening, or major
toolchain upgrade was used.

**Validation results**

All rows below ran in this managed Linux environment with Node 24.19.0.
`./verify.sh` exited successfully in each complete-verifier run.

| State | Worker Node tests | Worker Vitest tests | Certification |
| --- | --- | --- | --- |
| Latest main baseline | 437 passed | 227 passed, 33 files | 17 passed |
| Test consolidation before runner regressions | 437 passed | 227 passed, 33 files | 17 passed |
| Dependency refresh alone | 437 passed | 227 passed, 33 files | 17 passed |
| All four branches combined, including runner regressions | 444 passed | 227 passed, 33 files | 17 passed |

The combined verifier additionally passed the benchmark self-test, all three
Apps Script/frontend suites, all three Apps Script syntax checks, the portable
Watch widget guard, type checking, lint, and the Wrangler dry-run bundle. The
collector branch separately passed 40 focused Node cases and 27 Worker
ingestion/source tests before the combined run. Changed Worker files passed
formatting checks; every branch passed `git diff --check`. The workflow YAML
parsed successfully. All four branches combined without merge conflicts.

The existing structural regression campaign also reports 1,080 preserved
cases, including 720 historical cases. This is a replay of existing fixtures,
not a new blind semantic evaluation.

Lint still emits the existing SDK `_meta` naming warnings. Local Worker runs
also emit AI-binding, sourcemap and body-content-type warnings. The fixtures
inject provider/AI responses; these warnings did not produce test failures.
Repository-wide formatting debt was not rewritten as part of this audit.

**Limits and follow-up**

No PR was merged, no Worker was deployed, no Apps Script project was pushed,
and no production database or real coursework was changed. The application
fixes need normal review and deployment before affecting installed clients.
A Worker release still requires the existing candidate SCHOOL bridge
pre-traffic gate. Dry-run builds do not satisfy that live gate.

Native macOS/Watch tests and physical device checks cannot run in this Linux
executor. The new macOS CI job passed the widget guard and all 29 native
delivery tests in the [initial CI run](https://github.com/fiukewhfkje/SCC-Lite/actions/runs/37234564809).
That run also exposed the colored-output wrapper defect described above. Physical
Chromebook Escape behavior, Watch rendering/install, dictation delivery and
live provider collection remain outside the local evidence above.

The large canonical Worker/SQLite modules and root Apps Script sources remain
largely intact. Splitting those modules, consolidating migration history, or
rewriting parsing/authority rules would need a separate behavior-preservation
plan. The canonical Apps Script staging boundaries and frozen reliability
fixtures were preserved because accidental changes there carry more risk than
the duplication removed here.

The four PRs are independent and can merge in any order. Once they are merged,
use `./verify.sh` as the local entrypoint, review the Linux/macOS GitHub checks,
and follow the existing release process for any deployment.
