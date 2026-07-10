# Git hooks (tracked)

These hooks live in the repo so they're shared, not hidden in each clone's `.git/hooks`.

- **pre-commit** — runs the lint gate (`lint.sh` → `prettier --check` + `eslint` over the
  webservice). Blocks the commit on a failure. Fix with `cd kalaMaps_webservice && npm run format`.
- **post-commit** — derives `KALAMAPS_VERSION` from `git describe` into the (gitignored) root
  `.env`: `vMAJOR.MINOR.<commits-since-tag>+<short-sha>`. The patch counts up on every commit;
  bump `MAJOR.MINOR` by tagging (`git tag -a v3.2 -m "..."` then `git push --tags`).

## Enable in a fresh clone

Wired automatically: `npm install` in `kalaMaps_webservice/` (needed for the lint
gate's tooling anyway) runs the `prepare` script, which sets `core.hooksPath` to
this directory. Inside the Docker build there is no `.git`, so the script
no-ops there (`|| true`).

Manual fallback, if you never npm-install:

```sh
git config core.hooksPath .githooks
```
