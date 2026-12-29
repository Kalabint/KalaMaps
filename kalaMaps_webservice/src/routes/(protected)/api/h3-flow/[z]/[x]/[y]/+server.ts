import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';

// AUTHZ: reads the device-blind h3 aggregates, so it needs a device grant (admins pass),
// same as /api/h3-cells. Cache-Control is private for the same reason.
import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { clientGone } from '$lib/server/clientGone';
import { requireStatsAccess } from '$lib/server/security/permissions';

/** Tile zooms answered: below, a tile holds more cells than a flow view reads. */
const MIN_Z = 10;
const MAX_Z = 16;
/** From this tile zoom on the cells are res 12 (with the hour), below it res 10 (all hours). */
const FINE_Z = 12;
/**
 * A bin with fewer contributions is left out, unless min_n says otherwise. One hour of the
 * day holds few of them, and the walk takes a single one where nothing better answers.
 */
const DEFAULT_MIN_N = 3;
const DEFAULT_MIN_N_HOUR = 1;

/**
 * GET /api/h3-flow/[z]/[x]/[y]?hour=0..23&min_n=
 *
 * The direction modes of the tile's cells: [[lon, lat, [[bearing, kmh, n, s, r], ...]], ...],
 * the cell centre, then per direction bin the true bearing in degrees, the mean speed by
 * distance (res 10: by time), the contribution count, the seconds per contribution (at most
 * 99) and how much the directions in the bin agree (0..1; res 10: 1). Standing time is not
 * left out here: the walk reads it from the seconds (utils/flow/swarm.ts).
 *
 * The page also sends `v`, which is ignored here: it only keeps tiles of another shape out of
 * a browser's cache (flowTileUrls).
 */
