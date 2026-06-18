-- kalamaps_loader owned tables (kalamaps_db). Mirrors docs/design/contracts.md
-- (Loader contract). Idempotent: bootstrapped on every start. The loader owns
-- ONLY these two tables; km_pruned / km_pruner_state / km_tiers belong to the
-- pruner, and km_settings / km_jobs / km_workers to the webservice.

CREATE EXTENSION IF NOT EXISTS postgis;  -- kalamaps_db needs geometry for geom

-- The raw position copy from the Traccar REST API — the 1-year rolling buffer
-- and the single Traccar client's only output. VERBATIM chain (open point 1,
-- decided): values are stored exactly as Traccar reports them —
-- speed in KNOTS, fixtime as the source's naive local wall-clock (no tz
-- conversion) — so km_pruned (a 1:1 copy of the is_spike=false rows) inherits
-- the legacy units the map colour scale is calibrated for, and the pruner
-- swaps its source to here with KM_PRUNER_SOURCE_KNOTS=1 unchanged. `altitude`
-- is carried (not in the contract DDL) because km_pruned stores it — dropping
-- it here would lose altitude across the source-swap.
--   is_spike: despike verdict — NULL = pending, false = clean, true = spike.
--   Flagged rows STAY (classification evidence + audit), never deleted.
CREATE TABLE IF NOT EXISTS km_positions (
    id         bigint,                                -- Traccar position id (carried through the pipeline)
    deviceid   integer NOT NULL,
    fixtime    timestamp without time zone NOT NULL,  -- verbatim naive UTC, matches tc_positions (verified 2026-06-18)
    geom       geometry(Point, 4326) NOT NULL,        -- built from lon/lat at the door
    speed      double precision,                      -- knots, verbatim
    course     double precision,                      -- verbatim (h3 direction bins need it)
    altitude   double precision,                      -- verbatim (verbatim chain → km_pruned)
    accuracy   double precision,                      -- verbatim (despike P0 needs it; mobista may filter)
    attributes text,                                  -- verbatim JSON (motion/activity/charge)
    is_spike   boolean,                               -- despike verdict: NULL=pending, false=clean, true=spike
    PRIMARY KEY (deviceid, id)
);
CREATE INDEX IF NOT EXISTS km_positions_fix_idx   ON km_positions (deviceid, fixtime);
CREATE INDEX IF NOT EXISTS km_positions_clean_idx ON km_positions (deviceid, id)
    WHERE is_spike = false;

-- Per-device fetch + despike cursor.
--   last_fixtime / last_id : raw live edge (latest upserted row)
--   despiked_id            : highest id where is_spike is resolved (never past an
--                            OPEN excursion — its verdict needs the next fix)
--   history_from           : bootstrap backward edge; NULL = not yet seeded
CREATE TABLE IF NOT EXISTS km_loader_state (
    deviceid         integer PRIMARY KEY,
    last_fixtime     timestamp without time zone,
    last_id          bigint NOT NULL DEFAULT 0,
    despiked_id      bigint NOT NULL DEFAULT 0,
    history_from     timestamp without time zone,
    updated_at       timestamptz NOT NULL DEFAULT now()
);
