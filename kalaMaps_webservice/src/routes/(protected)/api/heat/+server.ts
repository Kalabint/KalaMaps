/**
 * The Heatmap overlay's line counts for one window of the global grid, as
 * little-endian uint16, deflated (lib/server/heatBlocks.ts reads, caches and sums
 * them). Sent without Content-Encoding so the client keeps the compressed bytes in
 * its cache and inflates when it composes: a 512 px block is 11-60 KB deflated
 * against 512 KB raw. The client blurs, normalizes and colours.
 *
 * GET ?device_ids=&t_start=&t_end=&zr=&x0=&y0=&w=&h=&tier=[&<HeatSettings key>=...]
 * X-Heat-Cache: how each time part came (hit, read, live). X-Heat-Stats: row count,
 * per-stage ms and filter stats of the read (zeros when all came from the cache),
 * read margin, cache counters.
 */
import { error, type RequestEvent } from '@sveltejs/kit';
import type { IncomingMessage } from 'node:http';
import { listTiers } from '$lib/server/tiers';
import { authorizeDevices } from '$lib/server/security/permissions';
import { deviceRefKey, parseDeviceRefs } from '$lib/deviceRef';
import { HEAT_DEFAULTS, Z_MAX, type HeatGrid, type HeatSettings } from '$lib/utils/heatGrid';
import { heatBlock, heatCacheStats, heatMargin, type HeatQuery } from '$lib/server/heatBlocks';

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

	const q: HeatQuery = { refs, from, to, s, g, tier };
	const respond = async (signal: AbortSignal): Promise<Response> => {
		const { body, parts, stats } = await heatBlock(q, signal);
		return new Response(new Uint8Array(body), {
			headers: {
				'Content-Type': 'application/octet-stream',
				'Cache-Control': 'private, max-age=3600',
				'X-Heat-Cache': parts.join('+'),
				// The page reads rows and the stage ms flat (ServerStats): zeros when nothing was read.
				'X-Heat-Stats': JSON.stringify({
					rows: 0,
					dbMs: 0,
					decodeMs: 0,
					rasterMs: 0,
					...stats,
					marginPx: heatMargin(q),
					cache: heatCacheStats()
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
