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
import {
	BLOCK_PX,
	gridMpp,
	unmerc,
	worldPx,
	type HeatGrid,
	type HeatSettings
} from '$lib/utils/heatGrid';
import { TILE_MARGIN_MAX } from '$lib/utils/heatColor';
import { bridgeM, maxStepM, renderCounts, type Fix, type HeatStats } from '$lib/server/trackHeat';
import { blobCache } from '$lib/server/cache/blobCache';
import { transientMemo } from '$lib/server/cache/transientMemo';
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
	/** Set while the archive is being written (demo.ts): part of every cache key. */
	stamp?: string;
}

type ReadStats = HeatStats & { rows: number; dbMs: number; decodeMs: number; rasterMs: number };

const cache = blobCache({ mb: Number(process.env.HEAT_CACHE_MB ?? 128) });

/**
 * The least read margin, m. A step crossing the window can end far outside it, and
 * activities() judges a long step by the steps beside it: with a margin of 278 m, a
 * ferry's 60 s steps of 500-650 m arrived alone in a zoom 17-19 block and were cut.
 * Measured at Zurich HB, every device, all time, finest tier: a +-0.32 km box 18,061
 * rows in 46 ms, +-1.52 km 54,837 in 65 ms.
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
 * Zoomed in, the read margin is far larger than a block (a 200 m block at z18 reads
 * 3.2 km around it), so a view's blocks each read and draw almost the same rows:
 * 158 reads of many rows for one phone view at z16, 135 s of database time. Two
 * shared steps take that work once per view instead of once per block:
 * - read cells: squares of the lng/lat grid in 1e-7 degrees (the packed unit), a
 *   power of two at least the read box's side, so a read box spans at most 2 x 2;
 *   a cell is read once for every block over it
 * - regions: k x k blocks drawn as one window (with REGION_PAD px around, the
 *   widest tile margin), a block cut out of it. k grows with the margin (k = 1, the
 *   block alone, while the margin is under a block): the rows drawn per block shrink
 *   about k^2 times
 * Both are kept a minute (transientMemo), so rows newer than that wait for the
 * next view. A region draws a track with the rows of its own read box, which are
 * at least the block's: a track leaving a block's box and coming back is one track
 * there instead of two pieces.
 */
const REGION_MAX = 4;
const REGION_PAD = TILE_MARGIN_MAX;
const cellRows = transientMemo<CellRows>({
	mb: Number(process.env.HEAT_CELL_MB ?? 128),
	bytesOf: (c) => c.bytes
});
const regionCounts = transientMemo<Read>({
	mb: Number(process.env.HEAT_REGION_MB ?? 192),
	bytesOf: (r) => r.counts.reduce((a, c) => a + (c?.byteLength ?? 0), 0)
});

/** One cell's rows per device and part: epoch s, lng and lat in 1e-7 degrees. */
interface CellRows {
	groups: { dev: string; part: number; t: Int32Array; x: Int32Array; y: Int32Array }[];
	bytes: number;
}
type Read = { counts: (Uint16Array | null)[]; stats: ReadStats };

/** Reads cell (ix, iy) of side `size`: `sql` reads the box $5..$8, `params` are the others in order. */
async function readCell(
	size: number,
	ix: number,
	iy: number,
	sql: string,
	params: unknown[],
	signal: AbortSignal
): Promise<CellRows> {
	const [x0, y0] = [ix * size, iy * size];
	// The box a hair larger than the cell, as rows round to the 1e-7 grid: a row
	// belongs to the cell its rounded position is in, so none is in two cells.
	const box = [(x0 - 1) / 1e7, (y0 - 1) / 1e7, (x0 + size + 1) / 1e7, (y0 + size + 1) / 1e7];
	const { rows } = await kmQueryLong<{ s: string; d: string; part: number; packed: Buffer }>(
		sql,
		[...params.slice(0, 4), ...box, ...params.slice(4)],
		{ jit: false, signal }
	);
	const groups = rows.map(({ s, d, part, packed }) => {
		const dv = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
		const n = packed.byteLength / 12;
		const t = new Int32Array(n);
		const x = new Int32Array(n);
		const y = new Int32Array(n);
		let k = 0;
		for (let i = 0; i < n; i++) {
			const xi = dv.getInt32(i * 12 + 4);
			const yi = dv.getInt32(i * 12 + 8);
			if (xi < x0 || xi >= x0 + size || yi < y0 || yi >= y0 + size) continue;
			t[k] = dv.getInt32(i * 12);
			x[k] = xi;
			y[k++] = yi;
		}
		return { dev: `${s}:${d}`, part, t: t.slice(0, k), x: x.slice(0, k), y: y.slice(0, k) };
	});
	return { groups, bytes: groups.reduce((a, g) => a + 12 * g.t.length, 0) };
}

