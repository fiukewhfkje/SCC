# Local testing

From the repository root, install the locked Worker dependencies, then run the
complete local verification:

```sh
npm ci --prefix mcp-worker
./verify.sh
```

Use Node.js 24 or later, npm, Bash, and Python 3. Native Watch delivery tests also
require macOS 14 or later with Swift/Xcode installed. Linux runs the portable
widget contract check and prints the command needed for the native suite.

The verifier runs the benchmark self-test, all root Apps Script suites, syntax
checks for the three canonical `.gs` files, the Watch widget guard, Worker Node
and Vitest suites, frozen certification, type checking, lint, and a Wrangler
bundle dry run. On macOS it additionally runs native Watch delivery tests. It
stops at the first failed command and never deploys a Worker or pushes Apps
Script source.

The `Verify` GitHub workflow runs this verifier on Linux for pull requests and
pushes to `main`. A separate macOS job runs the widget guard and native Watch
delivery tests. Both jobs use read-only repository permissions and need no
production credentials. Workflow actions are pinned to commit SHAs.

## Focused checks

| Scope | Command from the repository root |
| --- | --- |
| Apps Script and Quick Capture suites | `node --test tests/*_tests.js` |
| One Apps Script suite | `node tests/quick_capture_tests.js` |
| Worker Node suites | `npm run test:node --prefix mcp-worker` |
| Worker Durable Object suites | `npm run test:worker --prefix mcp-worker` |
| All regular Worker tests | `npm test --prefix mcp-worker` |
| Frozen certification suites | `npm run certify --prefix mcp-worker` |
| Worker type checking | `npm run type-check --prefix mcp-worker` |
| Portable Watch widget contract | `python3 watch-app/check_widget_contract.py` |
| Native Watch delivery on macOS | `swift test --package-path watch-app` |

To select an individual Worker suite, enter `mcp-worker` and use its runner:

```sh
node --experimental-strip-types --test tests/collector-result.test.mjs
npm run test:worker -- tests/direct-capture.worker.test.ts
```

## Shared test setup

- `tests/helpers/apps-script.cjs` loads each canonical Apps Script file in a fresh
  VM context and supplies the shared date formatter. Each suite still defines
  its own service mocks, credentials, UUID behavior, and storage fixtures.
- `mcp-worker/tests/helpers/http.mjs` creates synthetic JSON responses with
  optional status and headers. Fetch expectations remain local to each suite.
- `mcp-worker/vitest.shared.ts` configures both regular and certification Worker
  tests. Their include patterns stay separate, and `remoteBindings: false`
  remains explicit. Dictation tests must continue injecting AI/socket fakes.

Root suites are discovered through `tests/*_tests.js`. Worker Node suites use
`tests/*.test.mjs`; Worker Vitest suites use `tests/**/*.worker.test.ts`.
Helpers live outside those patterns so they are not counted as tests.

Certification intentionally retains its separate runner and exact 15 Worker +
2 source-rotation count gate. The Worker count comes from a temporary Vitest
JSON report; source rotation uses TAP summary counts. Colored terminal output
does not decide whether certification passed. Missing/invalid reports, skipped
or failed cases, wrong counts, and nonzero runner exits fail the gate. See the
[certification guide](../mcp-worker/tests/certification/README.md) for its frozen
fixtures, assertions, and release requirements. Do not relax that gate to hide
a missing or failing case.

## What local checks establish

These suites exercise fixture behavior and disposable local storage. They do
not establish live provider availability, current production data health,
physical Watch rendering, or end-to-end dictation delivery. A Worker release
still needs the documented candidate SCHOOL bridge pre-traffic gate. That gate
changes remote version configuration and is deliberately excluded from local
verification.
