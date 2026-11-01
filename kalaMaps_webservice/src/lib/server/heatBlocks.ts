/**
 * Heat blocks (/api/heat): the line counts of one window of the global grid for
 * some devices and a time range, as deflated little-endian uint16 (trackHeat.ts
 * draws them).
 *
 * Counts add up over time, so a range is read in parts and summed: the closed
 * months before this one and this month up to today, both cached (blobCache), and
 * today, live (one day of rows through the fixtime index). A new day refills only
 * the month part, a new month the long one, once. A segment crossing a part
 * boundary is the one thing the split drops.
 */
import { deflate, inflate } from 'node:zlib';
import { promisify } from 'node:util';
import { kmQueryLong } from '$lib/server/storage/kalamapsDb';
import type { Tier } from '$lib/server/tiers';
import { deviceRefKey, type DeviceRef } from '$lib/deviceRef';
import { gridMpp, unmerc, worldPx, type HeatGrid, type HeatSettings } from '$lib/utils/heatGrid';
import { bridgeM, maxStepM, renderCounts, type Fix, type HeatStats } from '$lib/server/trackHeat';
import { blobCache } from '$lib/server/cache/blobCache';
import { FINAL_AFTER_MS } from '$lib/server/cache/historyChanges';

const deflateAsync = promisify(deflate);
const inflateAsync = promisify(inflate);

export interface HeatQuery {
	refs: DeviceRef[];
	/** Inclusive. */
	from: Date;
	to: Date;
	s: HeatSettings;
	g: HeatGrid;
	tier: Tier;
}

type ReadStats = HeatStats & { rows: number; dbMs: number; decodeMs: number; rasterMs: number };

const cache = blobCache({ mb: Number(process.env.HEAT_CACHE_MB ?? 128) });

/**
 * The least read margin, m. A step crossing the window can end far outside it, and
 * activities() judges a long step by the steps beside it: with only the tier's step
 * limit (278 m at the finest), a ferry's 60 s steps of 500-650 m arrived alone in a
 * zoom 17-19 block and were cut. Measured at Zurich HB, every device, all
 * time, finest tier: a +-0.32 km box 18,061 rows in 46 ms, +-1.52 km 54,837 in 65 ms.
 */
const MIN_MARGIN_M = 1500;

/**
 * The read margin, px: the longest silence bridged at the tier and one step beside
 * it, which judges it; at least MIN_MARGIN_M.
 */
export function heatMargin(q: HeatQuery): number {
	const m = bridgeM(q.s, q.tier.distanceM) + maxStepM(q.s, q.tier.distanceM);
	return Math.ceil(Math.max(m, MIN_MARGIN_M) / gridMpp(q.g));
}

const SHORT_MS = 32 * 86_400_000;

/**
 * Counts of each of `parts` (contiguous, in time order), in one read: rows go to
 * their part by time and are drawn per part.
 * `want[i]` false: part i is read through but not drawn (it is cached).
 */
