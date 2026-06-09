---
title: Traccar API Decoupling
nav_order: 8
---

# KalaMaps — Traccar API Decoupling

## What

Replace KalaMaps' direct PostgreSQL connection to Traccar's `tc_positions` table with an
API-based ingestion pipeline. KalaMaps would own its own positions table (`km_tc_pos`),
filled by a background worker pulling from the Traccar REST API and WebSocket stream.
All downstream pipelines (spatial pruner, H3 ingestor, MVT tile server) read from
`km_tc_pos` instead of `tc_positions`.

```
Traccar WebSocket (real-time)  ──┐
                                 ├──► BG worker ──► km_tc_pos (rolling)
Traccar REST API (backfill)   ───┘        │
                                          ├──► spatial pruner ──► kalaMaps_8192m_2048min
                                          │                   └──► ... (all 9 zoom levels)
                                          │
                                          └──► H3 ingestor ──► kalaMaps_h3_Stats
                                                                     └──► mat views

MVT tile server reads pruned tables (Z0–Z20) and km_tc_pos (Z21–Z24 only)
fuposta reads kalaMaps_h3_Stats only — already fully decoupled
```

`km_tc_pos` is a **rolling processing queue**, not a permanent archive. Once all pruners
have consumed a record, it can be purged. Size stays bounded regardless of fleet age.

---

## Why

The current architecture shares Traccar's PostgreSQL instance. KalaMaps reads directly from
`tc_positions`, which ties it to:

- Traccar's internal DB schema
- Co-location with Traccar's PostgreSQL container
- Traccar's database credentials in the KalaMaps environment
- Any schema change Traccar makes to `tc_positions`

The Traccar API is the intended integration surface for addons. Using it as the sole data
source makes KalaMaps a proper addon rather than a schema-level parasite.

---

## How Far Along

### Already Decoupled

| Component | State |
|---|---|
| Authentication (OIDC) | Done — Traccar as OIDC provider, no DB involved |
| WebSocket relay | Done — proxies Traccar WebSocket, API-based |
| MVT device authorisation | Done — hits Traccar `/api/devices` for per-request auth |
| MVT tile serving (Z0–Z20) | Done — reads pruned KalaMaps-owned tables only |
| `fuposta.py` | Done — reads `kalaMaps_h3_Stats` only, zero `tc_positions` dependency |
| H3 materialised views | Done — pg_cron refresh, no `tc_positions` |

### Trivial Repoints (< 1 day)

| Component | Change |
|---|---|
| `config.ts` line 69 | `tc_positions` → `km_tc_pos` (Z21–Z24 MVT layer) |
| Spatial pruner (3 locations) | `tc_positions` → `km_tc_pos` in device scan, main loop, look-ahead |
| `ingestor.py` `FETCH_SQL` | Source table → `km_tc_pos` |

### Does Not Exist Yet

| Component | Work required |
|---|---|
| `km_tc_pos` table | Schema with `geom` computed at insert from `latitude`/`longitude` |
| BG worker | Traccar WebSocket listener + REST API poller → `km_tc_pos` inserts |
| Rolling purge job | pg_cron: delete from `km_tc_pos` where all pruners have consumed the record |

The BG worker is the only substantial new piece. It can be built as an extension of the
existing `ingestor.py` pattern (cursor/watermark, chunked, graceful shutdown already
implemented there).

---

## Pros

**True portability**
Point KalaMaps at any Traccar instance — remote, hosted, or third-party. No co-location
with Traccar's PostgreSQL required. Other Traccar users can adopt KalaMaps without touching
their DB setup.

**Schema independence**
Traccar can restructure `tc_positions`, migrate DB engines, or rename columns without
breaking KalaMaps. The Traccar REST API is the stable, versioned contract.

**Security boundary**
KalaMaps holds no PostgreSQL credentials for Traccar's DB. A KalaMaps compromise does not
expose Traccar position data directly. Smaller blast radius.

