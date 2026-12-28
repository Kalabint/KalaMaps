import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';
import { logger } from '$lib/logger';
import { zoomToResolution } from '$lib/shared/h3Resolution';

// AUTHZ: reads the device-blind h3 aggregates (all devices folded together), so it needs
// a device grant (admins pass). Cache-Control is private so a shared cache cannot hand a
// granted user's tile to someone without a grant.
import { kmQuery, kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { clientGone } from '$lib/server/clientGone';
import { requireStatsAccess } from '$lib/server/security/permissions';

function currentHourOfWeek(): number {
	const d = new Date();
	return ((d.getDay() + 6) % 7) * 24 + d.getHours();
}

// Mode resolution: light is the default; heavy is opt-in via km_settings. With it, whether
// the hour rollup may be read: its comment says 'ready' once the ingestor has filled it.
// Cached briefly so a tile burst doesn't issue N settings reads.
let cached: { mode: 'heavy' | 'light'; byHour: boolean } = { mode: 'light', byHour: false };
let cachedAt = 0;
const STATE_TTL_MS = 5_000;
async function resolveState(): Promise<typeof cached> {
	const now = Date.now();
	if (now - cachedAt < STATE_TTL_MS) return cached;
	const r = await kmQuery(
		`SELECT (SELECT value FROM km_settings WHERE key = 'fuposta.h3_mode') AS value,
		        obj_description(to_regclass('km_h3_agg_by_hour'), 'pg_class') AS by_hour`
	);
	const row = r.rows[0];
	cached = { mode: row?.value === 'heavy' ? 'heavy' : 'light', byHour: row?.by_hour === 'ready' };
	cachedAt = now;
	return cached;
}

// Resolutions materialised in km_h3_agg_all (must match the ingestor's ALL_ROLLUP_RES).
const ALL_ROLLUP_RES = new Set([2, 4, 6, 8, 10]);
// Resolutions materialised in km_h3_agg_by_hour. From res 8 on the (hour, parent) indexes of
// km_h3_agg carry the hour view, and a rollup would be large.
const HOUR_ROLLUP_RES = new Set([2, 4, 6]);

/**
 * GET /api/h3-cells/[z]/[x]/[y]
 *
 * Returns [{h3_index, n, mean_speed, p10, p50, p90}] JSON for the given tile.
 * DeckGL H3HexagonLayer computes hex geometry client-side — no PostGIS geometry work.
 *
 * Reads the live, device/server-blind km_h3_agg (h3@res12, hour-of-day, dir) and its
 * coarse rollups km_h3_agg_all and km_h3_agg_by_hour. All directions together: a bin id names a direction only
 * within its own cell, so there is no map-wide filter by id. The 12h matview-refresh model is gone:
 * the ingestor UPSERTs all of these per tick, so new cells appear within one tick.
 *
 * Mean is sum_speed / t (time-weighted km/h). n stays the fix count and is the gate.
 * In light mode the none-collapse (168 time-of-week) silently degrades to day(24); the
 * exact week-hour view is a heavy-only feature.
 */
export async function GET(event: RequestEvent) {
	await requireStatsAccess(event.locals);
	const { params, url } = event;

	const z = parseInt(params.z!);
	const x = parseInt(params.x!);
	const y = parseInt(params.y!);

	if (isNaN(z) || isNaN(x) || isNaN(y)) throw error(400, 'Invalid tile coordinates');

	const collapseParam = url.searchParams.get('collapse');
	let collapse: 'none' | 'day' | 'all' =
		collapseParam === 'day' ? 'day' : collapseParam === 'all' ? 'all' : 'none';

	const timeBinParam = url.searchParams.get('time_bin');
	const nowBin = collapse === 'day' ? currentHourOfWeek() % 24 : currentHourOfWeek();
	const timeBin = timeBinParam !== null ? parseInt(timeBinParam) : nowBin;

	const resolutionParam = url.searchParams.get('resolution');
	const resolution =
		resolutionParam !== null
			? Math.max(2, Math.min(12, parseInt(resolutionParam)))
			: zoomToResolution(z);

	const AGG = 'km_h3_agg';
	const STATS = 'km_h3_stats';
	const ALL = 'km_h3_agg_all';
	const BY_HOUR = 'km_h3_agg_by_hour';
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

	// Light-mode silent degrade: km_h3_stats is empty in light, so none-collapse falls back
	// to day(24). timeBin 0-167 → hour 0-23.
	const { mode, byHour } = await resolveState();
	const hour = timeBin % 24;
	if (collapse === 'none' && mode === 'light') collapse = 'day';

	// --- Build the agg CTE ---
	// hour / resolution are validated above, so direct interpolation is safe.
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
        ${extraFilter}
      GROUP BY 1
    )`;
	}

	// Coarse rollup: centre-in-bbox filter, no h3_polygon_to_cells (works at world zoom).
	// h3_cell_to_latlng returns point(lng, lat).
	function bboxRollupCte(table: string, filter: string): string {
		return `
    agg AS (
      SELECT cell::h3index AS cell, n::bigint AS n, t AS t,
             sum_speed AS sum_speed, t_digest_state AS td, a_digest_state AS ad
      FROM (
        SELECT cell, n, t, sum_speed, t_digest_state, a_digest_state,
               h3_cell_to_latlng(cell::h3index) AS ll
        FROM ${table} WHERE ${filter}
      ) a, bbox b
      WHERE (a.ll)[0] BETWEEN b.min_lon AND b.max_lon
        AND (a.ll)[1] BETWEEN b.min_lat AND b.max_lat
    )`;
	}

	if (usePreroll && collapse === 'all' && ALL_ROLLUP_RES.has(resolution)) {
		if (resolution <= ROLLUP_BBOX_MAX_RES) {
			aggCte = bboxRollupCte(ALL, `resolution = ${resolution}::smallint`);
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
	} else if (collapse === 'day' && byHour && HOUR_ROLLUP_RES.has(resolution)) {
		aggCte = bboxRollupCte(
			BY_HOUR,
			`resolution = ${resolution}::smallint AND hour_of_day = ${hour}::smallint`
		);
		usesViewport = false;
		queryParams = [z, x, y];
	} else if (collapse === 'all') {
		// res 12 or non-pre-rolled grain: aggregate km_h3_agg at query time.
		aggCte = aggRollupCte('');
		queryParams = [z, x, y];
	} else if (collapse === 'day') {
		// Same rollup with the hour filter; idx_km_h3_agg_hour_r8/_r10 cover res 8/10
		// directly, res 12 reads h3_index. Res ≤ 6 gets here only until km_h3_agg_by_hour
		// is filled, and reads the hour's rows of the whole table.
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
        AND ${parent} = ANY(ARRAY(SELECT vc::bigint FROM viewport_cells))
      GROUP BY 1
    ),
    fallback_agg AS (
      SELECT ${fbParent}::h3index AS cell, SUM(s.n)::bigint AS n, SUM(s.t) AS t,
             SUM(s.sum_speed) AS sum_speed, tdigest(s.t_digest_state) AS td,
             tdigest(s.a_digest_state) AS ad
      FROM ${STATS} s
      WHERE s.time_bin = $4::smallint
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

	const cacheControl = collapse === 'all' ? 'private, max-age=3600' : 'private, max-age=300';

	const gone = clientGone(event);
	try {
		logger.debug(`H3 cells [${z}/${x}/${y}] res=${resolution} collapse=${collapse} mode=${mode}`);
		// kmQueryLong → kalamaps_db, with SET LOCAL statement_timeout=30s + work_mem
		const result = await kmQueryLong(sql, queryParams, { signal: gone.signal });
		return new Response(JSON.stringify(result.rows), {
			status: 200,
			headers: { 'Content-Type': 'application/json', 'Cache-Control': cacheControl }
		});
	} catch (err) {
		// The client dropped the tile; nobody reads the answer.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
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
	} finally {
		gone.done();
	}
}
