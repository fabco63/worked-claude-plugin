#!/usr/bin/env bash
# Validates the plugin: static checks, unit tests, and (when the claude CLI is
# installed) the official `claude plugin validate`. Run from anywhere.
set -euo pipefail
dir="$(cd "$(dirname "$0")/.." && pwd)"
node "$dir/scripts/validate-plugin.mjs"
node --test "$dir/tests/plugin.check.mjs"
if command -v claude >/dev/null 2>&1; then
  claude plugin validate "$dir"
else
  echo "claude CLI not found: skipped 'claude plugin validate' (optional)"
fi
