import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import pg from 'pg';
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';
import { zoomToResolution } from '$lib/server/h3Resolution';

const pool = new pg.Pool(dbConfig);

function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
}

/** Map display resolution to the pre-computed parent column name in mat views. */
function cellCol(res: number): string {
	if (res <= 4) return 'cell_r4';
	if (res <= 6) return 'cell_r6';
	if (res <= 8) return 'cell_r8';
	if (res <= 10) return 'cell_r10';
	return 'cell_r12';
}

/**
 * GET /api/h3-cells/[z]/[x]/[y]
 *
 * Returns [{h3_index, n, mean_speed, p10, p50, p90}] JSON for the given tile.
 * DeckGL H3HexagonLayer computes hex geometry client-side — no PostGIS geometry work.
 *
 * Routing logic (6 paths, all indexed):
 *   collapse=all,  dir=null → kalamaps_h3_stats_all           (indexed on cell_rX)
 *   collapse=all,  dir=N    → kalamaps_h3_stats_by_dir         (indexed on dir+cell_rX)
 *   collapse=day,  dir=null → kalamaps_h3_stats_24h            (indexed on hour+cell_rX)
 *   collapse=day,  dir=N    → kalamaps_h3_stats_24h_by_dir     (indexed on hour+dir+cell_rX)
 *   collapse=none, dir=null → kalamaps_h3_stats base table     ((time_bin,h3_index) index)
 *   collapse=none, dir=N    → kalamaps_h3_stats base table     ((time_bin,dir,h3_index) index)
 */
