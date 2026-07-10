import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';

// AUTHZ (by design): session-gated, NOT device-gated. Reads the device-blind h3
// aggregates — same doctrine as /api/h3-cells (see that endpoint's header).
import { kmQuery } from '$lib/server/storage/kalamapsDb';

/**
 * GET /api/h3-cell-dir?h3=<hex>&resolution=10|12
 *
 * All 12 direction bins for ONE cell (the Traffic-map cell inspector's
 * windrose). Direction rollups exist only at r10 (km_h3_agg_by_dir, all-time)
 * and r12 (km_h3_agg, summed over hour_of_day) — coarser cells have no
 * per-direction data. mean_speed = sum_speed/t (time-weighted km/h), same as
 * the tile endpoint. Bins with no data are simply absent from the response.
 */
export async function GET(event: RequestEvent) {
	const { url } = event;

	const h3 = url.searchParams.get('h3') ?? '';
	if (!/^[0-9a-f]{1,16}$/i.test(h3)) throw error(400, 'Invalid h3 index');

	const resolution = parseInt(url.searchParams.get('resolution') ?? '');
	if (resolution !== 10 && resolution !== 12)
		throw error(400, 'resolution must be 10 or 12 (no direction rollup elsewhere)');

	const sql =
		resolution === 10
			? `SELECT direction_bin::int AS direction_bin, n::int AS n, t::float AS t,
             ROUND((sum_speed / NULLIF(t, 0))::numeric, 1)::float AS mean_speed
         FROM km_h3_agg_by_dir
         WHERE resolution = 10::smallint AND cell = $1::h3index::bigint
         ORDER BY direction_bin`
			: `SELECT direction_bin::int AS direction_bin, SUM(n)::int AS n, SUM(t)::float AS t,
             ROUND((SUM(sum_speed) / NULLIF(SUM(t), 0))::numeric, 1)::float AS mean_speed
         FROM km_h3_agg
         WHERE h3_index = $1::h3index::bigint
         GROUP BY direction_bin
         ORDER BY direction_bin`;

	const result = await kmQuery(sql, [h3]);
	return new Response(JSON.stringify(result.rows), {
		status: 200,
		headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }
	});
}
