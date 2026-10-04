#!/usr/bin/env bash
set -euo pipefail

project_dir=$(cd "$(dirname "$0")" && pwd)
cd "$project_dir"

./benchmark --self-test
node --test tests/*_tests.js
node --check < SCC_Lite_Main.gs
node --check < SCC_Lite_Bridge.gs
node --check < SCC_Quick_Capture.gs
python3 watch-app/check_widget_contract.py

if [[ $(uname -s) == Darwin ]]; then
  swift test --package-path watch-app
else
  echo "Watch native delivery tests require macOS; run swift test --package-path watch-app on a Mac."
fi

cd mcp-worker
npm test
npm run certify
npm run type-check
npx --no-install oxlint .
npx --no-install wrangler deploy --dry-run
