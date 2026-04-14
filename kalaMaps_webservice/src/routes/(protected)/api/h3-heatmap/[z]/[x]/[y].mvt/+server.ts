import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import pg from 'pg';
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';

const pool = new pg.Pool(dbConfig);

/**
 * Map zoom level to the H3 resolution used for rollup aggregation.
 * Coarser resolution at low zoom → fewer, larger hexagons per tile.
 */
function zoomToResolution(z: number): number {
	if (z < 5) return 4;
	if (z < 8) return 6;
	if (z < 11) return 8;
	if (z < 14) return 10;
	return 12;
}

/** Returns the current hour-of-week in Mon=0 convention (0-167). */
function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
}

/**
 * GET /api/h3-heatmap/[z]/[x]/[y].mvt
 *
 * Serves aggregated H3 statistics as MVT tiles backed by kalamaps_h3_stats.
 *
 * Query params:
 *   time_bin     – 0-167 (day_of_week * 24 + hour, Mon=0). Defaults to current hour-of-week.
 *   direction_bin – 0-11 (H3-aligned direction bin). Omit for all-direction aggregate.
 *   resolution   – Override the auto zoom-to-resolution mapping (4-12).
 *
 * MVT layer: 'h3_stats'
 * MVT feature properties: h3_index (string), n (int), mean_speed (float), p50 (float)
 */
export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const z = parseInt(params.z!);
	const x = parseInt(params.x!);
	const y = parseInt(params.y!.replace('.mvt', ''));

	if (isNaN(z) || isNaN(x) || isNaN(y)) {
		throw error(400, 'Invalid tile coordinates');
	}

	// --- Parse query params ---
	const timeBinParam = url.searchParams.get('time_bin');
	const timeBin = timeBinParam !== null ? parseInt(timeBinParam) : currentHourOfWeek();

	const directionBinParam = url.searchParams.get('direction_bin');
	const directionBin = directionBinParam !== null ? parseInt(directionBinParam) : null;

	const resolutionParam = url.searchParams.get('resolution');
	const resolution =
		resolutionParam !== null
			? Math.max(4, Math.min(12, parseInt(resolutionParam)))
			: zoomToResolution(z);

	// --- Validate ---
	if (isNaN(timeBin) || timeBin < 0 || timeBin > 167) {
		throw error(400, 'Invalid time_bin: must be 0-167');
	}
	if (directionBin !== null && (isNaN(directionBin) || directionBin < 0 || directionBin > 11)) {
		throw error(400, 'Invalid direction_bin: must be 0-11');
	}

	// --- Build SQL ---
	// direction_bin filter is appended only when the parameter is present.
	// The integer is validated above so direct interpolation is safe.
	const dirFilter = directionBin !== null ? `AND s.direction_bin = ${directionBin}::smallint` : '';

	const sql = `
    WITH tile_env AS (
      SELECT
        ST_TileEnvelope($1::int, $2::int, $3::int)                     AS bbox_3857,
        ST_Transform(ST_TileEnvelope($1::int, $2::int, $3::int), 4326) AS bbox_4326
    ),
    bbox AS (
      SELECT
        ST_XMin(bbox_4326) AS min_lon,
        ST_YMin(bbox_4326) AS min_lat,
        ST_XMax(bbox_4326) AS max_lon,
        ST_YMax(bbox_4326) AS max_lat,
        bbox_3857
      FROM tile_env
    ),
    -- Compute which target-resolution H3 cells cover this tile.
    -- h3_polygon_to_cells takes a native PostgreSQL polygon (x=lon, y=lat, CCW winding).
    viewport_cells AS (
      SELECT UNNEST(h3_polygon_to_cells(
        format(
          '((%s,%s),(%s,%s),(%s,%s),(%s,%s))',
          b.min_lon, b.min_lat,
          b.max_lon, b.min_lat,
          b.max_lon, b.max_lat,
          b.min_lon, b.max_lat
        )::polygon,
        $4::int
      )) AS vc
      FROM bbox b
    ),
    -- Roll up res-12 stats to target resolution, filtered by viewport + time_bin.
    -- h3_cell_to_parent is a fast bit-shift; the (time_bin, h3_index) index makes
    -- the time_bin filter the primary access path.
    agg AS (
      SELECT
        h3_cell_to_parent(s.h3_index::h3index, $4::int) AS cell,
        SUM(s.n)          AS n,
        SUM(s.sum_speed)  AS sum_speed,
        tdigest(s.t_digest_state) AS td
      FROM kalamaps_h3_stats s
      WHERE s.time_bin = $5::smallint
        ${dirFilter}
        AND h3_cell_to_parent(s.h3_index::h3index, $4::int) = ANY(
            ARRAY(SELECT vc FROM viewport_cells)
        )
      GROUP BY 1
    ),
    cells_geom AS (
      SELECT
        agg.cell::text                                             AS h3_index,
        agg.n,
        ROUND((agg.sum_speed / NULLIF(agg.n, 0))::numeric, 1)    AS mean_speed,
        (SELECT tdigest_percentile(t, 0.5)
         FROM (VALUES (agg.td)) v(t))                            AS p50,
        ST_Transform(h3_cell_to_boundary(agg.cell), 3857)        AS geom
      FROM agg
      WHERE agg.n > 0
    ),
    mvt_geom AS (
      SELECT
        ST_AsMVTGeom(geom, (SELECT bbox_3857 FROM tile_env), 4096, 64, true) AS geom,
        h3_index,
        n::int         AS n,
        mean_speed::float AS mean_speed,
        p50::float     AS p50
      FROM cells_geom
      WHERE geom IS NOT NULL
    )
    SELECT ST_AsMVT(mvt_geom.*, 'h3_stats', 4096) AS mvt
    FROM mvt_geom
  `;

	const queryParams = [z, x, y, resolution, timeBin];

	const client = await pool.connect();
	try {
		logger.debug(`H3 heatmap tile [${z}/${x}/${y}] res=${resolution} time_bin=${timeBin}${directionBin !== null ? ` dir=${directionBin}` : ''}`);
		const result = await client.query(sql, queryParams);

		const mvtData = result.rows[0]?.mvt;
		if (!mvtData) {
			return new Response(null, { status: 204 });
		}

		return new Response(mvtData, {
			status: 200,
			headers: {
				'Content-Type': 'application/x-protobuf',
				'Cache-Control': 'public, max-age=300'
			}
		});
	} catch (err: any) {
		logger.error('H3 heatmap tile error', {
			error: err.message,
			hint: err.hint,
			z,
			x,
			y,
			resolution,
			timeBin
		});
		throw error(500, 'Failed to generate H3 heatmap tile');
	} finally {
		client.release();
	}
}