/**
 * Counts of each of `parts` (contiguous, in time order) for q's window: rows go to
 * their part by time and are drawn per part. `want[i]` false: part i is read
 * through but not drawn (it is cached). A block-aligned window inside its region
 * is cut out of the region's counts.
 */
async function readParts(
	q: HeatQuery,
	parts: Part[],
	want: boolean[],
	signal?: AbortSignal
): Promise<Read> {
	const { g } = q;
	const k = Math.min(REGION_MAX, 2 ** Math.floor(Math.log2(Math.max(1, heatMargin(q) / BLOCK_PX))));
	const side = k * BLOCK_PX;
	const [rx, ry] = [Math.floor((g.x0 + g.w / 2) / side), Math.floor((g.y0 + g.h / 2) / side)];
	const r: HeatGrid = {
		zr: g.zr,
		x0: rx * side - REGION_PAD,
		y0: ry * side - REGION_PAD,
		w: side + 2 * REGION_PAD,
		h: side + 2 * REGION_PAD
	};
	if (k === 1 || g.x0 < r.x0 || g.y0 < r.y0 || g.x0 + g.w > r.x0 + r.w || g.y0 + g.h > r.y0 + r.h) {
		return readWindow(q, parts, want, signal);
	}
	const key = [
		q.refs.map(deviceRefKey).sort().join(','),
		Object.values(q.s).join(','),
		q.tier.log2M,
		r.zr,
		r.x0,
		r.y0,
		r.w,
		parts.map((p, i) => `${p.from}-${p.to}-${want[i]}`).join(','),
		q.stamp
	].join('|');
	let made = false;
	const region = await regionCounts(
		key,
		(s) => {
			made = true;
			return readWindow({ ...q, g: r }, parts, want, s);
		},
		signal
	);
	const ts = performance.now();
	const counts = region.counts.map((c) => {
		if (!c) return null;
		const out = new Uint16Array(g.w * g.h);
		let any = false;
		for (let y = 0; y < g.h; y++) {
			const row = c.subarray(
				(g.y0 - r.y0 + y) * r.w + g.x0 - r.x0,
				(g.y0 - r.y0 + y) * r.w + g.x0 - r.x0 + g.w
			);
			out.set(row, y * g.w);
			if (!any) any = row.some((v) => v > 0);
		}
		return any ? out : null;
	});
	// The region's read and drawing count for the request that started them.
	const cut = Math.round(performance.now() - ts);
	return {
		counts,
		stats: made
			? { ...region.stats, rasterMs: region.stats.rasterMs + cut }
			: { activities: 0, points: 0, stopped: 0, rows: 0, dbMs: 0, decodeMs: 0, rasterMs: cut }
	};
}

