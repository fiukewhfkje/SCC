#!/usr/bin/env bash
set -uo pipefail

worker_dir=$(cd "$(dirname "$0")/.." && pwd)
cd "$worker_dir"

certification_dir=$(mktemp -d "${TMPDIR:-/tmp}/scc-certification.XXXXXX") || exit 1
trap 'rm -rf -- "$certification_dir"' EXIT

echo "Import/parsing + semantic release holdout certification (expected 15/15)"
import_output=$(npx --no-install vitest run --config vitest.certification.config.ts \
	--reporter=default --reporter=json --outputFile.json="$certification_dir/worker.json" 2>&1)
import_status=$?
printf '%s\n' "$import_output"
if [[ $import_status -eq 0 ]] &&
	node scripts/check-vitest-report.mjs "$certification_dir/worker.json" 15; then
	import_result="PASS (15/15)"
	import_passed=true
else
	import_result="FAIL (expected 15/15)"
	import_passed=false
fi

echo
echo "Source-rotation certification (expected 2/2)"
rotation_output=$(node --test --test-reporter=tap tests/certification/source-rotation.certification.test.mjs 2>&1)
rotation_status=$?
printf '%s\n' "$rotation_output"
if [[ $rotation_status -eq 0 ]] &&
	grep -Eq '^# tests[[:space:]]+2$' <<<"$rotation_output" &&
	grep -Eq '^# pass[[:space:]]+2$' <<<"$rotation_output" &&
	grep -Eq '^# fail[[:space:]]+0$' <<<"$rotation_output"; then
	rotation_result="PASS (2/2)"
	rotation_passed=true
else
	rotation_result="FAIL (expected 2/2)"
	rotation_passed=false
fi

echo
echo "Certification summary"
echo "  Worker certification: $import_result"
echo "  Source rotation: $rotation_result"
if [[ $import_passed == true && $rotation_passed == true ]]; then
	echo "  Overall: PASS (17/17: 15 Worker + 2 source rotation)"
	exit 0
fi

echo "  Overall: FAIL"
exit 1
