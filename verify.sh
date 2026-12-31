#!/usr/bin/env bash
set -euo pipefail

project_dir=$(cd "$(dirname "$0")" && pwd)
cd "$project_dir"

./benchmark --self-test
node --test tests/*_tests.js
node --check < SCC_Main.gs
node --check < SCC_Bridge.gs
node --check < SCC_Quick_Capture.gs

cd mcp-worker
npm test
npm run certify
npm run type-check
npx --no-install oxlint .
wrangler_cfg="wrangler.example.jsonc"
if [ -f wrangler.jsonc ]; then
	wrangler_cfg="wrangler.jsonc"
fi
npx --no-install wrangler deploy --dry-run --config "$wrangler_cfg"
