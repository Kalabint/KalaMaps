import { error } from '@sveltejs/kit';
import type { RequestEvent } from '@sveltejs/kit';

// AUTHZ: reads the device-blind h3 aggregates, so it needs a device grant (admins pass),
// same as /api/h3-cells.
import { kmQuery } from '$lib/server/storage/kalamapsDb';
import { requireStatsAccess } from '$lib/server/security/permissions';

/**
 * GET /api/h3-cell-dir?h3=<hex>&resolution=10|12
 *
 * The direction bins of ONE cell (the Traffic-map cell inspector's windrose).
 * Direction rollups exist only at r10 (km_h3_agg_by_dir, all-time) and r12
 * (km_h3_agg, summed over hour_of_day) — coarser cells have no per-direction
 * data. mean_speed = sum_speed/t (time-weighted km/h), same as the tile
 * endpoint. Each bin comes with its centre, start and width in degrees from
 * the cell's own geometry (km_dir_bins, fuposta), in compass order; bins with no
 * data are absent. Without km_dir_bins (an older fuposta) the answer is 503.
 */
export async function GET(event: RequestEvent) {
	await requireStatsAccess(event.locals);
	const { url } = event;

	const h3 = url.searchParams.get('h3') ?? '';
	if (!/^[0-9a-f]{1,16}$/i.test(h3)) throw error(400, 'Invalid h3 index');

	const resolution = parseInt(url.searchParams.get('resolution') ?? '');
	if (resolution !== 10 && resolution !== 12)
		throw error(400, 'resolution must be 10 or 12 (no direction rollup elsewhere)');

	const rows =
		resolution === 10
			? `SELECT direction_bin, n::int AS n, t::float AS t,
             ROUND((sum_speed / NULLIF(t, 0))::numeric, 1)::float AS mean_speed
         FROM km_h3_agg_by_dir
         WHERE resolution = 10::smallint AND cell = $1::h3index::bigint`
			: `SELECT direction_bin, SUM(n)::int AS n, SUM(t)::float AS t,
             ROUND((SUM(sum_speed) / NULLIF(SUM(t), 0))::numeric, 1)::float AS mean_speed
         FROM km_h3_agg
         WHERE h3_index = $1::h3index::bigint
         GROUP BY direction_bin`;
	const sql = `SELECT r.direction_bin::int AS direction_bin, r.n, r.t, r.mean_speed,
	                    b.centre::float AS centre, b.lo::float AS lo, b.width::float AS width
	               FROM (${rows}) r JOIN km_dir_bins($1::h3index) b ON b.bin = r.direction_bin
	              ORDER BY b.centre`;

	let result;
	try {
		result = await kmQuery(sql, [h3]);
	} catch (err) {
		// 42883 undefined_function: fuposta has not created km_dir_bins yet
		if ((err as { code?: string })?.code === '42883')
			throw error(503, 'Direction bins not available yet');
		throw err;
	}
	return new Response(JSON.stringify(result.rows), {
		status: 200,
		headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=300' }
	});
}