/** Counts of each wanted part for q's window from the read cells under its read box. */
async function readWindow(
	q: HeatQuery,
	parts: Part[],
	want: boolean[],
	signal?: AbortSignal
): Promise<Read> {
	const { g, refs } = q;
	const world = worldPx(g.zr);
	const margin = heatMargin(q);
	const [west, north] = unmerc((g.x0 - margin) / world, (g.y0 - margin) / world);
	const [east, south] = unmerc((g.x0 + g.w + margin) / world, (g.y0 + g.h + margin) / world);
	const first = want.indexOf(true);
	const t0 = parts[first].from;
	const t1 = parts[want.lastIndexOf(true)].to;
	// A month or less: the fixtime index alone, the box as a plain filter. With
	// the GiST index too, the planner ANDs in a bitmap of every fix ever in the box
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
	// One packed record per fix, 12 bytes big-endian: int4 epoch s, int4 lng and
	// lat in 1e-7 degrees (1.1 cm, under the 0.1 m finest pixel). One bytea per
	// device and part, unordered; the time order is restored below on a numeric key.
	// d_log2 inlined as a literal so the partial GiST indexes can match (mvt.ts).
	// The devices must not be a join: the planner then walks the box once per device
	// (6 devices, 417k rows: 516k buffers against 264k). Several are a filter on
	// one walk, the pairs as keys (two servers share device ids). One alone is an
	// equality, which the index searches by (30k of those rows: 66k against 264k).
	const one = refs.length === 1;
	const devices = one
		? 'p.server_id = $1 AND p.deviceid = $2'
		: `p.deviceid = ANY($2::bigint[])
			  AND p.server_id || ':' || p.deviceid = ANY($1::text[])`;
	const sql = `
			SELECT p.server_id AS s, p.deviceid AS d, ${part} AS part,
			       string_agg(
			         int4send(EXTRACT(EPOCH FROM p.fixtime)::int4)
			         || int4send((ST_X(p.geom) * 1e7)::int4)
			         || int4send((ST_Y(p.geom) * 1e7)::int4), ''::bytea) AS packed
			FROM km_pruned p
			WHERE ${devices}
			  AND p.fixtime BETWEEN $3 AND $4
			  AND p.d_log2 >= ${q.tier.log2M}
			  AND NOT (ST_X(p.geom) = 0 AND ST_Y(p.geom) = 0)
			  AND ${where}
			GROUP BY p.server_id, p.deviceid, 3
		`;
	const params = [
		one ? refs[0].serverId : refs.map(deviceRefKey),
		one ? refs[0].deviceId : refs.map((r) => r.deviceId),
		new Date(t0).toISOString(),
		new Date(t1).toISOString(),
		...parts.slice(1).map((p) => new Date(p.from).toISOString())
	];
	// The cells under the read box, 1e-7 degrees.
	const [bw, bs, be, bn] = [west, south, east, north].map((v) => v * 1e7);
	const size = 2 ** Math.ceil(Math.log2(Math.max(be - bw, bn - bs) + 2));
	const key = [
		refs.map(deviceRefKey).sort().join(','),
		sql,
		params.slice(2).join(','),
		size,
		q.stamp
	].join('|');
	const span = (a: number, b: number) => {
		const [i, j] = [Math.floor(a / size), Math.floor(b / size)];
		return i === j ? [i] : [i, j];
	};
	const tq = performance.now();
	const read = refs.length
		? await Promise.all(
				span(bw, be).flatMap((ix) =>
					span(bs, bn).map((iy) =>
						cellRows(`${key}|${ix}|${iy}`, (s) => readCell(size, ix, iy, sql, params, s), signal)
					)
				)
			)
		: [];
	const td = performance.now();
	// Per device and part, the rows inside the read box (the box filter the SQL had),
	// from every cell they are in.
	const sel = new Map<string, { part: number; t: number[]; x: number[]; y: number[] }>();
	for (const cell of read) {
		for (const grp of cell.groups) {
			if (!want[grp.part]) continue;
			let o = sel.get(`${grp.dev}|${grp.part}`);
			for (let i = 0; i < grp.t.length; i++) {
				const lng = grp.x[i] / 1e7;
				const lat = grp.y[i] / 1e7;
				if (lng < west || lng > east || lat < south || lat > north) continue;
				if (!o) sel.set(`${grp.dev}|${grp.part}`, (o = { part: grp.part, t: [], x: [], y: [] }));
				o.t.push(grp.t[i]);
				o.x.push(grp.x[i]);
				o.y.push(grp.y[i]);
			}
		}
	}
	let nRows = 0;
	const tracks: Fix[][][] = parts.map(() => []);
	for (const o of sel.values()) {
		const n = o.t.length;
		nRows += n;
		const at = (i: number): Fix => ({ t: o.t[i], lng: o.x[i] / 1e7, lat: o.y[i] / 1e7 });
		// Fixes of one second (the pack keeps whole seconds) by position, so the one
		// activities() keeps does not depend on the order the rows were read in.
		const byPlace = (a: Fix, b: Fix) => a.lng - b.lng || a.lat - b.lat;
		if (n >= 4194304) {
			tracks[o.part].push(
				Array.from({ length: n }, (_, i) => at(i)).sort((a, b) => a.t - b.t || byPlace(a, b))
			);
			continue;
		}
		// key = t * 2^22 + i stays below 2^53 for t < 2^31 and i < 2^22, so one
		// native numeric sort orders by time and still names the record.
		const keys = new Float64Array(n);
		for (let i = 0; i < n; i++) keys[i] = o.t[i] * 4194304 + i;
		keys.sort();
		const out: Fix[] = new Array(n);
		for (let k = 0; k < n; k++) out[k] = at(keys[k] % 4194304);
		for (let a = 0, b = 1; a < n; a = b++) {
			while (b < n && out[b].t === out[a].t) b++;
			if (b - a > 1) out.splice(a, b - a, ...out.slice(a, b).sort(byPlace));
		}
		tracks[o.part].push(out);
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
		.concat(q.tier.log2M, q.stamp ?? '')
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