export async function GET(event: RequestEvent) {
	await requireStatsAccess(event.locals);
	const { params, url } = event;

	const z = Number(params.z);
	const x = Number(params.x);
	const y = Number(params.y);
	if (![z, x, y].every(Number.isInteger)) throw error(400, 'Invalid tile coordinates');
	if (z < MIN_Z || z > MAX_Z) throw error(400, `Tile zoom must be ${MIN_Z}-${MAX_Z}`);

	const hourParam = url.searchParams.get('hour');
	const hour = hourParam === null ? null : Number(hourParam);
	if (hour !== null && !(Number.isInteger(hour) && hour >= 0 && hour <= 23))
		throw error(400, 'hour must be 0-23');

	const fine = z >= FINE_Z;
	const byHour = fine && hour !== null;
	const minNParam = parseInt(url.searchParams.get('min_n') ?? '');
	const minN = Number.isFinite(minNParam)
		? Math.max(1, Math.min(1000, minNParam))
		: byHour
			? DEFAULT_MIN_N_HOUR
			: DEFAULT_MIN_N;

	// The fine table has each bin's own movement sums, so its bearing is the mean of what
	// was driven. The r10 rollup has none: there it is the bin's centre, from the cell's
	// own geometry (km_dir_bins), since a bin id names a direction only within its cell.
	const modes = fine
		? `
    modes AS (
      SELECT h3_index AS cell, SUM(n) AS n, SUM(t) / SUM(n) AS per_fix,
             -- the mean a car sees: by distance, not by the clock
             SUM(m2 + sum_speed * sum_speed / t) / SUM(sum_speed) AS kmh,
             degrees(atan2(SUM(sum_sin), SUM(sum_cos))) AS bearing,
             sqrt(SUM(sum_sin) ^ 2 + SUM(sum_cos) ^ 2) / SUM(t) AS r
      FROM km_h3_agg
      WHERE h3_index = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells)) AND t > 0
        ${byHour ? 'AND hour_of_day = $5::smallint' : ''}
      GROUP BY h3_index, direction_bin
      HAVING SUM(n) >= $4::int AND SUM(sum_speed) > 0
    )`
		: `
    bins AS MATERIALIZED (
      SELECT cell, direction_bin, n, sum_speed / t AS kmh, t / n AS per_fix
      FROM km_h3_agg_by_dir
      WHERE resolution = 10::smallint AND direction_bin IN (0,1,2,3,4,5,6,7,8,9,10,11)
        AND cell = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
        AND n >= $4::int AND t > 0 AND sum_speed > 0
    ),
    per_cell AS (
      SELECT cell, array_agg(direction_bin) AS ids, array_agg(n) AS ns, array_agg(kmh) AS speeds,
             array_agg(per_fix) AS per
      FROM bins GROUP BY cell
    ),
    -- one pass per cell: joining the bins back to km_dir_bins' rows costs cells x bins
    modes AS (
      SELECT p.cell, p.ns[array_position(p.ids, d.bin)] AS n,
             p.per[array_position(p.ids, d.bin)] AS per_fix,
             p.speeds[array_position(p.ids, d.bin)] AS kmh, d.centre AS bearing, 1 AS r
      FROM per_cell p CROSS JOIN LATERAL km_dir_bins(p.cell::h3index) d
      WHERE d.bin = ANY(p.ids)
    )`;

	// Every cell of the tile's polygon. At res 10 that is the list itself; at res 12 there are
	// some 150,000 a tile, nearly all never driven.
	const inTile = `
    viewport_cells AS (
      SELECT vc
      FROM bbox b,
           h3_polygon_to_cells(
             format('((%s,%s),(%s,%s),(%s,%s),(%s,%s))',
               b.min_lon, b.min_lat, b.max_lon, b.min_lat,
               b.max_lon, b.max_lat, b.min_lon, b.max_lat
             )::polygon,
             ARRAY[]::polygon[],
             10::int
           ) AS vc
    )`;
	// So at res 12 only the children of the res-10 cells the rollup knows. A child can lie
	// outside its parent's outline, hence the parents of a box some 170 m wider, and then the
	// children whose centre is in the tile. The ingest writes the rollup in the transaction that
	// writes the statistics, so a road driven for the first time shows with its chunk; only after
	// a change made past the ingest (a restore) is it missing until fuposta has rebuilt the rollup.
	const driven = `
    around AS (
      SELECT min_lon - d / cos(radians(min_lat)) AS w, min_lat - d AS s,
             max_lon + d / cos(radians(max_lat)) AS e, max_lat + d AS n
      FROM bbox, (SELECT 0.0015 AS d) pad
    ),
    parents AS (
      SELECT h3_polygon_to_cells(
               format('((%s,%s),(%s,%s),(%s,%s),(%s,%s))', w, s, e, s, e, n, w, n)::polygon,
               ARRAY[]::polygon[], 10) AS c
      FROM around
    ),
    driven AS MATERIALIZED (
      SELECT DISTINCT cell FROM km_h3_agg_by_dir
      WHERE resolution = 10::smallint AND direction_bin IN (0,1,2,3,4,5,6,7,8,9,10,11)
        AND cell = ANY(ARRAY(SELECT c::bigint FROM parents))
    ),
    viewport_cells AS (
      SELECT k.vc
      FROM driven d CROSS JOIN LATERAL h3_cell_to_children(d.cell::h3index, 12) AS k(vc),
           bbox b, LATERAL (SELECT h3_cell_to_latlng(k.vc) AS ll) c
      WHERE (c.ll)[0] >= b.min_lon AND (c.ll)[0] < b.max_lon
        AND (c.ll)[1] >= b.min_lat AND (c.ll)[1] < b.max_lat
    )`;

	const sql = `
    WITH bbox AS (
      SELECT ST_XMin(g) AS min_lon, ST_YMin(g) AS min_lat, ST_XMax(g) AS max_lon, ST_YMax(g) AS max_lat
      FROM (SELECT ST_Transform(ST_TileEnvelope($1::int, $2::int, $3::int), 4326) AS g) e
    ),
    ${fine ? driven : inTile},
    ${modes},
    cells AS (
      SELECT cell, json_agg(json_build_array(
               round(bearing::numeric + 360, 0) % 360, round(kmh::numeric, 0), n,
               round(least(per_fix, 99)::numeric, 1), round(r::numeric, 2))) AS m
      FROM modes
      GROUP BY cell
    )
    SELECT coalesce(json_agg(json_build_array(
             round((ll)[0]::numeric, 5), round((ll)[1]::numeric, 5), m))::text, '[]') AS body
    FROM (SELECT h3_cell_to_latlng(cell::h3index) AS ll, m FROM cells) c
  `;

	const queryParams = byHour ? [z, x, y, minN, hour] : [z, x, y, minN];
	const headers = {
		'Content-Type': 'application/json',
		'Cache-Control': byHour ? 'private, max-age=300' : 'private, max-age=3600'
	};

	const gone = clientGone(event);
	try {
		const result = await kmQueryLong(sql, queryParams, { signal: gone.signal });
		return new Response(result.rows[0]?.body ?? '[]', { status: 200, headers });
	} catch (err) {
		// The client dropped the tile; nobody reads the answer.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		const pgErr = err as { message?: string; code?: string };
		// 42883 undefined_function: fuposta has not created km_dir_bins yet
		if (pgErr.code === '42883') throw error(503, 'Direction bins not available yet');
		logger.error('H3 flow tile error', { error: pgErr.message, z, x, y });
		throw error(500, 'Failed to generate the flow tile');
	} finally {
		gone.done();
	}
}
