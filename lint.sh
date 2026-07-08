#!/usr/bin/env bash
# Pre-commit lint gate (run by .githooks/pre-commit). Three parts:
#   1. webservice (JS/TS/Svelte): prettier --check + eslint
#   2. webservice types: svelte-check, errors AND warnings block (baseline is 0/0)
#   3. Python services (loader/pruner/fuposta): ruff check + ruff format --check
#      via the pinned tooling venv (.venv; see requirements-dev.txt).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

# 1+2. webservice
(cd "$ROOT/kalaMaps_webservice" && npm run lint && npm run check -- --fail-on-warnings)

# 2. python services
RUFF="$ROOT/.venv/bin/ruff"
if [ ! -x "$RUFF" ]; then
	echo "lint: ruff not found at $RUFF" >&2
	echo "      create the tooling venv: python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt" >&2
	exit 1
fi
PY_DIRS=(loader pruner future_position_stats)
(cd "$ROOT" && "$RUFF" check "${PY_DIRS[@]}" && "$RUFF" format --check "${PY_DIRS[@]}")
