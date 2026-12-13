#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ "${POSTGRES_TEST_DB:-}" != *_test || "${POSTGRES_DB:-}" != "$POSTGRES_TEST_DB" ]]; then
  echo 'Set POSTGRES_DB and POSTGRES_TEST_DB to the same disposable *_test database.' >&2
  exit 2
fi

report="$(mktemp)"
trap 'rm -f "$report"' EXIT
HAGEN_BENCHMARK_LIVE=1 npm run test:e2e -- +  --runTestsByPath test/hagen-agent.e2e-spec.ts --json --outputFile="$report" || true

node - "$report" <<'JS'
const fs = require('node:fs');
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const passed = report.numPassedTests;
const executed = passed + report.numFailedTests;
if (report.numRuntimeErrorTestSuites || executed < 20) {
  throw new Error('Live benchmark did not complete at least 20 scored cases.');
}
const rate = (100 * passed / executed).toFixed(1);
console.log(`Live fixture score: ${passed}/${executed} (${rate}%). Target: 80%.`);
if (passed / executed < 0.8) process.exitCode = 1;
JS
