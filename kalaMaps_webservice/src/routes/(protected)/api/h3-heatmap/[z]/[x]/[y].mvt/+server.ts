import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import pg from 'pg';
import { dbConfig } from '$lib/config';
import { logger } from '$lib/logger';

const pool = new pg.Pool(dbConfig);

function zoomToResolution(z: number): number {
	if (z < 5) return 4;
	if (z < 8) return 6;
	if (z < 11) return 8;
	if (z < 14) return 10;
	return 12;
}

function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
}

function cellCol(res: number): string {
	if (res <= 4) return 'cell_r4';
	if (res <= 6) return 'cell_r6';
	if (res <= 8) return 'cell_r8';
	if (res <= 10) return 'cell_r10';
	return 'cell_r12';
}

/**
 * GET /api/h3-heatmap/[z]/[x]/[y].mvt
 *
 * Legacy MVT endpoint (kept for compatibility). Same 6-path routing as h3-cells.
 * Prefer /api/h3-cells for new consumers (no PostGIS geometry overhead).
 */
export async function GET(event: RequestEvent) {
	const { params, url } = event;

	const z = parseInt(params.z!);
	const x = parseInt(params.x!);
	const y = parseInt(params.y!.replace('.mvt', ''));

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
	const dirFilter =
		directionBin !== null ? `AND s.direction_bin = ${directionBin}::smallint` : '';

	let aggCte: string;
	let queryParams: number[];

	if (collapse === 'all' && directionBin === null) {
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_all" s
      WHERE s.${col} = ANY(ARRAY(SELECT vc::text FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution];
	} else if (collapse === 'all' && directionBin !== null) {
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_by_dir" s
      WHERE s.direction_bin = ${directionBin}::smallint
        AND s.${col} = ANY(ARRAY(SELECT vc::text FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution];
	} else if (collapse === 'day' && directionBin === null) {
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_24h" s
      WHERE s.hour_of_day = $5::smallint
        AND s.${col} = ANY(ARRAY(SELECT vc::text FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution, timeBin];
	} else if (collapse === 'day' && directionBin !== null) {
		aggCte = `
    agg AS (
      SELECT s.${col}::h3index AS cell, SUM(s.n)::bigint AS n,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td
      FROM "kalaMaps_h3_Stats_24h_by_dir" s
      WHERE s.hour_of_day = $5::smallint
        AND s.direction_bin = ${directionBin}::smallint
        AND s.${col} = ANY(ARRAY(SELECT vc::text FROM viewport_cells))
      GROUP BY 1
    )`;
		queryParams = [z, x, y, resolution, timeBin];
	} else {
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
    )`;
		queryParams = [z, x, y, resolution, timeBin];
	}

	const sql = `
    WITH tile_env AS (
      SELECT
        ST_TileEnvelope($1::int, $2::int, $3::int)                     AS bbox_3857,
        ST_Transform(ST_TileEnvelope($1::int, $2::int, $3::int), 4326) AS bbox_4326
    ),
    bbox AS (
      SELECT ST_XMin(bbox_4326) AS min_lon, ST_YMin(bbox_4326) AS min_lat,
             ST_XMax(bbox_4326) AS max_lon, ST_YMax(bbox_4326) AS max_lat,
             bbox_3857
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
    ,cells_geom AS (
      SELECT
        agg.cell::text                                             AS h3_index,
        agg.n,
        ROUND((agg.sum_speed / NULLIF(agg.n, 0))::numeric, 1)    AS mean_speed,
        (SELECT tdigest_percentile(t, 0.5) FROM (VALUES (agg.td)) v(t)) AS p50,
        ST_Transform(ST_SetSRID(h3_cell_to_boundary(agg.cell)::geometry, 4326), 3857) AS geom
      FROM agg WHERE agg.n > 0
    ),
    mvt_geom AS (
      SELECT
        ST_AsMVTGeom(geom, (SELECT bbox_3857 FROM tile_env), 4096, 64, true) AS geom,
        h3_index, n::int AS n, mean_speed::float AS mean_speed, p50::float AS p50
      FROM cells_geom WHERE geom IS NOT NULL
    )
    SELECT ST_AsMVT(mvt_geom.*, 'h3_stats', 4096) AS mvt FROM mvt_geom
  `;

	const cacheControl = collapse === 'all' ? 'public, max-age=3600' : 'public, max-age=300';

	const client = await pool.connect();
	try {
		logger.debug(
			`H3 heatmap tile [${z}/${x}/${y}] res=${resolution} time_bin=${timeBin} collapse=${collapse}${directionBin !== null ? ` dir=${directionBin}` : ''}`
		);
		const result = await client.query(sql, queryParams);
		const mvtData = result.rows[0]?.mvt;
		if (!mvtData) return new Response(null, { status: 204 });
		return new Response(mvtData, {
			status: 200,
			headers: { 'Content-Type': 'application/x-protobuf', 'Cache-Control': cacheControl }
		});
	} catch (err: any) {
		logger.error('H3 heatmap tile error', { error: err.message, hint: err.hint, z, x, y });
		throw error(500, 'Failed to generate H3 heatmap tile');
	} finally {
		client.release();
	}
}
