# Local testing

From the repository root, install the locked Worker dependencies, then run the
complete local verification:

```sh
npm ci --prefix mcp-worker
./verify.sh
```

Use Node.js 24 or later, npm, and Bash. The native Watch app and its Swift/Xcode,
widget, and macOS CI requirements were retired in October 2026.

The verifier runs the benchmark self-test, all root Apps Script suites, syntax
checks for the three canonical `.gs` files, Worker Node and Vitest suites,
frozen certification, type checking, lint, and a Wrangler bundle dry run. It
stops at the first failed command and never deploys a Worker or pushes Apps
Script source.

The `Verify` GitHub workflow runs this verifier on Linux for pull requests and
pushes to `main`. It uses read-only repository permissions and needs no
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
  remains explicit to keep tests isolated from production resources.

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
or end-to-end Muse/WhatsApp delivery. A Worker release still needs the documented
candidate SCHOOL bridge pre-traffic gate. That gate
changes remote version configuration and is deliberately excluded from local
verification.
