/**
 * /statistics/heat: line counts for one window of the global grid, as
 * little-endian uint16, deflated (zlib, off the main thread). Sent without Content-Encoding so the
 * client keeps the compressed bytes in its cache and inflates when it composes:
 * a 512 px block is 11-60 KB deflated against 512 KB raw. One query reads every requested device at
 * the tier the page chose, lib/server/trackHeat.ts filters, jitters and
 * rasterizes, and the client blurs, normalizes and colours. One window per
 * view, not tiles: every window reads its own margin of one maximum step.
 *
 * GET ?device_ids=&t_start=&t_end=&zr=&x0=&y0=&w=&h=&tier=[&<HeatSettings key>=...]
 * X-Heat-Stats carries row count, read margin, per-stage ms and filter stats.
 */
import { error, type RequestEvent } from '@sveltejs/kit';
import { deflate } from 'node:zlib';
import { promisify } from 'node:util';
import type { IncomingMessage } from 'node:http';
import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import { listTiers } from '$lib/server/tiers';
import { authorizeDevices } from '$lib/server/security/permissions';
import { deviceRefKey, parseDeviceRefs } from '$lib/deviceRef';
import {
	HEAT_DEFAULTS,
	Z_MAX,
	gridMpp,
	unmerc,
	worldPx,
	type HeatGrid,
	type HeatSettings
} from '$lib/utils/heatGrid';
import { maxStepM, renderCounts, type Fix } from '$lib/server/trackHeat';

const deflateAsync = promisify(deflate);

/**
 * Aborts when the client's connection closes before the answer is sent. SvelteKit's
 * request.signal does not fire for a GET (its body has ended by then), and the
 * browser drops a cancelled fetch by closing the connection.
 */
function clientGone(event: RequestEvent): { signal: AbortSignal; done: () => void } {
	const ctrl = new AbortController();
	const socket = (event.platform as { req?: IncomingMessage } | undefined)?.req?.socket;
	if (!socket) return { signal: ctrl.signal, done: () => {} };
	const onClose = () => ctrl.abort();
	socket.once('close', onClose);
	return { signal: ctrl.signal, done: () => socket.off('close', onClose) };
}

/** 4096 x 4096: a 4K screen at dpr 1 with room to spare. */
const MAX_PX = 4096 * 4096;

