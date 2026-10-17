#!/usr/bin/env bash
set -euo pipefail

project_dir=$(cd "$(dirname "$0")" && pwd)
cd "$project_dir"

./benchmark --self-test
node --test tests/*_tests.js
node --check < SCC_Lite_Main.gs
node --check < SCC_Lite_Bridge.gs
node --check < SCC_Quick_Capture.gs

cd mcp-worker
npm test
npm run certify
npm run type-check
npx --no-install oxlint .
npx --no-install wrangler deploy --dry-run
