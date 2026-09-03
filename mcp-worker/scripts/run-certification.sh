#!/usr/bin/env bash
set -uo pipefail

worker_dir=$(cd "$(dirname "$0")/.." && pwd)
cd "$worker_dir"

echo "Import/parsing certification (expected 13/13)"
import_output=$(npx vitest run --config vitest.certification.config.ts 2>&1)
import_status=$?
printf '%s\n' "$import_output"
if [[ $import_status -eq 0 ]] &&
	grep -Eq 'Tests[[:space:]]+13 passed \(13\)' <<<"$import_output"; then
	import_result="PASS (13/13)"
	import_passed=true
else
	import_result="FAIL (expected 13/13)"
	import_passed=false
fi

echo
echo "Source-rotation certification (expected 2/2)"
rotation_output=$(node --test tests/certification/source-rotation.certification.test.mjs 2>&1)
rotation_status=$?
printf '%s\n' "$rotation_output"
if [[ $rotation_status -eq 0 ]] &&
	grep -Eq 'tests[[:space:]]+2([[:space:]]|$)' <<<"$rotation_output" &&
	grep -Eq 'pass[[:space:]]+2([[:space:]]|$)' <<<"$rotation_output" &&
	grep -Eq 'fail[[:space:]]+0([[:space:]]|$)' <<<"$rotation_output"; then
	rotation_result="PASS (2/2)"
	rotation_passed=true
else
	rotation_result="FAIL (expected 2/2)"
	rotation_passed=false
fi

echo
echo "Certification summary"
echo "  Import/parsing: $import_result"
echo "  Source rotation: $rotation_result"
if [[ $import_passed == true && $rotation_passed == true ]]; then
	echo "  Overall: PASS (15/15 across 2 suites)"
	exit 0
fi

echo "  Overall: FAIL"
exit 1