**No DB contention**
Currently both services compete for the same PostgreSQL instance. Decoupled: Traccar's DB
optimises for write throughput (GPS ingestion); KalaMaps' DB optimises for spatial/analytical
reads. Neither starves the other under load.

**Pipeline ownership**
KalaMaps owns its entire data pipeline from source to tile. The pruning logic, H3
aggregation, and mat view refresh all operate on KalaMaps-owned tables. No implicit
dependency on someone else's trigger firing.

**Distributable product**
No custom PostGIS init scripts needed on the Traccar side. No triggers on `tc_positions`.
Installation is: configure credentials, point at Traccar, start.

**`geom` column control**
Traccar populates `geom` via its own insert trigger. In the decoupled model, KalaMaps
computes `geom = ST_SetSRID(ST_MakePoint(lon, lat), 4326)` at ingest time — explicit,
owned, not dependent on Traccar's internal trigger behaviour.

---

## Cons

**BG worker is new complexity**
The ingestion pattern (cursor/watermark, chunked polling, graceful shutdown) already exists
in `ingestor.py`. But combining REST polling + WebSocket streaming + gap detection +
reconnect handling into a reliable service adds moving parts. Each is a potential failure
mode.

**Storage duplication**
Positions exist in Traccar's DB and in `km_tc_pos`. For dense fleets this is real: one
device at 1 position/30s generates ~231k positions/month. A rolling 7-day window per 100
devices ≈ 50M rows in `km_tc_pos`. Manageable but not free.

**Backfill is per-device**
The Traccar REST API requires `deviceId + from + to` per request. The current ingestor's
elegant single `ORDER BY id ASC` scan across the whole fleet becomes N per-device requests.
Structurally more complex, though not slow — the API can return 200k+ positions per request,
making a 3-year fleet backfill a matter of a few thousand requests.

**Spatial pruner performance (independent of decoupling)**
`spatial_data_pruner_kalamaps` is a row-by-row PL/pgSQL cursor loop with per-record
look-ahead queries. For dense fleets (231k pos/device/month) and short cron intervals
(finest table runs every 4 minutes), runs can lag under burst load. This problem exists
equally in both architectures — it is not caused by decoupling, but decoupling does not
solve it either. The pruner design is the actual performance concern.

**Rolling window must cover slowest pruner**
The coarsest pruner (`8192m_2048min`) runs every 2 hours. `km_tc_pos` must retain records
long enough for it to process them. If the pruner lags, the retention window must be
extended or records are lost from the queue before being consumed.

---

## Reasons to Do It Now

1. The codebase is already most of the way there. The remaining `tc_positions` dependencies
   are shallow — three SQL strings and one config line.

2. The H3 ingestor (`ingestor.py`) already implements the exact pattern the BG worker needs:
   cursor/watermark, chunked fetching, sleep-on-empty, graceful SIGTERM. The BG worker is
   an adaptation, not a greenfield build.

3. The spatial pruner's `tc_positions` references are a refactor, not a redesign. Its
   performance concern needs addressing regardless, and decoupling is the right time to
   do it.

4. Doing it later means doing it under more coupling. Every new feature that touches
   `tc_positions` directly is another thing to migrate.

## Reasons to Wait

1. The spatial pruner's performance under heavy load needs to be addressed as part of this
   work. The row-by-row cursor is the actual bottleneck; decoupling without fixing it moves
   the problem rather than solving it.

2. The BG worker introduces operational state (WebSocket connection, gap detection, per-device
   cursors) that needs monitoring. This is new operational surface that doesn't exist today.

---

## Summary

KalaMaps is architecturally ~80% decoupled already. The remaining work is:

1. `km_tc_pos` table schema (small)
2. BG worker: Traccar API → `km_tc_pos` (medium, existing pattern to follow)
3. Three `tc_positions` → `km_tc_pos` repoints (trivial)
4. Rolling purge job (small)
5. Spatial pruner performance review (medium, independent concern)

The API throughput concern that typically blocks this kind of decoupling does not apply here
— the Traccar API can serve 200k+ positions per request, making even multi-year fleet
backfills a matter of minutes.
