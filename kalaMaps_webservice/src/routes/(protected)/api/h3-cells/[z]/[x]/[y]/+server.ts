import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { zoomToResolution } from '$lib/server/h3Resolution';

// AUTHZ (by design): session-gated, NOT device-gated. Reads the device-blind h3
// aggregates (all devices folded together) — a shared fleet-wide statistical
// resource, intentionally not per-tenant. Any authenticated session is entitled.
import { kmQuery, kmQueryLong } from '$lib/server/storage/kalamapsDb';

function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
}

// Mode resolution: light is the default; heavy is opt-in via km_settings.
// Cached briefly so a tile burst doesn't issue N settings reads.
let cachedMode: 'heavy' | 'light' = 'light';
let cachedAt = 0;
const MODE_TTL_MS = 5_000;
async function resolveMode(): Promise<'heavy' | 'light'> {
	const now = Date.now();
	if (now - cachedAt < MODE_TTL_MS) return cachedMode;
	const r = await kmQuery("SELECT value FROM km_settings WHERE key = 'fuposta.h3_mode'");
	const v = r.rows[0]?.value;
	cachedMode = v === 'heavy' ? 'heavy' : 'light';
	cachedAt = now;
	return cachedMode;
}

// Resolutions materialised in km_h3_agg_all (must match the ingestor's ALL_ROLLUP_RES).
const ALL_ROLLUP_RES = new Set([2, 4, 6, 8, 10]);
const BYDIR_ROLLUP_RES = new Set([10]);

