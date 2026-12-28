import { mvtConfig } from '$lib/server/config';

/**
 * MVT tile query against the pruner output `km_pruned` (kalamaps_db). The LOD
 * level is inlined as an integer LITERAL (resolved in JS from km_tiers, see
 * resolvePrunedTier) so the planner can match the per-level partial GiST
 * indexes `km_pruned_geom_d* … WHERE d_log2 >= N` — the single-table
 * analogue of the legacy "one physical table per LOD". A row shows when its
 * distance axis qualifies (`d_log2 >= level`); the t_log2 keepalive beads are
 * a rounding-error fraction and are not OR-ed in, since that defeats partial
 * index matching. Snap-to-grid thinning is retained — same render-density dedup
 * as the legacy path.
 * The coarse indexes hold every column read here, so a tile is an index-only
 * scan: a column added to the SELECT goes into their INCLUDE too (pruner/schema.sql).
 *
 * @param level finest LOD whose min_zoom <= zoom (0 = coarsest .. 8 = finest)
 *
 * Parameters (in order):
 *   $1 z, $2 x, $3 y   integer
 *   $4 serverIds       text[]    \ parallel arrays unnested into (server_id, deviceid)
 *   $5 deviceIds       integer[] / pairs, so the same id on two servers stays distinct
 *   $6 t_start, $7 t_end  timestamptz
 *   $8 tolerance       float (snap grid size, pre-computed = distance_m × factor)
 *
 * Returns one row: { mvt }. Each CTE is referenced once, so the planner inlines them
 * all into one pipeline; run it with JIT off (kmQueryLong `jit: false`).
 */
export function buildPrunedMvtQuery(level: number): string {
	// level originates from a DB smallint via resolvePrunedTier; assert it is a
	// plain integer before inlining (it is not bindable — a partial index only
	// matches a literal — so it must be safe to interpolate).
	if (!Number.isInteger(level)) {
		throw new Error(`buildPrunedMvtQuery: level must be an integer, got ${level}`);
	}
	return `
        WITH bounds AS (
            SELECT
                ST_TileEnvelope($1::integer, $2::integer, $3::integer) AS bbox_3857,
                ST_Transform(ST_TileEnvelope($1::integer, $2::integer, $3::integer), 4326) AS bbox_4326
        ),
        transformed AS (
            SELECT
                p.server_id,
                p.deviceid,
                p.id,
                p.geom,
                extract(epoch from p.fixtime)::integer AS "timestamp",
                p.speed::float,
                p.course::float AS direction,
                p.altitude::float,
                ST_Transform(p.geom, 3857) AS geom_3857
            FROM km_pruned p, bounds
            WHERE (p.server_id, p.deviceid) IN (
                    SELECT s, d FROM unnest($4::text[], $5::bigint[]) AS pairs(s, d)
                  )
              AND p.fixtime BETWEEN $6 AND $7
              AND p.d_log2 >= ${level}
              AND ST_Intersects(p.geom, bounds.bbox_4326)
        ),
        snapped AS (
            SELECT *, ST_SnapToGrid(geom_3857, $8::float) AS snapped_geom
            FROM transformed
        ),
        ranked AS (
            SELECT *,
                ROW_NUMBER() OVER (PARTITION BY server_id, deviceid, snapped_geom ORDER BY "timestamp" DESC, id DESC) AS rn
            FROM snapped
        ),
        filtered AS (
            SELECT * FROM ranked WHERE rn = 1
        ),
        mvt_geom AS (
            SELECT
                ST_AsMVTGeom(
                    filtered.geom_3857,
                    bounds.bbox_3857,
                    ${mvtConfig.extent},
                    ${mvtConfig.buffer},
                    ${mvtConfig.clip}
                ) AS geom,
                filtered.server_id,
                filtered.deviceid,
                filtered."timestamp",
                filtered.speed,
                filtered.direction,
                filtered.altitude
            FROM filtered, bounds
        )
        SELECT
            (SELECT ST_AsMVT(mvt_geom.*, 'base_features', ${mvtConfig.extent}) FROM mvt_geom) AS mvt;
    `;
}
