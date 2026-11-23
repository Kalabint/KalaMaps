/**
 * /api/route-stats in distance chunks, merged as they arrive.
 *
 * Three chunks fill the parallel slots; more bring the first one forward until
 * the per-request cost outweighs it (297 km: 3 chunks 1.25 s, 10 1.2 s, 40 1.5 s).
 */

/** Route metres per res-12 cell: 60.1-60.5 cells/km measured on two trips. */
export const M_PER_CELL = 17;
/** Cells per chunk, ~30 km at full resolution. */
export const CHUNK_CELLS = 1800;
export const MIN_CHUNKS = 3;
export const MAX_CHUNKS = 12;
/** Requests in flight at once: HTTP/1.1 gives an origin 6 sockets, tiles need the rest. */
export const CONCURRENCY = 3;

interface Positioned {
	pos: number;
	cum_km: number;
}
export interface StatsPayload<P extends Positioned> {
	cells_total: number;
	cells_matched: number;
	positions: P[];
}

/**
 * Index ranges [i0, i1] splitting a polyline into `n` stretches of about equal
 * length. Neighbours share their boundary vertex, so no segment is dropped.
 */
export function chunkBounds(cumKm: ArrayLike<number>, n: number): [number, number][] {
	const last = cumKm.length - 1;
	if (last < 1 || n <= 1) return [[0, Math.max(0, last)]];
	const total = cumKm[last];
	const out: [number, number][] = [];
	let i0 = 0;
	for (let k = 1; k < n && i0 < last; k++) {
		const target = (total * k) / n;
		let i1 = i0 + 1;
		while (i1 < last && cumKm[i1] < target) i1++;
		if (i1 >= last) break;
		out.push([i0, i1]);
		i0 = i1;
	}
	out.push([i0, last]);
	return out;
}

export function chunkCount(routeKm: number): number {
	const cells = (routeKm * 1000) / M_PER_CELL;
	return Math.max(MIN_CHUNKS, Math.min(MAX_CHUNKS, Math.ceil(cells / CHUNK_CELLS)));
}

/** Chunk responses so far, in route order: km shifted to the whole route, pos kept unique. */
export function mergeChunks<P extends Positioned, R extends StatsPayload<P>>(
	parts: (R | null)[],
	offsetsKm: number[]
): R | null {
	const first = parts.find((p): p is R => p !== null);
	if (!first) return null;
	const positions: P[] = [];
	let total = 0;
	let matched = 0;
	parts.forEach((p, k) => {
		if (!p) return;
		total += p.cells_total;
		matched += p.cells_matched;
		for (const row of p.positions)
			positions.push({
				...row,
				pos: k * 1_000_000 + row.pos,
				cum_km: row.cum_km + offsetsKm[k]
			});
	});
	positions.sort((a, b) => a.cum_km - b.cum_km);
	return { ...first, cells_total: total, cells_matched: matched, positions };
}

export async function fetchRouteStatsChunked<P extends Positioned, R extends StatsPayload<P>>(
	coords: [number, number][],
	cumKm: ArrayLike<number>,
	params: Record<string, unknown>,
	opts: {
		signal?: AbortSignal;
		onProgress?: (done: number, total: number, merged: R | null) => void;
		fetchImpl?: typeof fetch;
	} = {}
): Promise<R> {
	const doFetch = opts.fetchImpl ?? fetch;
	const bounds = chunkBounds(cumKm, chunkCount(cumKm[cumKm.length - 1] ?? 0));
	const offsets = bounds.map(([i0]) => cumKm[i0]);
	const parts: (R | null)[] = bounds.map(() => null);
	let done = 0;
	let next = 0;
	opts.onProgress?.(0, bounds.length, null);

	async function worker(): Promise<void> {
		while (next < bounds.length) {
			const k = next++;
			const [i0, i1] = bounds[k];
			const body = JSON.stringify({ ...params, coords: coords.slice(i0, i1 + 1) });
			// A 200 whose body was cut off (a phone freezes the tab mid-transfer)
			// parses to nothing: asked again once, never merged.
			for (let attempt = 0; parts[k] === null; attempt++) {
				const res = await doFetch('/api/route-stats', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body,
					signal: opts.signal
				});
				const payload: Partial<R> & { error?: string } = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error(payload.error ?? `HTTP ${res.status}`);
				if (Array.isArray(payload.positions)) parts[k] = payload as R;
				else if (attempt === 1) throw new Error('Statistics response incomplete, reload to retry');
			}
			done++;
			opts.onProgress?.(done, bounds.length, mergeChunks<P, R>(parts, offsets));
		}
	}
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, bounds.length) }, worker));
	return mergeChunks<P, R>(parts, offsets)!;
}