async function readParts(
	q: HeatQuery,
	parts: Part[],
	want: boolean[],
	signal?: AbortSignal
): Promise<{ counts: (Uint16Array | null)[]; stats: ReadStats }> {
	const { g, refs } = q;
	const world = worldPx(g.zr);
	const margin = heatMargin(q);
	const [west, north] = unmerc((g.x0 - margin) / world, (g.y0 - margin) / world);
	const [east, south] = unmerc((g.x0 + g.w + margin) / world, (g.y0 + g.h + margin) / world);
	const first = want.indexOf(true);
	const t0 = parts[first].from;
	const t1 = parts[want.lastIndexOf(true)].to;
	// A month or less: the fixtime index alone, the window as a plain filter. With
	// the GiST index too, the planner ANDs in a bitmap of every fix ever in the window
	// (it estimates 21k rows, the box holds 649k): 72 ms where 1 ms would do.
	const where =
		t1 - t0 <= SHORT_MS
			? 'ST_X(p.geom) BETWEEN $5 AND $7 AND ST_Y(p.geom) BETWEEN $6 AND $8'
			: 'p.geom && ST_MakeEnvelope($5, $6, $7, $8, 4326)';
	// The part a row is in: how many later parts' starts it has reached. Plain
	// comparisons; width_bucket over an array cost 15-25 % more of the whole read.
	const part =
		parts.length > 1
			? parts
					.slice(1)
					.map((_, i) => `(p.fixtime >= $${9 + i})::int`)
					.join(' + ')
			: '0';
	const tq = performance.now();
	// One packed record per fix, 12 bytes big-endian: int4 epoch s, int4 lng and
	// lat in 1e-7 degrees (1.1 cm, under the 0.1 m finest pixel). One bytea per
	// device and part, unordered; the time order is restored below on a numeric key.
	// d_log2 inlined as a literal so the partial GiST indexes can match (mvt.ts).
	const rows = refs.length
		? (
				await kmQueryLong<{ packed: Buffer; part: number }>(
					`
			SELECT ${part} AS part,
			       string_agg(
			         int4send(EXTRACT(EPOCH FROM p.fixtime)::int4)
			         || int4send((ST_X(p.geom) * 1e7)::int4)
			         || int4send((ST_Y(p.geom) * 1e7)::int4), ''::bytea) AS packed
			FROM km_pruned p
			WHERE (p.server_id, p.deviceid) IN (
			        SELECT s, d FROM unnest($1::text[], $2::bigint[]) AS pairs(s, d))
			  AND p.fixtime BETWEEN $3 AND $4
			  AND p.d_log2 >= ${q.tier.log2M}
			  AND NOT (ST_X(p.geom) = 0 AND ST_Y(p.geom) = 0)
			  AND ${where}
			GROUP BY p.server_id, p.deviceid, 1
		`,
					[
						refs.map((r) => r.serverId),
						refs.map((r) => r.deviceId),
						new Date(t0).toISOString(),
						new Date(t1).toISOString(),
						west,
						south,
						east,
						north,
						...parts.slice(1).map((p) => new Date(p.from).toISOString())
					],
					{ jit: false, signal }
				)
			).rows
		: [];
	const td = performance.now();
	let nRows = 0;
	const tracks: Fix[][][] = parts.map(() => []);
	for (const { packed, part } of rows) {
		if (!want[part]) continue;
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
			tracks[part].push(Array.from({ length: n }, (_, i) => at(i)).sort((a, b) => a.t - b.t));
			continue;
		}
		const keys = new Float64Array(n);
		for (let i = 0; i < n; i++) keys[i] = dv.getInt32(i * 12) * 4194304 + i;
		keys.sort();
		const out: Fix[] = new Array(n);
		for (let k = 0; k < n; k++) out[k] = at(keys[k] % 4194304);
		tracks[part].push(out);
	}
	const tr = performance.now();
	const total: HeatStats = { activities: 0, points: 0, stopped: 0 };
	const counts = tracks.map((t, i) => {
		if (!want[i]) return null;
		const r = renderCounts(t, g, q.s, q.tier.distanceM);
		total.activities += r.stats.activities;
		total.points += r.stats.points;
		total.stopped += r.stats.stopped;
		return r.stats.points ? r.counts : null;
	});
	const te = performance.now();
	return {
		counts,
		stats: {
			...total,
			rows: nRows,
			dbMs: Math.round(td - tq),
			decodeMs: Math.round(tr - td),
			rasterMs: Math.round(te - tr)
		}
	};
}

// In the libuv pool: deflateSync on the main thread was a quarter of its time
// (profiled). Default level: level 1 sent 73 % more bytes for 8 % more throughput.
const pack = (c: Uint16Array) => deflateAsync(Buffer.from(c.buffer, c.byteOffset, c.byteLength));

