# Git hooks (tracked)

These hooks live in the repo so they're shared, not hidden in each clone's `.git/hooks`.

- **pre-commit**: runs the lint gate (`lint.sh`): `prettier --check`, `eslint` and
  `svelte-check` (warnings block too) over the webservice, the viewport-height check, `ruff`
  over the Python code, `lint_migrations.py` (no conversion step outside a migrations file),
  `lint_theme.py` (no interface colour outside `theme.css`) and `lint_shots.py` (every picture
  of the docs in both looks). Format fixes:
  `cd kalaMaps_webservice && npm run format` and
  `.venv/bin/ruff format loader pruner future_position_stats demo`.
- **commit-msg**: strips tool-generated trailer lines from the message.
- **post-commit**: derives `KALAMAPS_VERSION` from `git describe` into the (gitignored) root
  `.env`: `vMAJOR.MINOR.<commits-since-tag>+<short-sha>`. The patch counts up on every commit;
  bump `MAJOR.MINOR` by tagging (`git tag -a v3.2 -m "..."` then `git push --tags`).

## Enable in a fresh clone

Wired automatically: `npm install` in `kalaMaps_webservice/` (needed for the lint
gate's tooling anyway) runs the `prepare` script, which sets `core.hooksPath` to
this directory. Inside the Docker build there is no `.git`, so the script
no-ops there (`|| true`).

The gate also needs the Python tooling venv, once per clone; without it every commit stops
at the ruff step:

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
```

Manual fallback for the hook path, if you never npm-install:

```sh
git config core.hooksPath .githooks
```