export async function GET(event: RequestEvent) {
	const auth = await authorizeDevices(event);
	if (!auth.authorized) throw error(401, auth.reason || 'Unauthorized');
	const allowed = new Set((auth.allowedDevices ?? []).map(deviceRefKey));
	const { url } = event;
	const refs = parseDeviceRefs(url.searchParams.get('device_ids') ?? '').refs.filter((r) =>
		allowed.has(deviceRefKey(r))
	);

	const num = (k: string, integer: boolean) => {
		const v = Number(url.searchParams.get(k));
		if (url.searchParams.get(k) === null || !(integer ? Number.isInteger(v) : Number.isFinite(v))) {
			throw error(400, `${k} must be ${integer ? 'an integer' : 'a number'}`);
		}
		return v;
	};
	const int = (k: string) => num(k, true);
	// zr is the view's own zoom (device pixels), so it is fractional.
	const g: HeatGrid = {
		zr: num('zr', false),
		x0: int('x0'),
		y0: int('y0'),
		w: int('w'),
		h: int('h')
	};
	if (g.zr < 0 || g.zr > Z_MAX || g.w < 1 || g.h < 1 || g.w * g.h > MAX_PX) {
		throw error(400, 'grid out of range');
	}
	const tierKey = int('tier');
	const tier = (await listTiers()).find((t) => t.log2M === tierKey);
	if (!tier) throw error(400, 'unknown tier');
	const from = new Date(url.searchParams.get('t_start') ?? '');
	const to = new Date(url.searchParams.get('t_end') ?? '');
	if (isNaN(from.getTime()) || isNaN(to.getTime()) || from > to) {
		throw error(400, 'Invalid t_start / t_end');
	}
	const s: HeatSettings = { ...HEAT_DEFAULTS };
	for (const k of Object.keys(HEAT_DEFAULTS) as (keyof HeatSettings)[]) {
		const raw = url.searchParams.get(k);
		if (raw === null) continue;
		const v = Number(raw);
		if (!Number.isFinite(v) || v < 0) throw error(400, `${k} must be a number >= 0`);
		s[k] = v;
	}

	// Read margin: a segment crossing the window can start and end up to one
	// maximum step outside it, and both ends are needed to draw it.
	const world = worldPx(g.zr);
	const margin = Math.ceil(maxStepM(s, tier.distanceM) / gridMpp(g));
	const [west, north] = unmerc((g.x0 - margin) / world, (g.y0 - margin) / world);
	const [east, south] = unmerc((g.x0 + g.w + margin) / world, (g.y0 + g.h + margin) / world);

	// One packed record per fix, 12 bytes big-endian: int4 epoch s, int4 lng and
	// lat in 1e-7 degrees (1.1 cm, under the 0.1 m finest pixel). One bytea per
	// device and unordered; the time order is restored below on a numeric key.
	// An arrow, not a declaration: `tier` keeps its narrowing inside it.
	const respond = async (signal: AbortSignal): Promise<Response> => {
		const t0 = performance.now();
		const rows = refs.length
			? (
					await kmQueryLong<{ packed: Buffer }>(
						// d_log2 inlined as a literal so the partial GiST indexes can match (mvt.ts).
						`
			SELECT string_agg(
			         int4send(EXTRACT(EPOCH FROM p.fixtime)::int4)
			         || int4send((ST_X(p.geom) * 1e7)::int4)
			         || int4send((ST_Y(p.geom) * 1e7)::int4), ''::bytea) AS packed
			FROM km_pruned p
			WHERE (p.server_id, p.deviceid) IN (
			        SELECT s, d FROM unnest($1::text[], $2::int[]) AS pairs(s, d))
			  AND p.fixtime BETWEEN $3 AND $4
			  AND p.d_log2 >= ${tier.log2M}
			  AND NOT (ST_X(p.geom) = 0 AND ST_Y(p.geom) = 0)
			  AND p.geom && ST_MakeEnvelope($5, $6, $7, $8, 4326)
			GROUP BY p.server_id, p.deviceid
		`,
						[
							refs.map((r) => r.serverId),
							refs.map((r) => r.deviceId),
							from.toISOString(),
							to.toISOString(),
							west,
							south,
							east,
							north
						],
						{ jit: false, signal }
					)
				).rows
			: [];
		const t1 = performance.now();

		let nRows = 0;
		const tracks: Fix[][] = rows.map(({ packed }) => {
			const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
			const n = packed.byteLength / 12;
			nRows += n;
			const at = (i: number): Fix => ({
				t: dv.getInt32(i * 12),
				lng: dv.getInt32(i * 12 + 4) / 1e7,
				lat: dv.getInt32(i * 12 + 8) / 1e7
			});
			// key = t * 2^22 + i stays below 2^53 for t < 2^31 and i < 2^22, so one
			// native numeric sort orders by time and still names the record.
			if (n >= 4194304) {
				return Array.from({ length: n }, (_, i) => at(i)).sort((a, b) => a.t - b.t);
			}
			const keys = new Float64Array(n);
			for (let i = 0; i < n; i++) keys[i] = dv.getInt32(i * 12) * 4194304 + i;
			keys.sort();
			const out: Fix[] = new Array(n);
			for (let k = 0; k < n; k++) out[k] = at(keys[k] % 4194304);
			return out;
		});
		const t2 = performance.now();
		const { counts, stats } = renderCounts(tracks, g, s, tier.distanceM);
		const t3 = performance.now();

		// In the libuv pool: deflateSync on the main thread was a quarter of its time
		// (profiled). Default level: level 1 sent 73 % more bytes for 8 % more throughput.
		const body = await deflateAsync(
			Buffer.from(counts.buffer, counts.byteOffset, counts.byteLength)
		);
		return new Response(new Uint8Array(body), {
			headers: {
				'Content-Type': 'application/octet-stream',
				'Cache-Control': 'private, max-age=3600',
				'X-Heat-Stats': JSON.stringify({
					...stats,
					rows: nRows,
					marginPx: margin,
					dbMs: Math.round(t1 - t0),
					decodeMs: Math.round(t2 - t1),
					rasterMs: Math.round(t3 - t2)
				})
			}
		});
	};

	const gone = clientGone(event);
	try {
		return await respond(gone.signal);
	} catch (e) {
		// The client left: nobody reads the answer, and the query was cancelled.
		if (gone.signal.aborted) return new Response(null, { status: 499 });
		throw e;
	} finally {
		gone.done();
	}
}