/**
 * GET /api/h3-cells/[z]/[x]/[y]
 *
 * Returns [{h3_index, n, mean_speed, p10, p50, p90}] JSON for the given tile.
 * DeckGL H3HexagonLayer computes hex geometry client-side — no PostGIS geometry work.
 *
 * Reads the live, device/server-blind km_h3_agg (h3@res12, hour-of-day, dir) and its
 * coarse rollups km_h3_agg_all / km_h3_agg_by_dir. The 12h matview-refresh model is gone:
 * the ingestor UPSERTs all of these per tick, so new cells appear within one tick.
 *
 * Mean is sum_speed / t (time-weighted km/h). n stays the fix count and is the gate.
 * In light mode the none-collapse (168 time-of-week) silently degrades to day(24); the
 * exact week-hour view is a heavy-only feature.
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
	let collapse: 'none' | 'day' | 'all' =
		collapseParam === 'day' ? 'day' : collapseParam === 'all' ? 'all' : 'none';

	const directionBinParam = url.searchParams.get('direction_bin');
	const directionBin = directionBinParam !== null ? parseInt(directionBinParam) : null;

	const resolutionParam = url.searchParams.get('resolution');
	const resolution =
		resolutionParam !== null
			? Math.max(2, Math.min(12, parseInt(resolutionParam)))
			: zoomToResolution(z);

	const AGG = 'km_h3_agg';
	const STATS = 'km_h3_stats';
	const ALL = 'km_h3_agg_all';
	const BYDIR = 'km_h3_agg_by_dir';
	const usePreroll = true;

	// Speed band (km/h): the returned `occ` (occupancy seconds) counts only time spent moving
	// inside [speed_floor, speed_ceil]. The tdigest is time-weighted, so
	// occ = t · (pctof(ceil) − pctof(floor)). floor 0 + ceil ≥ 200 → total occupancy (the
	// ceiling is open-ended at 200).
	const floorParam = parseFloat(url.searchParams.get('speed_floor') ?? '0');
	const ceilParam = parseFloat(url.searchParams.get('speed_ceil') ?? '200');
	const speedFloor = Number.isFinite(floorParam) ? Math.max(0, Math.min(200, floorParam)) : 0;
	const speedCeil = Number.isFinite(ceilParam)
		? Math.max(speedFloor, Math.min(200, ceilParam))
		: 200;

	// Accel severity threshold (m/s²) for the symmetric hard-accel/hard-brake shares, read
	// from the 0-centered signed accel tdigest (clamp ±15): brake = pctof(-thresh),
	// accel = 1 − pctof(+thresh). One knob, both sides — the digest makes it query-time.
	const threshParam = parseFloat(url.searchParams.get('accel_thresh') ?? '2.5');
	const accelThresh = Number.isFinite(threshParam) ? Math.max(0.5, Math.min(15, threshParam)) : 2.5;

	// Density floor (fix count per cell). Cells thinner than this are single-pass noise at
	// any zoom, so they are dropped HERE — never shipped to the browser to be filtered there.
	const minNParam = parseInt(url.searchParams.get('min_n') ?? '5');
	const minN = Number.isFinite(minNParam) ? Math.max(1, Math.min(1000, minNParam)) : 5;

	if (collapse !== 'all') {
		const maxBin = collapse === 'day' ? 23 : 167;
		if (isNaN(timeBin) || timeBin < 0 || timeBin > maxBin)
			throw error(400, `Invalid time_bin: must be 0-${maxBin}`);
	}
	if (directionBin !== null && (isNaN(directionBin) || directionBin < 0 || directionBin > 11))
		throw error(400, 'Invalid direction_bin: must be 0-11');

	// Light-mode silent degrade: km_h3_stats is empty in light, so none-collapse falls back
	// to day(24). timeBin 0-167 → hour 0-23.
	const mode = await resolveMode();
	const hour = timeBin % 24;
	if (collapse === 'none' && mode === 'light') collapse = 'day';

	// --- Build the agg CTE ---
	// direction_bin / hour / resolution are validated above, so direct interpolation is safe.
	const dirFilter = directionBin !== null ? `AND direction_bin = ${directionBin}::smallint` : '';
	let aggCte: string;
	let queryParams: number[];
	// h3_polygon_to_cells throws on huge low-zoom polygons (a quarter-world at res2). The
	// coarse all-rollups (res ≤ 6) are tiny tables, so for them we filter by cell-CENTRE within
	// the tile bbox instead of enumerating viewport cells — equivalent (both are centre-based)
	// and robust at world zoom. Paths that still enumerate viewport cells set usesViewport.
	const ROLLUP_BBOX_MAX_RES = 6;
	let usesViewport = true;

	// Query-time parent rollup of km_h3_agg (the 'all' non-preroll and 'day' paths).
	// The parent predicate must stay in h3index space: idx_km_h3_agg_hour_r8/_r10
	// index h3_cell_to_parent(h3_index::h3index, N) — an extra ::bigint cast is a
	// different expression, forfeits the index and heap-scans the table (this was
	// the tile statement-timeout). res 12 compares the bigint column itself (PK).
	function aggRollupCte(extraFilter: string): string {
		const parent =
			resolution === 12
				? 's.h3_index'
				: `h3_cell_to_parent(s.h3_index::h3index, ${resolution}::int)`;
		const cellOut = resolution === 12 ? 's.h3_index::h3index' : parent;
		const vcCast = resolution === 12 ? '::bigint' : '';
		return `
    agg AS (
      SELECT ${cellOut} AS cell, SUM(s.n)::bigint AS n, SUM(s.t) AS t,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td,
             tdigest(s.a_digest_state) AS ad
      FROM ${AGG} s
      WHERE ${parent} = ANY(ARRAY(SELECT vc${vcCast} FROM viewport_cells))
        ${dirFilter}
        ${extraFilter}
      GROUP BY 1
    )`;
	}

	if (usePreroll && collapse === 'all' && directionBin === null && ALL_ROLLUP_RES.has(resolution)) {
		if (resolution <= ROLLUP_BBOX_MAX_RES) {
			// Coarse rollup: centre-in-bbox filter, no h3_polygon_to_cells (works at world zoom).
			// h3_cell_to_lat_lng returns point(lng, lat).
			aggCte = `
    agg AS (
      SELECT cell::h3index AS cell, n::bigint AS n, t AS t,
             sum_speed AS sum_speed, t_digest_state AS td, a_digest_state AS ad
      FROM (
        SELECT cell, n, t, sum_speed, t_digest_state, a_digest_state,
               h3_cell_to_lat_lng(cell::h3index) AS ll
        FROM ${ALL} WHERE resolution = ${resolution}::smallint
      ) a, bbox b
      WHERE (a.ll)[0] BETWEEN b.min_lon AND b.max_lon
        AND (a.ll)[1] BETWEEN b.min_lat AND b.max_lat
    )`;
			usesViewport = false;
		} else {
			// Finer rollup (res 8/10): enumerate viewport cells + PK match (fast at higher zoom).
			aggCte = `
    agg AS (
      SELECT cell::h3index AS cell, n::bigint AS n, t AS t,
             sum_speed AS sum_speed, t_digest_state AS td, a_digest_state AS ad
      FROM ${ALL}
      WHERE resolution = ${resolution}::smallint
        AND cell = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
    )`;
		}
		// resolution is interpolated above (not a bind param); only z/x/y are $1-$3.
		queryParams = [z, x, y];
	} else if (
		usePreroll &&
		collapse === 'all' &&
		directionBin !== null &&
		BYDIR_ROLLUP_RES.has(resolution)
	) {
		// Direct by-dir rollup read (resolution 10 only). t-digest/accel not stored here; clients
		// using p10/p50/p90 with a dir filter at r10 get null percentiles (acceptable: the dir
		// view is a directional speed read, not a distribution view).
		aggCte = `
    agg AS (
      SELECT cell::h3index AS cell, n::bigint AS n, t AS t,
             sum_speed AS sum_speed, NULL::tdigest AS td, NULL::tdigest AS ad
      FROM ${BYDIR}
      WHERE resolution = 10::smallint AND direction_bin = ${directionBin}::smallint
        AND cell = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
    )`;
		queryParams = [z, x, y];
	} else if (collapse === 'all') {
		// res 12 or non-pre-rolled grain: aggregate km_h3_agg at query time.
		aggCte = aggRollupCte('');
		queryParams = [z, x, y];
	} else if (collapse === 'day') {
		// Same rollup with the hour filter; idx_km_h3_agg_hour_r8/_r10 cover res 8/10
		// directly, res 12 reads h3_index, res ≤ 6 falls back to a heap scan
		// (acceptable for the small viewport at low zoom).
		aggCte = aggRollupCte('AND s.hour_of_day = $4::smallint');
		queryParams = [z, x, y, hour];
	} else {
		// collapse === 'none' && mode === 'heavy': read the fine head km_h3_stats with the
		// 168 time_bin filter. n<MIN_POINTS cells fall back to parent resolution (res-2),
		// the same density fallback the old endpoint used.
		const fallbackRes = Math.max(resolution - 2, 4);
		const minPoints = 30;
		const parent = `h3_cell_to_parent(s.h3_index::h3index, ${resolution}::int)::bigint`;
		const fbParent = `h3_cell_to_parent(s.h3_index::h3index, ${fallbackRes}::int)::bigint`;
		aggCte = `
    agg AS (
      SELECT ${parent}::h3index AS cell, SUM(s.n)::bigint AS n, SUM(s.t) AS t,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td,
             tdigest(s.a_digest_state) AS ad
      FROM ${STATS} s
      WHERE s.time_bin = $4::smallint
        ${dirFilter}
        AND ${parent} = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
      GROUP BY 1
    ),
    fallback_agg AS (
      SELECT ${fbParent}::h3index AS cell, SUM(s.n)::bigint AS n, SUM(s.t) AS t,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td,
             tdigest(s.a_digest_state) AS ad
      FROM ${STATS} s
      WHERE s.time_bin = $4::smallint
        ${dirFilter}
        AND ${parent} = ANY(ARRAY(SELECT cell::bigint FROM agg WHERE n < ${minPoints}))
      GROUP BY 1
    ),
    combined AS (
      SELECT cell, n, t, sum_speed, td, ad FROM agg WHERE n >= ${minPoints}
      UNION ALL
      SELECT cell, n, t, sum_speed, td, ad FROM fallback_agg
    )`;
		queryParams = [z, x, y, timeBin];
	}

	const fromCte = collapse === 'none' ? 'combined' : 'agg';
	const sql = `
    WITH tile_env AS (
      SELECT ST_Transform(ST_TileEnvelope($1::int, $2::int, $3::int), 4326) AS bbox_4326
    ),
    bbox AS (
      SELECT ST_XMin(bbox_4326) AS min_lon, ST_YMin(bbox_4326) AS min_lat,
             ST_XMax(bbox_4326) AS max_lon, ST_YMax(bbox_4326) AS max_lat
      FROM tile_env
    ),
    ${
			usesViewport
				? `viewport_cells AS (
      SELECT vc
      FROM bbox b,
           h3_polygon_to_cells(
             format('((%s,%s),(%s,%s),(%s,%s),(%s,%s))',
               b.min_lon, b.min_lat, b.max_lon, b.min_lat,
               b.max_lon, b.max_lat, b.min_lon, b.max_lat
             )::polygon,
             ARRAY[]::polygon[],
             ${resolution}::int
           ) AS vc
    ),`
				: ''
		}
    ${aggCte}
    SELECT
      cell::text                                                AS h3_index,
      n::int                                                    AS n,
      ROUND((sum_speed / NULLIF(t, 0))::numeric, 1)::float      AS mean_speed,
      ROUND((t * (
        (CASE WHEN ${speedCeil} >= 200 THEN 1
              ELSE COALESCE((SELECT tdigest_percentile_of(t_d, ${speedCeil}) FROM (VALUES (td)) v(t_d)), 1) END)
        -
        (CASE WHEN ${speedFloor} <= 0 THEN 0
              ELSE COALESCE((SELECT tdigest_percentile_of(t_d, ${speedFloor}) FROM (VALUES (td)) v(t_d)), 0) END)
      ))::numeric, 0)::float                                    AS occ,
      ROUND((1 - COALESCE(
        (SELECT tdigest_percentile_of(a_d, ${accelThresh}) FROM (VALUES (ad)) v(a_d)), 1))::numeric, 4)::float AS accel_share,
      ROUND(COALESCE(
        (SELECT tdigest_percentile_of(a_d, ${-accelThresh}) FROM (VALUES (ad)) v(a_d)), 0)::numeric, 4)::float AS brake_share,
      (SELECT tdigest_percentile(t_d, 0.1) FROM (VALUES (td)) v(t_d))::float AS p10,
      (SELECT tdigest_percentile(t_d, 0.5) FROM (VALUES (td)) v(t_d))::float AS p50,
      (SELECT tdigest_percentile(t_d, 0.9) FROM (VALUES (td)) v(t_d))::float AS p90
    FROM ${fromCte}
    WHERE n >= ${minN}
  `;

	const cacheControl = collapse === 'all' ? 'public, max-age=3600' : 'public, max-age=300';

	try {
		logger.debug(
			`H3 cells [${z}/${x}/${y}] res=${resolution} collapse=${collapse} mode=${mode}${directionBin !== null ? ` dir=${directionBin}` : ''}`
		);
		// kmQueryLong → kalamaps_db, with SET LOCAL statement_timeout=30s + work_mem
		const result = await kmQueryLong(sql, queryParams);
		return new Response(JSON.stringify(result.rows), {
			status: 200,
			headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl }
		});
	} catch (err) {
		const pgErr = err as { message?: string; hint?: string };
		// h3_polygon_to_cells throws a domain error on extreme viewports (e.g. a quarter-world
		// polygon at world zoom). That's not a server fault — there are simply no tileable cells
		// for that viewport, so return an empty tile rather than 500ing the map.
		if (pgErr.hint?.includes('h3geo.org') || /h3/i.test(pgErr.message ?? '')) {
			logger.debug('H3 cells: untileable viewport, returning empty', { z, x, y, res: resolution });
			return new Response('[]', {
				status: 200,
				headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl }
			});
		}
		logger.error('H3 cells tile error', { error: pgErr.message, hint: pgErr.hint, z, x, y });
		throw error(500, 'Failed to generate H3 cells');
	}
}
