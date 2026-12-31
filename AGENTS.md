# kalamaps — agent rules

This is prod. The stack and its Traccar container serve real data; treat every
service, table and container as live.

## Hard rules

- **Always pin the compose project**:
  `docker compose -f <absolute path of this checkout>/docker-compose.yml ...`
  Other compose projects on the same host may run same-named services, and an
  unpinned exec can reach the wrong one. DB access:
  `psql -U kalamaps_user -d kalamaps_db`.
- **Never bound a Traccar `/api/positions` read by `limit`** — Traccar up to
  6.16 ignores it and the unbounded read OOM-kills the JVM; from 6.18 it only
  counts together with `deviceId+from+to`. Earliest-history goes through the
  `reports/summary` probe (`loader.py` `probe_earliest`); bulk reads are bounded
  `deviceId+from+to`. One answer holds at most `report.maxPositions` rows
  (50000); `loader.py` `fetch_window` continues a cut answer.
- **`km_pruned` is the archive** — never truncate, drop, or auto-delete from
  it. Once `km_positions` rolls, it is the only full record. A simulated device's
  rows alone are moved in time (`demoRing`, webservice `demoRing.ts`).
- Backups are **local-only by design** (`backup_tool/`).

## Conventions

- Commits: plain subject + body. No trailers, no emojis.
- No time estimates or ETA framing anywhere (code, docs, replies). Report
  state as measured quantities (rows/s, rows pending, %).
- Prefer absolute paths over `cd` in shell commands.
- Docs: one topic, one owner. Settled decisions go to `docs/design/`
  (see `docs/design/index.md`); user-facing docs stay minimal — param
  semantics, gotchas, and the why; no captain-obvious prose.
- Headless UI verification: the scripts in `kalaMaps_webservice/tests/ui/`
  (authenticated screenshot of any webservice route).

## Layout

Services: `loader/` (Traccar→km_positions), `pruner/` (km_positions→km_pruned),
`future_position_stats/` (fuposta: h3 ingestor + stats API),
`kalaMaps_webservice/` (SvelteKit UI, port 27155). Pipeline + endpoint
reference: `docs/dataflow.md`. Design decisions: `docs/design/`.

## Working rules

Current user instructions take precedence over these rules.

### Work from evidence

- Read the actual interface before consuming it: function signatures and return
  shapes, table columns, response fields, configuration keys and endpoint paths.
- When existing behaviour breaks, inspect its Git history and previous working
  implementation before inventing a replacement or removing a supported option.
- Distinguish observations from hypotheses. A successful request or a changed
  benchmark number alone does not establish the cause of a defect.
- Use planning docs for intent and settled decisions; verify claims
  about current behaviour against source or the running system. Under pushback,
  check the evidence before either defending or revising a conclusion.
- For performance claims, check existing telemetry first. Verify that a probe
  measures the system rather than its own bottleneck; report conditions and
  measured limits without extrapolating completion times.
- Choose checks that can detect the reported defect: point-wise statistics do
  not establish path geometry, and self-consistency does not establish coverage.
- Prioritise database work, then compute, then payload optimisation unless an
  excessive payload is the demonstrated bottleneck. Preserve temporal detail,
  gaps and extremes in plots rather than hiding them in coarse averages.

### Keep changes focused

- Preserve deliberate behaviour and established constants outside the requested
  fix. Surface consequential scope assumptions while making them.
- Prefer the smallest clean change to the existing owner of a concern. Reuse
  existing data paths; avoid parallel stores, special cases and new abstractions
  unless they reduce complexity or solve a demonstrated requirement.
- Use targeted patches. Preserve unrelated working changes and stage explicit
  paths when committing; never sweep the shared working tree into a commit.
- Do not invent zero speed, distance or other measurements to silence optional
  value errors. Check presence explicitly and retain missing-data semantics.
- Manage devices, coverage and pipeline jobs through the KalaMaps API so its
  consistency rules run. Read the current endpoints before using them; avoid raw
  database writes as a shortcut around application behaviour.
- Camera automation must yield to active user gestures. Keep camera control in
  its existing authority, and keep live device layers above historical/derived layers.
- Log state transitions, not every frame or socket message. Gate temporary
  diagnostic logging and remove it when the investigation is finished.

### Finish and verify

- Carry approved work through implementation and relevant verification without
  repeatedly asking whether to proceed. Corrections to framing do not cancel the
  underlying task. Respect explicit instructions to pause or analyse only.
- Service changes must stay within the user's authorised scope. Do not stop,
  restore or delete unrelated stacks and artefacts as cleanup.
- Pin Docker commands to this repo's absolute compose path. Use `--no-deps` when
  rebuilding only the webservice. An environment change needs container recreation;
  a source change needs an image rebuild because the service has no source bind mount.
- Run formatting before lint/type checks. Verify the changed behaviour, including
  affected options, rather than treating a successful build as functional proof.
- Do not repeat checks just because identical content was committed. Report
  separately what was edited, built, started and actually checked.
- When the user is actively reviewing the UI, avoid duplicate screenshot loops.
  For autonomous visual work, inspect the actual rendered page at the relevant size.
- A requested rebuild means the Docker image and serving container, not just a
  local Vite build. Keep normal build caching; use `--no-cache` only for an
  evidenced stale-layer problem.
- Do not introduce a planning approval gate for ordinary implementation with an
  established direction. Keep working within scope while incorporating live feedback.

### Delegation and tool use

- Delegate bounded, independent parts of substantive implementation when useful
  work can proceed in parallel. Give each worker explicit scope, file ownership
  and acceptance criteria. Keep diagnosis, service operations and integration in
  the main task; inspect worker diffs and verify results firsthand before shipping.
- Choose worker models deliberately from those actually available. Prefer a
  lighter capable model for mechanical work and a stronger one for conflicting
  evidence or consequential review. Use explicit selection when the runtime permits;
  do not claim an inherited model was explicitly selected.
- For blind analysis or literature-review fan-out, scope workers to their assigned
  inputs and withhold our conclusions. Show the brief and wait for approval before
  launching that fan-out unless already approved. Check the brief for anchoring;
  use a common output schema when comparing results. This approval rule is specific
  to independent analysis, not routine implementation delegation.
- Analysis workers should return distilled evidence, distinguish verified facts
  from inference, state what the input cannot answer, and test their own conclusion.
  Verify their claims; confidence and agreement between workers are not proof.
- Scope and evidence constraints written into a worker brief also bind the main
  agent. Supplying a narrow brief is not a filesystem sandbox; do not claim tool
  access is technically restricted unless it actually is.
- Run long commands through managed background/session tools. Continue independent
  work and use completion notifications where available; otherwise use bounded
  waits on the existing session. Avoid shell sleep-poll loops and duplicate probes.
- For substantial strategy or recommendation prose, use an independent advisory
  style review when it can accompany useful parallel work. Give it the draft and
  the user's style rules; adjudicate flags rather than blindly accepting them.
  Skip this for routine fixes, factual answers and status reports.

### Communication

- State the result and mechanism plainly. Keep errors short and actionable.
- The webservice listens on port 27155.
- Use British-style English and metric units. Report measured state rather than
  task completion-time estimates.
- Keep documentation to parameter semantics, gotchas, decisions and reasons.
  Follow the existing one-topic, one-owner design documentation structure.
- Avoid embedding changing inventory counts in durable docs; give the command
  that derives them. Keep handoffs focused on open work, decisions, current state
  and gotchas needed to resume, rather than resolved investigative history.
