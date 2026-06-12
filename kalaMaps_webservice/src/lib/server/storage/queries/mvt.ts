import { mvtConfig } from '$lib/server/config';

/**
 * Builds the MVT tile query for the given source table.
 *
 * Parameters (in order):
 *   $1 z        integer
 *   $2 x        integer
 *   $3 y        integer
 *   $4 deviceIds  integer[]
 *   $5 t_start  timestamptz
 *   $6 t_end    timestamptz
 *   $7 snapTolerance  float
 *
 * Returns one row: { mvt, count_before_thinning, count_after_thinning }
 */
export function buildMvtQuery(sourceTable: string): string {
	return `
        WITH bounds AS (
            SELECT
                ST_TileEnvelope($1::integer, $2::integer, $3::integer) AS bbox_3857,
                ST_Transform(ST_TileEnvelope($1::integer, $2::integer, $3::integer), 4326) AS bbox_4326
        ),
        transformed AS (
            SELECT
                p.deviceid,
                p.geom,
                extract(epoch from p.fixtime)::integer AS "timestamp",
                p.speed::float,
                p.course::float AS direction,
                p.altitude::float,
                ST_Transform(p.geom, 3857) AS geom_3857
            FROM "${sourceTable}" p, bounds
            WHERE p.deviceid = ANY($4)
              AND p.fixtime BETWEEN $5 AND $6
              AND ST_Intersects(p.geom, bounds.bbox_4326)
        ),
        snapped AS (
            SELECT
                *,
                ST_SnapToGrid(geom_3857, $7::float) AS snapped_geom
            FROM transformed
        ),
        ranked AS (
            SELECT
                deviceid,
                geom,
                "timestamp",
                speed,
                direction,
                snapped_geom,
                ROW_NUMBER() OVER (PARTITION BY deviceid, snapped_geom ORDER BY "timestamp" DESC) AS rn
            FROM snapped
        ),
        filtered AS (
            SELECT * FROM ranked WHERE rn = 1
        ),
        mvt_geom AS (
            SELECT
                ST_AsMVTGeom(
                    ST_Transform(filtered.geom, 3857),
                    bounds.bbox_3857,
                    ${mvtConfig.extent},
                    ${mvtConfig.buffer},
                    ${mvtConfig.clip}
                ) AS geom,
                filtered.deviceid,
                filtered."timestamp",
                filtered.speed,
                filtered.direction
            FROM filtered, bounds
        )
        SELECT
            (SELECT ST_AsMVT(mvt_geom.*, 'base_features', ${mvtConfig.extent}) FROM mvt_geom) AS mvt,
            (SELECT count(*) FROM transformed)::integer AS count_before_thinning,
            (SELECT count(*) FROM filtered)::integer AS count_after_thinning;
    `;
}
