#!/usr/bin/env bash
# Pre-commit lint gate (run by .githooks/pre-commit). Six parts:
#   1. webservice (JS/TS/Svelte): prettier --check + eslint
#   2. webservice types: svelte-check, errors AND warnings block (baseline is 0/0)
#   3. Python services (loader/pruner/fuposta), the demo and the three lint scripts: ruff check +
#      ruff format --check via the pinned tooling venv (.venv; see requirements-dev.txt).
#   4. conversion steps: no ALTER/DROP/column probe outside a service's migrations file
#      (lint_migrations.py), so a step that converts an older database cannot slip back
#      into a schema file, where it would run forever and hide what the current shape is.
#   5. colours: an interface colour is written in the web app's theme.css and nowhere else
#      (lint_theme.py), so the dark and bright modes stay complete.
#   6. pictures of the docs: each is there, and is committed, in both looks (lint_shots.py).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

# 1+2. webservice
(cd "$ROOT/kalaMaps_webservice" && npm run lint && npm run check -- --fail-on-warnings)

# 1b. viewport heights: on a phone `vh` counts the browser toolbars as page, so
#     a panel sized in vh runs past the visible screen, and a page box sized in
#     vh makes the document scroll. Size in dvh; a vh line is allowed only as
#     the fallback directly above its dvh twin. Tailwind's *-screen heights and
#     [..vh] values are vh with no fallback, so they always fail.
#     Listed from the root: a commit in a linked worktree sets GIT_DIR, and git
#     then takes the current directory for the root and finds no file under src.
VH_BAD=$(cd "$ROOT" && git ls-files -z -- 'kalaMaps_webservice/src/*.svelte' 'kalaMaps_webservice/src/*.css' |
	xargs -0 awk '
		FNR == 1 && pend != "" { print pend }
		FNR == 1 { pend = ""; inc = 0 }
		{
			c = inc
			if ($0 ~ /\/\*/) inc = 1
			if ($0 ~ /\*\//) inc = 0
			if (pend != "") { if ($0 !~ /dvh/) print pend; pend = "" }
			if (!c && $0 ~ /[0-9.]vh([^a-zA-Z]|$)/ && $0 !~ /^[[:space:]]*(\/\*|\/\/)/) pend = FILENAME ":" FNR ": " $0
			if ($0 ~ /(^|[^-a-z])(min-|max-)?h-screen([^-a-z]|$)/) print FILENAME ":" FNR ": " $0
		}
		END { if (pend != "") print pend }')
if [ -n "$VH_BAD" ]; then
	echo "lint: a vh height with no dvh line after it:" >&2
	echo "$VH_BAD" >&2
	exit 1
fi

# 1c. one phone boundary: at 125 % scaling a window can be 1023.2 px wide, where neither
#     max-width: 1023px nor min-width: 1024px holds. A range has no such hole.
if GAP=$(cd "$ROOT" && git grep -nE 'max-width: *(1023|1109)px' -- kalaMaps_webservice/src); then
	echo "lint: write width < 1024px, not max-width: 1023px (width < 1110px, not max-width: 1109px):" >&2
	echo "$GAP" >&2
	exit 1
fi

# 2. python services
RUFF="$ROOT/.venv/bin/ruff"
if [ ! -x "$RUFF" ]; then
	echo "lint: ruff not found at $RUFF" >&2
	echo "      create the tooling venv: python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt" >&2
	exit 1
fi
# Tracked files only: untracked scratch scripts in these dirs are not part of any
# commit and must not block one. --force-exclude keeps ruff.toml excludes honoured
# for explicitly passed paths.
PY_DIRS=(loader pruner future_position_stats demo)
mapfile -t PY_FILES < <(cd "$ROOT" && git ls-files -- "${PY_DIRS[@]/%//*.py}" lint_migrations.py tests/test_lint_migrations.py \
	lint_theme.py tests/test_lint_theme.py \
	lint_shots.py tests/test_lint_shots.py tests/test_demo_people.py)
(cd "$ROOT" && "$RUFF" check --force-exclude "${PY_FILES[@]}" &&
	"$RUFF" format --check --force-exclude "${PY_FILES[@]}")

# 4. conversion steps live only in the migrations files (see the header above).
python3 "$ROOT/lint_migrations.py" "$ROOT"

# 5. interface colours live in theme.css only (see the header above).
python3 "$ROOT/lint_theme.py" "$ROOT"

# 6. both looks of every picture of the docs (see the header above).
python3 "$ROOT/lint_shots.py" "$ROOT"
