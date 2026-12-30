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
 * That plan needs `bounds` MATERIALIZED: with the box folded into the statement, the
 * planner ANDs bitmaps of other indexes and fetches the rows from the table.
 *
 * A grid cell shows its point of the coarsest tier, among those the newest, so that every
 * dot of a level is a dot of all finer ones: zooming in only adds. The newest of all would
 * not do, a finer level has candidates the coarser one lacks. For the same reason the cells
 * are floor(), not round(): with tolerances a power of two apart, each lies whole within
 * one of the next coarser level. The winner is the largest array (tier and time, id, the
 * rest): a hash aggregate, where a window would sort every row of the box. Tier and time
 * share one number, d_log2 * 2^32 + the epoch second (shifted by 2^31, so never negative):
 * an array element less per row.
 *
 * @param level finest LOD whose min_zoom <= zoom (0 = coarsest .. 8 = finest)
 *
 * Parameters (in order):
 *   $1 z, $2 x, $3 y   integer
 *   $4 serverIds       text[]    \ parallel arrays unnested into (server_id, deviceid)
 *   $5 deviceIds       integer[] / pairs, so the same id on two servers stays distinct
 *   $6 t_start, $7 t_end  timestamp (UTC, sent untyped as ISO strings)
 *   $8 tolerance       float (snap grid size, pre-computed = distance_m × factor)
 *
 * Returns one row: { mvt }. Run it with JIT off (kmQueryLong `jit: false`).
 */
export function buildPrunedMvtQuery(level: number): string {
	// level originates from a DB smallint via resolvePrunedTier; assert it is a
	// plain integer before inlining (it is not bindable — a partial index only
	// matches a literal — so it must be safe to interpolate).
	if (!Number.isInteger(level)) {
		throw new Error(`buildPrunedMvtQuery: level must be an integer, got ${level}`);
	}
	return `
        WITH bounds AS MATERIALIZED (
            SELECT
                ST_TileEnvelope($1::integer, $2::integer, $3::integer) AS bbox_3857,
                ST_Transform(ST_TileEnvelope($1::integer, $2::integer, $3::integer), 4326) AS bbox_4326
        ),
        points AS (
            SELECT
                p.server_id,
                p.deviceid,
                p.id,
                p.d_log2,
                extract(epoch from p.fixtime)::integer AS "timestamp",
                p.speed,
                p.course,
                p.altitude,
                ST_Transform(p.geom, 3857) AS geom_3857
            FROM km_pruned p, bounds
            WHERE (p.server_id, p.deviceid) IN (
                    SELECT s, d FROM unnest($4::text[], $5::bigint[]) AS pairs(s, d)
                  )
              AND p.fixtime BETWEEN $6 AND $7
              AND p.d_log2 >= ${level}
              AND ST_Intersects(p.geom, bounds.bbox_4326)
            OFFSET 0 -- keeps it to one ST_Transform per row
        ),
        winners AS (
            SELECT
                server_id,
                deviceid,
                max(ARRAY[d_log2 * 4294967296::float8 + 2147483648 + "timestamp", id, ST_X(geom_3857), ST_Y(geom_3857), speed, course, altitude]::float8[]) AS f
            FROM points
            GROUP BY server_id, deviceid,
                     floor(ST_X(geom_3857) / $8::float8), floor(ST_Y(geom_3857) / $8::float8)
        ),
        mvt_geom AS (
            SELECT
                ST_AsMVTGeom(
                    ST_SetSRID(ST_MakePoint(winners.f[3], winners.f[4]), 3857),
                    bounds.bbox_3857,
                    ${mvtConfig.extent},
                    ${mvtConfig.buffer},
                    ${mvtConfig.clip}
                ) AS geom,
                winners.server_id,
                winners.deviceid,
                ((winners.f[1]::bigint & 4294967295) - 2147483648)::integer AS "timestamp",
                winners.f[5] AS speed,
                winners.f[6] AS direction,
                winners.f[7] AS altitude
            FROM winners, bounds
        )
        SELECT
            (SELECT ST_AsMVT(mvt_geom.*, 'base_features', ${mvtConfig.extent}) FROM mvt_geom) AS mvt;
    `;
}