async function unpack(body: Buffer): Promise<Uint16Array> {
	const b = await inflateAsync(body);
	return b.byteOffset % 2
		? new Uint16Array(new Uint8Array(b).buffer)
		: new Uint16Array(b.buffer, b.byteOffset, b.byteLength / 2);
}

const empties = new Map<number, Promise<Buffer>>();
/** The deflated counts of an empty window of n pixels. */
function emptyBody(n: number): Promise<Buffer> {
	let p = empties.get(n);
	if (!p) empties.set(n, (p = pack(new Uint16Array(n))));
	return p;
}

/** Saturating sum of b into a. */
function addCounts(a: Uint16Array, b: Uint16Array): void {
	for (let i = 0; i < a.length; i++) if (b[i]) a[i] = Math.min(65535, a[i] + b[i]);
}

/**
 * The parts a range is read in at `now`, epoch ms, inclusive ends: before this UTC
 * month, this month before today (both cached), today (live). Month and day are
 * taken FINAL_AFTER_MS back, so the pruner has written the past they close.
 */
export interface Part {
	from: number;
	to: number;
	cached: boolean;
}

export function rangeParts(from: number, to: number, now = Date.now()): Part[] {
	const t = new Date(now - FINAL_AFTER_MS);
	const month = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1);
	const day = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
	const parts: Part[] = [];
	for (const [a, b, cached] of [
		[from, month - 1, true],
		[Math.max(from, month), day - 1, true],
		[Math.max(from, day), to, false]
	] as const) {
		if (a <= Math.min(b, to)) parts.push({ from: a, to: Math.min(b, to), cached });
	}
	return parts;
}

/** The block's deflated counts, and how each part came (hit, read, live). */
export async function heatBlock(
	q: HeatQuery,
	signal?: AbortSignal
): Promise<{ body: Buffer; parts: string[]; stats?: ReadStats }> {
	const devices = q.refs.map(deviceRefKey).sort();
	const id = [devices.join(','), Object.values(q.s).join(','), q.g.zr, q.g.x0, q.g.y0, q.g.w, q.g.h]
		.concat(q.tier.log2M)
		.join('|');
	const ps = rangeParts(q.from.getTime(), q.to.getTime());
	const keyOf = (p: Part) => `${id}|${p.from}|${p.to}`;
	const kept = await Promise.all(ps.map((p) => (p.cached ? cache.peek(keyOf(p)) : undefined)));
	const want = kept.map((b) => !b);
	let read: Awaited<ReturnType<typeof readParts>> | undefined;
	if (want.includes(true)) {
		const filledAt = Date.now();
		read = await readParts(q, ps, want, signal);
		const r = read;
		const empty = await emptyBody(q.g.w * q.g.h);
		await Promise.all(
			ps.map(async (p, i) => {
				if (!want[i] || !p.cached) return;
				const counts = r.counts[i];
				kept[i] = counts ? await pack(counts) : empty;
				cache.put(keyOf(p), { devices, from: p.from, to: p.to }, kept[i]!, filledAt);
			})
		);
	}
	const parts = ps.map((p, i) => (!p.cached ? 'live' : want[i] ? 'read' : 'hit'));
	const empty = await emptyBody(q.g.w * q.g.h);
	const bodies = kept.flatMap((b) => (b && !b.equals(empty) ? [b] : []));
	const live = ps.flatMap((p, i) => (!p.cached && read?.counts[i] ? [read.counts[i]!] : []));
	// One part with heat: its bytes are the answer.
	if (!live.length && bodies.length <= 1)
		return { body: bodies[0] ?? empty, parts, stats: read?.stats };
	const sum = new Uint16Array(q.g.w * q.g.h);
	for (const b of bodies) addCounts(sum, await unpack(b));
	for (const c of live) addCounts(sum, c);
	return { body: await pack(sum), parts, stats: read?.stats };
}

export function heatCacheStats() {
	return cache.stats();
}