export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const z = parseInt(params.z!);
	const x = parseInt(params.x!);
	const y = parseInt(params.y!);

	if (isNaN(z) || isNaN(x) || isNaN(y)) throw error(400, 'Invalid tile coordinates');

	const timeBinParam = url.searchParams.get('time_bin');
	const timeBin = timeBinParam !== null ? parseInt(timeBinParam) : currentHourOfWeek();

	const collapseParam = url.searchParams.get('collapse');
	const collapse: 'none' | 'day' | 'all' =
		collapseParam === 'day' ? 'day' : collapseParam === 'all' ? 'all' : 'none';

	const directionBinParam = url.searchParams.get('direction_bin');
	const directionBin = directionBinParam !== null ? parseInt(directionBinParam) : null;

	const resolutionParam = url.searchParams.get('resolution');
	const resolution =
		resolutionParam !== null
			? Math.max(4, Math.min(12, parseInt(resolutionParam)))
			: zoomToResolution(z);

	if (collapse !== 'all') {
		const maxBin = collapse === 'day' ? 23 : 167;
		if (isNaN(timeBin) || timeBin < 0 || timeBin > maxBin)
			throw error(400, `Invalid time_bin: must be 0-${maxBin}`);
	}
	if (directionBin !== null && (isNaN(directionBin) || directionBin < 0 || directionBin > 11))
		throw error(400, 'Invalid direction_bin: must be 0-11');

	const col = cellCol(resolution);

	// --- Build SQL ---
	// The viewport CTE is shared. Only the agg source + WHERE clause differs per path.
	// direction_bin is validated above, so direct interpolation is safe.
	const dirFilter =
		directionBin !== null ? `AND s.direction_bin = ${directionBin}::smallint` : '';

	let aggCte: string;
	let queryParams: (number)[];

	if (collapse === 'all' && directionBin === null) {
		// Path 1: mat view, no time/dir filter
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_all" s
      WHERE s.${col} = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution];
	} else if (collapse === 'all' && directionBin !== null) {
		// Path 2: by_dir mat view, filter by direction
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_by_dir" s
      WHERE s.direction_bin = ${directionBin}::smallint
        AND s.${col} = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution];
	} else if (collapse === 'day' && directionBin === null) {
		// Path 3: 24h mat view, filter by hour_of_day
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_24h" s
      WHERE s.hour_of_day = $5::smallint
        AND s.${col} = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution, timeBin];
	} else if (collapse === 'day' && directionBin !== null) {
		// Path 4: 24h_by_dir mat view
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_24h_by_dir" s
      WHERE s.hour_of_day = $5::smallint
        AND s.direction_bin = ${directionBin}::smallint
        AND s.${col} = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution, timeBin];
	} else {
		// Path 5+6: base table (none mode) — uses (time_bin, [direction_bin,] h3_index) index.
		// Cells with n < MIN_POINTS fall back to the parent resolution (resolution - 2).
		const fallbackRes = Math.max(resolution - 2, 4);
		const minPoints = 30;
		aggCte = `
    agg AS (
      SELECT h3_cell_to_parent(s.h3_index::h3index, $4::int) AS cell,
             SUM(s.n)::bigint AS n, SUM(s.sum_speed) AS sum_speed,
             tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats" s
      WHERE s.time_bin = $5::smallint
        ${dirFilter}
        AND h3_cell_to_parent(s.h3_index::h3index, $4::int) = ANY(
            ARRAY(SELECT vc FROM viewport_cells)
        )
      GROUP BY 1
    ),
    fallback_agg AS (
      SELECT h3_cell_to_parent(s.h3_index::h3index, ${fallbackRes}::int) AS cell,
             SUM(s.n)::bigint AS n, SUM(s.sum_speed) AS sum_speed,
             tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats" s
      WHERE s.time_bin = $5::smallint
        ${dirFilter}
        AND h3_cell_to_parent(s.h3_index::h3index, $4::int) = ANY(
            ARRAY(SELECT cell FROM agg WHERE n < ${minPoints})
        )
      GROUP BY 1
    ),
    combined AS (
      SELECT cell, n, sum_speed, td FROM agg WHERE n >= ${minPoints}
      UNION ALL
      SELECT cell, n, sum_speed, td FROM fallback_agg
    )`;
		queryParams = [z, x, y, resolution, timeBin];
	}

	const sql = `
    WITH tile_env AS (
      SELECT ST_Transform(ST_TileEnvelope($1::int, $2::int, $3::int), 4326) AS bbox_4326
    ),
    bbox AS (
      SELECT ST_XMin(bbox_4326) AS min_lon, ST_YMin(bbox_4326) AS min_lat,
             ST_XMax(bbox_4326) AS max_lon, ST_YMax(bbox_4326) AS max_lat
      FROM tile_env
    ),
    viewport_cells AS (
      SELECT vc
      FROM bbox b,
           h3_polygon_to_cells(
             format('((%s,%s),(%s,%s),(%s,%s),(%s,%s))',
               b.min_lon, b.min_lat, b.max_lon, b.min_lat,
               b.max_lon, b.max_lat, b.min_lon, b.max_lat
             )::polygon,
             ARRAY[]::polygon[],
             $4::int
           ) AS vc
    ),
    ${aggCte}
    SELECT
      cell::text                                              AS h3_index,
      n::int                                                  AS n,
      ROUND((sum_speed / NULLIF(n, 0))::numeric, 1)::float   AS mean_speed,
      (SELECT tdigest_percentile(t, 0.1) FROM (VALUES (td)) v(t))::float AS p10,
      (SELECT tdigest_percentile(t, 0.5) FROM (VALUES (td)) v(t))::float AS p50,
      (SELECT tdigest_percentile(t, 0.9) FROM (VALUES (td)) v(t))::float AS p90
    FROM ${collapse === 'none' ? 'combined' : 'agg'}
    WHERE n > 0
  `;

	const cacheControl = collapse === 'all' ? 'public, max-age=3600' : 'public, max-age=300';

	const client = await pool.connect();
	try {
		logger.debug(
			`H3 cells [${z}/${x}/${y}] res=${resolution} collapse=${collapse}${directionBin !== null ? ` dir=${directionBin}` : ''}`
		);
		const result = await client.query(sql, queryParams);
		return new Response(JSON.stringify(result.rows), {
			status: 200,
			headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl }
		});
	} catch (err: any) {
		logger.error('H3 cells tile error', { error: err.message, hint: err.hint, z, x, y });
		throw error(500, 'Failed to generate H3 cells');
	} finally {
		client.release();
	}
}
