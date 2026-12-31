// LOD track loading: a permanent coarse skeleton plus a bounded set of fine
// PATCHES, extracted from /trip-replay so /tripshare shares the same scalable
// path (an arbitrary window — 2 years+ — loads as a bounded, progressively-
// refined track, never a flat dump). Server-side thinning does the real work
// (km_pruned LOD query, exact-geometry bbox filter); this module owns the
// client half: fetch orchestration, abort/debounce, patch bookkeeping,
// skeleton+patch merging, and live tail appends.
//
// Two patch kinds over one skeleton, one merge path: viewport patches keyed by
// bbox+zoom (LRU-evicted past a point budget) and a single bbox-less playhead
// patch (time-keyed, replaced per window answer, eviction-exempt). Each patch
// carries its own islands (see ISLAND_GAP_MS), so the merge overlays fine detail
// only where the response actually has it.
//
// No map, no stores: consumers hand in a `fetchWindow` (their endpoint) and an
// `onData` sink; every emission is a fresh array (safe for Svelte reactivity).

import { viewChordGate } from './pathClick';

export interface TrackPoint {
	ts: number; // epoch ms
	lat: number;
	lng: number;
	speed: number; // km/h
	course: number; // degrees, 0 when unknown
	alt: number; // metres
}

/** A lng/lat rectangle. MapLibre bounds are UNWRAPPED (west/east may exceed ±180
 *  on antimeridian-spanning views); the server normalizes — the client passes
 *  them through as-is. */
export interface Rect {
	west: number;
	south: number;
	east: number;
	north: number;
}

export interface ZoomBracketRange {
	minZoom: number;
	maxZoom: number;
	/** The detail of this bracket's tier, e.g. "32m". */
	layerName: string;
}

export interface LodResult {
	positions: TrackPoint[];
	detail: string;
}

/** The zoom the overview and the tail top-up are requested at. The endpoint picks
 *  the detail served for it: the shared page's answers at FIT_ZOOM. */
export const COARSE_ZOOM = 4;

// Playhead window where the map asks no finer detail than the skeleton has.
const WIDE_WINDOW_MS = 24 * 60 * 60 * 1000;
// Where it asks finer, the window follows the playing, so that it stays under the
// server's row cap instead of being stepped down. It reaches well back because a
// replaced window leaves only the skeleton behind the car outside the viewport
// boxes, and at play speed the screen holds far more than a few minutes of driving.
const FINE_BACK_MS = 30 * 60 * 1000;
const FINE_AHEAD_MIN_MS = 30 * 60 * 1000;
const FINE_AHEAD_WALL_MS = 90 * 1000;
const RETRY_MS = 5 * 1000;
const TAIL_SYNC_MAX_AGE_MS = 60 * 60 * 1000;
// Split a fine response into islands wherever consecutive fixes are more than
// this apart. The merge overlays a patch only INSIDE its islands, so a bbox a
// track re-enters over weeks keeps the coarse rendering of every excursion
// BETWEEN visits. Retaining coarse there is at worst a small seam; collapsing
// the visits into one [min,max] time span and deleting coarse across it would
// erase those excursions — the data-loss failure mode of the removed
// single-span visibility scheme, which the bbox key avoids by construction.
const ISLAND_GAP_MS = 10 * 60 * 1000;
// topUpTail re-syncs at least TAIL_SYNC_MAX_AGE_MS of the live edge each call at
// COARSE_ZOOM, so the skeleton re-thins to overview density as the pruned front
// advances past the raw tail. That re-thinning, plus fine detail living only in
// evictable patches, bounds client memory on a long-lived page: O(coarse) +
// O(pointBudget) + O(one playhead window) + O(fixes per poll tick), constant in
// session duration. The budget is NOT the removed MAX_LIVE_POINTS cap: that cap
// sliced the MERGED array, chopping the old half of the track off the map
// (coverage loss); evicting a patch only degrades its region back to the coarse
// skeleton, which still covers the whole time range (refinement loss).

/** A fine overlay over the coarse skeleton. `bbox` null = the playhead patch
 *  (time-keyed, eviction-exempt); non-null = a viewport patch keyed by its
 *  fetched (inflated) bbox. `islands` are the disjoint [first,last] ts intervals
 *  the response actually covers; only coarse inside them is replaced. `lastUsed`
 *  is a monotonic counter (NOT wall time), so LRU ordering is total. */
interface Patch {
	bbox: Rect | null;
	bracket: number;
	islands: [number, number][];
	points: TrackPoint[];
	lastUsed: number;
}

interface PlayheadPatch extends Patch {
	from: number;
	to: number;
	/** `to` is the end of the track's window, not a cut of this request. */
	atEnd: boolean;
	/** Metres the map wanted when asked, and metres served (stepped down: coarser). */
	asked: number;
	served: number;
}

/** A served detail ("32m", "full") as metres; unknown counts as coarsest. */
export function detailMetres(detail: string): number {
	if (detail === 'full') return 0;
	const m = parseFloat(detail);
	return Number.isFinite(m) ? m : Infinity;
}

/** Index of the zoom bracket `zoom` falls into (bracket change → refetch). */
export function zoomBracket(layerConfig: ZoomBracketRange[], zoom: number): number {
	const idx = layerConfig.findIndex((l) => zoom < l.maxZoom);
	return idx === -1 ? layerConfig.length : idx;
}

/** The distance of the tier asked for at `zoom`, metres: the grid its points are on. */
export function bracketMetres(layerConfig: ZoomBracketRange[], zoom: number): number {
	const bracket = Math.min(zoomBracket(layerConfig, Math.round(zoom)), layerConfig.length - 1);
	return detailMetres(layerConfig[bracket]?.layerName ?? '');
}

/** inner ⊆ outer (closed). */
function rectContains(outer: Rect, inner: Rect): boolean {
	return (
		inner.west >= outer.west &&
		inner.east <= outer.east &&
		inner.south >= outer.south &&
		inner.north <= outer.north
	);
}

/**
 * Expand a viewport rect to 2× its size (half a width each side, half a height
 * top/bottom), so small pans stay covered by the last patch and continuous
 * panning does not refetch every settle. Lat clamps to ±85 (Web Mercator edge);
 * lng width caps at 360 — a wider request is the whole world, which the server
 * reads as "no bbox filter".
 */
function inflateViewport(rect: Rect): Rect {
	const w = rect.east - rect.west;
	const h = rect.north - rect.south;
	let west = rect.west - w / 2;
	let east = rect.east + w / 2;
	if (east - west > 360) {
		const mid = (rect.west + rect.east) / 2;
		west = mid - 180;
		east = mid + 180;
	}
	return {
		west,
		east,
		south: Math.max(-85, rect.south - h / 2),
		north: Math.min(85, rect.north + h / 2)
	};
}

/** Time-ordered points → the [first,last] intervals split at gaps > ISLAND_GAP_MS. */
function deriveIslands(points: TrackPoint[]): [number, number][] {
	if (points.length === 0) return [];
	const islands: [number, number][] = [];
	let start = points[0].ts;
	let prev = points[0].ts;
	for (let i = 1; i < points.length; i++) {
		const t = points[i].ts;
		if (t - prev > ISLAND_GAP_MS) {
			islands.push([start, prev]);
			start = t;
		}
		prev = t;
	}
	islands.push([start, prev]);
	return islands;
}

/** Union of possibly-overlapping intervals, sorted and disjoint. */
function mergeIntervals(intervals: [number, number][]): [number, number][] {
	if (intervals.length === 0) return [];
	const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
	const out: [number, number][] = [[sorted[0][0], sorted[0][1]]];
	for (let i = 1; i < sorted.length; i++) {
		const last = out[out.length - 1];
		const [s, e] = sorted[i];
		if (s <= last[1]) {
			if (e > last[1]) last[1] = e;
		} else {
			out.push([s, e]);
		}
	}
	return out;
}

/** Coarse points whose ts falls in no interval of the (sorted, disjoint) union. */
function filterOutsideIntervals(coarse: TrackPoint[], union: [number, number][]): TrackPoint[] {
	if (union.length === 0) return coarse;
	const out: TrackPoint[] = [];
	let j = 0;
	for (const p of coarse) {
		while (j < union.length && union[j][1] < p.ts) j++;
		const inside = j < union.length && p.ts >= union[j][0] && p.ts <= union[j][1];
		if (!inside) out.push(p);
	}
	return out;
}

/**
 * k-way merge of pre-sorted point lists by ts, deduping exact-equal ts (patch
 * points and coarse never collide — coarse inside islands is already gone — so a
 * collision is two patches carrying the identical row; keep either). Always a
 * fresh array. No full-array sort per emission: at the point budget that O(n log
 * n) is the perf trap the patch scheme exists to avoid.
 */
function kwayMerge(lists: TrackPoint[][]): TrackPoint[] {
	const nonEmpty = lists.filter((l) => l.length > 0);
	if (nonEmpty.length === 0) return [];
	if (nonEmpty.length === 1) return [...nonEmpty[0]];
	const idx = new Array(nonEmpty.length).fill(0);
	const out: TrackPoint[] = [];
	let lastTs = -Infinity;
	for (;;) {
		let minI = -1;
		let minTs = Infinity;
		for (let i = 0; i < nonEmpty.length; i++) {
			const k = idx[i];
			if (k < nonEmpty[i].length && nonEmpty[i][k].ts < minTs) {
				minTs = nonEmpty[i][k].ts;
				minI = i;
			}
		}
		if (minI === -1) break;
		const p = nonEmpty[minI][idx[minI]++];
		if (p.ts !== lastTs) {
			out.push(p);
			lastTs = p.ts;
		}
	}
	return out;
}

export class LodTrackLoader {
	private coarse: TrackPoint[] = [];
	private current: TrackPoint[] = [];
	// Fine overlays over the skeleton. Viewport patches are LRU-evicted past the
	// point budget; the playhead patch is a single bbox-less overlay replaced on
	// each requestInner, exempt from eviction and the budget. One merge path.
	private viewportPatches: Patch[] = [];
	private playheadPatch: PlayheadPatch | null = null;
	// Monotonic LRU stamp — NOT Date.now(): two patches touched in the same ms
	// must still order, and only the order matters.
	private useCounter = 0;
	private detail = '';
	private coarseMetres = Infinity;
	// The window of the playhead request in flight; the held one is on its patch.
	private pending: { from: number; to: number } | null = null;
	private retryAt = 0;
	private playSpeed = 1;
	private overviewCtl: AbortController | null = null;
	private innerCtl: AbortController | null = null;
	private viewportCtl: AbortController | null = null;
	private tailCtl: AbortController | null = null;
	// Bumped by loadOverview: an inner/viewport/tail response captured under an
	// older generation belongs to the OLD window and is dropped on arrival.
	// Aborting alone is not enough — a response already past the network layer
	// still runs its .then and would overlay stale rows on the new skeleton.
	private generation = 0;
	private tailLoading = false;
	private tStartMs = 0;
	private tEndMs: number | null = null; // null = open-ended (live) → "now"
	// Freshest ts ever received from a FULL-WINDOW fetch (overview/playhead/tail,
	// never a WS append and never a bbox fetch): where topUpTail's gap fill
	// resumes, so a WS/server outage span is re-covered.
	private lastServerTs = 0;
	private readonly pointBudget: number;

	constructor(
		private readonly opts: {
			layerConfig: ZoomBracketRange[];
			fetchWindow: (
				from: Date,
				to: Date,
				zoom: number,
				signal: AbortSignal,
				bbox?: Rect
			) => Promise<LodResult>;
			// `base` is the coarse skeleton — a stable reference across viewport- and
			// playhead-patch emits (only loadOverview/appendLive/topUpTail replace it).
			// Trip-level summaries (total distance, max speed, the overview graph) that
			// a mid-track detail patch does not materially change should derive from
			// `base`, not the merged `positions`, so a viewport refine that lands every
			// ~1.5 s does not re-run O(N) haversine/scans over the whole multi-year
			// track (the tripshare playback hitch).
			onData: (positions: TrackPoint[], detail: string, base: TrackPoint[]) => void;
			pointBudget?: number;
		}
	) {
		// Default ~4.5× the measured worst single-bbox case (41,711 rows).
		this.pointBudget = opts.pointBudget ?? 200_000;
	}

	get positions(): TrackPoint[] {
		return this.current;
	}
	get isInnerLoading(): boolean {
		return this.pending !== null;
	}
	get hasOverview(): boolean {
		return this.coarse.length > 0;
	}

	private windowEndMs(): number {
		return this.tEndMs ?? Date.now();
	}

	private emit(): void {
		this.opts.onData(this.current, this.detail, this.coarse);
	}

	/** current = coarse (minus every patch's island intervals) merged with every
	 *  patch's points, time-ordered, deduped. Fresh array. */
	private remerge(): void {
		const intervals: [number, number][] = [];
		for (const p of this.viewportPatches) intervals.push(...p.islands);
		// A window served coarser than the skeleton adds to it and replaces nothing.
		const head = this.playheadPatch;
		if (head && head.served <= this.coarseMetres) intervals.push(...head.islands);
		const union = mergeIntervals(intervals);
		const lists: TrackPoint[][] = [filterOutsideIntervals(this.coarse, union)];
		for (const p of this.viewportPatches) lists.push(p.points);
		if (this.playheadPatch) lists.push(this.playheadPatch.points);
		this.current = kwayMerge(lists);
	}

	/** Drop least-recently-used viewport patches while their total points exceed
	 *  the budget. The playhead patch is never a member, so it is exempt. */
	private evictToBudget(): void {
		let total = 0;
		for (const p of this.viewportPatches) total += p.points.length;
		if (total <= this.pointBudget) return;
		const byLru = [...this.viewportPatches].sort((a, b) => a.lastUsed - b.lastUsed);
		const evicted = new Set<Patch>();
		for (const p of byLru) {
			if (total <= this.pointBudget) break;
			evicted.add(p);
			total -= p.points.length;
		}
		if (evicted.size) this.viewportPatches = this.viewportPatches.filter((p) => !evicted.has(p));
	}

	/**
	 * Load the coarse overview for [tStart, tEnd] (tEnd null = live, open-ended).
	 * Resolves with the positions (also emitted via onData); null when aborted by
	 * a newer call. Fetch errors propagate — the caller owns retry/error UI, and
	 * any previously loaded track is kept.
	 */
	async loadOverview(tStart: Date, tEnd: Date | null): Promise<TrackPoint[] | null> {
		this.beginWindow(tStart, tEnd);
		const ctl = new AbortController();
		this.overviewCtl = ctl;
		try {
			const res = await this.opts.fetchWindow(
				tStart,
				new Date(this.windowEndMs()),
				COARSE_ZOOM,
				ctl.signal
			);
			// The response replaces the skeleton wholesale — but on a live window WS
			// fixes may have arrived while this (re)fetch was in flight, and dropping
			// them steps the live marker back until the next fix. Keep every current
			// row newer than the response's own edge (all of them when it is empty).
			const lastPos = res.positions[res.positions.length - 1];
			const kept =
				this.tEndMs === null
					? this.current.filter((p) => p.ts > (lastPos ? lastPos.ts : -Infinity))
					: [];
			this.adoptSkeleton([...res.positions, ...kept], res.detail, lastPos);
			return this.current;
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return null;
			throw e;
		}
	}

	/**
	 * Use an already-loaded track as the skeleton for [tStart, tEnd] instead of
	 * fetching the COARSE_ZOOM overview; viewport patches then refine it.
	 */
	seedOverview(positions: TrackPoint[], detail: string, tStart: Date, tEnd: Date): void {
		this.beginWindow(tStart, tEnd);
		this.overviewCtl = null;
		this.adoptSkeleton(positions, detail, positions[positions.length - 1]);
	}

	private beginWindow(tStart: Date, tEnd: Date | null): void {
		this.tStartMs = tStart.getTime();
		this.tEndMs = tEnd ? tEnd.getTime() : null;
		this.overviewCtl?.abort();
		// A new window invalidates every in-flight inner/viewport/tail fetch
		// (generation bump, see the field) and aborts them so a doomed response
		// stops downloading.
		this.generation++;
		this.innerCtl?.abort();
		this.viewportCtl?.abort();
		this.tailCtl?.abort();
	}

	private adoptSkeleton(
		positions: TrackPoint[],
		detail: string,
		lastPos: TrackPoint | undefined
	): void {
		this.coarse = positions;
		this.current = this.coarse;
		// A fresh skeleton invalidates every overlay: they were keyed to the old.
		this.viewportPatches = [];
		this.playheadPatch = null;
		this.detail = detail;
		this.coarseMetres = detailMetres(detail);
		this.retryAt = 0;
		this.lastServerTs = lastPos ? lastPos.ts : this.tStartMs;
		this.emit();
	}

	/**
	 * Fetch the window around `cursorTs` at `zoom` and overlay it on the coarse
	 * skeleton as THE playhead patch, replacing any request in flight. Fire and
	 * forget; failures keep the current track (a transient blip must never drop
	 * what is already rendered).
	 */
	requestInner(cursorTs: number, zoom: number): void {
		this.requestWindow(cursorTs, zoom);
	}

	/**
	 * Viewport-driven refinement: ensure the map's current bbox is loaded at
	 * `zoom`'s bracket. The server answers exact geometry ("all points in this
	 * bbox at this tier, time-ordered"), so a stretch whose coarse approximation
	 * lies outside the view — a corridor the collapsed time-span scheme could not
	 * express — still refines.
	 *
	 * Coverage is judged ONLY on held patches: a held viewport patch whose bbox
	 * contains the rect at equal-or-finer detail is a no-op (LRU bumped). There is
	 * no claimed-window bookkeeping — a failed fetch stores nothing, so the next
	 * settle retries. Otherwise fetch the rect inflated to 2× the viewport at the
	 * bracket's floor zoom, over the loader's full time window (the bbox does the
	 * spatial filtering). Resolves once there is nothing more to wait for.
	 */
	requestVisible(rect: Rect, zoom: number): Promise<void> {
		const done = Promise.resolve();
		if (this.coarse.length === 0) return done;
		const bracket = zoomBracket(this.opts.layerConfig, Math.round(zoom));
		// The skeleton IS the coarse level; a bracket at or below the coarse bracket
		// has nothing finer to fetch.
		if (bracket <= zoomBracket(this.opts.layerConfig, COARSE_ZOOM)) return done;
		for (const p of this.viewportPatches) {
			if (p.bbox && bracket <= p.bracket && rectContains(p.bbox, rect)) {
				p.lastUsed = ++this.useCounter;
				return done;
			}
		}
		const inflated = inflateViewport(rect);
		const lc = this.opts.layerConfig;
		// The bracket's floor zoom: every zoom inside one bracket is the same LOD
		// tier server-side, and a fixed zoom keeps the request deterministic.
		const z = bracket < lc.length ? lc[bracket].minZoom : 24;
		return this.fetchViewport(inflated, bracket, z);
	}

	/**
	 * After a camera settle: ask for the finer points of what the map shows and
	 * return the chord gate for it (`gate` itself while it still fits).
	 */
	refineView(
		bounds: { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number },
		zoom: number,
		gate: number
	): number {
		if (!this.hasOverview) return gate;
		const view = {
			west: bounds.getWest(),
			south: bounds.getSouth(),
			east: bounds.getEast(),
			north: bounds.getNorth()
		};
		this.requestVisible(view, zoom);
		return viewChordGate(gate, view);
	}

	/** Fetch a bbox patch. Latest settle wins (aborts the prior viewport fetch);
	 *  isInnerLoading is untouched (it reflects only the playhead fetch). */
	private fetchViewport(bbox: Rect, bracket: number, zoom: number): Promise<void> {
		this.viewportCtl?.abort();
		const ctl = new AbortController();
		this.viewportCtl = ctl;
		const from = this.tStartMs;
		const to = this.windowEndMs();
		const gen = this.generation;
		return this.opts
			.fetchWindow(new Date(from), new Date(to), zoom, ctl.signal, bbox)
			.then((res) => {
				if (gen !== this.generation) return;
				const patch: Patch = {
					bbox,
					bracket,
					islands: deriveIslands(res.positions),
					points: res.positions,
					lastUsed: ++this.useCounter
				};
				// Subsumption: drop held patches this one covers at equal-or-finer
				// detail. The direction is load-bearing — `p.bracket <= bracket` never
				// drops a FINER patch, so zoom-out (a coarser wide patch) leaves the
				// fine one standing and zoom back in is instant until eviction.
				this.viewportPatches = this.viewportPatches.filter(
					(p) => !(p.bbox && p.bracket <= bracket && rectContains(bbox, p.bbox))
				);
				this.viewportPatches.push(patch);
				this.evictToBudget();
				this.remerge();
				this.detail = res.detail;
				// No lastServerTs update: a bbox response's last row is the newest point
				// INSIDE the bbox (the server omits the live tail in bbox mode), so it
				// must not advance topUpTail's gap-fill resume point past un-ingested
				// spans that lie outside the current view.
				this.emit();
			})
			.catch(() => {
				/* aborted or transient — a failed fetch stores nothing; next settle retries */
			});
	}

	private wantedMetres(zoom: number): number {
		return bracketMetres(this.opts.layerConfig, zoom);
	}

	private fineAheadMs(): number {
		return Math.max(FINE_AHEAD_MIN_MS, FINE_AHEAD_WALL_MS * this.playSpeed);
	}

	/** The first point of the merged track after `ts`; `ts` itself past the end. */
	private nextPointTs(ts: number): number {
		let lo = 0;
		let hi = this.current.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (this.current[mid].ts <= ts) lo = mid + 1;
			else hi = mid;
		}
		return lo < this.current.length ? this.current[lo].ts : ts;
	}

	/** Fetch the playhead window around `ts` and store it as THE playhead patch. */
	private requestWindow(ts: number, zoom: number): void {
		if (this.coarse.length === 0) return;
		this.innerCtl?.abort();
		const ctl = new AbortController();
		this.innerCtl = ctl;

		const z = Math.round(zoom);
		const bracket = zoomBracket(this.opts.layerConfig, z);
		const asked = this.wantedMetres(z);
		const fine = asked < this.coarseMetres;
		const end = this.windowEndMs();
		const from = Math.max(this.tStartMs, ts - (fine ? FINE_BACK_MS : WIDE_WINDOW_MS));
		const reach = ts + (fine ? this.fineAheadMs() : WIDE_WINDOW_MS);
		const to = Math.min(end, reach);
		this.pending = { from, to };
		const gen = this.generation;

		this.opts
			.fetchWindow(new Date(from), new Date(to), z, ctl.signal)
			.then((res) => {
				// A loadOverview since this fetch started: the response describes the
				// OLD window and would overlay stale rows on the new skeleton.
				if (gen !== this.generation) return;
				const lastPos = res.positions[res.positions.length - 1];
				// The response's islands end at its own last row, so coarse past it —
				// including WS-appended skeleton points the DB has not ingested yet —
				// survives the merge.
				this.playheadPatch = {
					bbox: null,
					bracket,
					islands: deriveIslands(res.positions),
					points: res.positions,
					lastUsed: ++this.useCounter,
					from,
					to,
					atEnd: reach >= end,
					asked,
					served: detailMetres(res.detail)
				};
				this.remerge();
				this.detail = res.detail;
				if (lastPos && lastPos.ts > this.lastServerTs) this.lastServerTs = lastPos.ts;
				this.emit();
			})
			.catch(() => {
				// Keep the current track. Not on an abort, which is no fault of the link.
				if (!ctl.signal.aborted) this.retryAt = Date.now() + RETRY_MS;
			})
			.finally(() => {
				if (this.innerCtl === ctl) this.pending = null;
			});
	}

	/**
	 * During playback, per frame: keep the playhead window at the detail the map
	 * shows and ahead of the playhead. `speed` is track time per wall time. One
	 * request at a time; the held window stays until its successor has arrived.
	 */
	maybeAdvance(playheadTs: number, zoom: number, speed: number): void {
		this.playSpeed = speed;
		if (this.pending || Date.now() < this.retryAt) return;
		const wanted = this.wantedMetres(zoom);
		if (wanted >= this.coarseMetres) return; // the skeleton has it all
		const lead = this.fineAheadMs() / 2;
		// The clock crosses a recording gap in seconds: ask once, for its far end.
		const next = this.nextPointTs(playheadTs);
		const anchor = next - playheadTs > lead ? next : playheadTs;
		const held = this.playheadPatch;
		// `from` is held against the next point: with none before the window, nothing
		// is missing. `asked` too: a stepped-down answer is not asked for again.
		if (held && Math.min(held.served, held.asked) <= wanted && next >= held.from) {
			// A window cut at the live edge is renewed once the edge has moved on.
			if (held.atEnd && this.windowEndMs() - held.to <= lead) return;
			if (anchor <= held.to - lead) return;
		}
		this.requestWindow(anchor, zoom);
	}

	/** Outside the window that is held, or on its way. */
	isOutsideInner(ts: number): boolean {
		const w = this.pending ?? this.playheadPatch;
		return !w || ts < w.from || ts > w.to;
	}

	/** Append a live fix (newest-only; out-of-order rejected). Emits onData. */
	appendLive(p: TrackPoint): boolean {
		const last = this.current[this.current.length - 1];
		if (last && p.ts <= last.ts) return false;
		this.current = [...this.current, p];
		// The skeleton too: every merge rebuilds `current` from `coarse` + patches,
		// so a fix held only in `current` vanished on the next scrub/play/zoom merge.
		const lastC = this.coarse[this.coarse.length - 1];
		if (!lastC || p.ts > lastC.ts) this.coarse = [...this.coarse, p];
		this.emit();
		return true;
	}

	/**
	 * Re-sync the live edge from the server: refetch (from, now] AT COARSE_ZOOM —
	 * the tail has to arrive at the same detail as the skeleton it splices into —
	 * and splice it in, keeping any WS
	 * appends newer than the response (the WS outruns the DB by the ingest lag).
	 * `from` = the older of (now - TAIL_SYNC_MAX_AGE_MS) and the freshest fetched
	 * ts, so the span the DB hadn't ingested at page load — and any WS/server
	 * outage — gets covered once the DB catches up. COARSE_ZOOM is what keeps
	 * client memory constant on a
	 * long-lived page: the skeleton re-thins to overview density as the pruned
	 * front advances (the raw tail stays raw — the server's live tail is
	 * zoom-independent), and fine detail lives only in evictable patches, never
	 * accreting in the skeleton. Fixed-window shares have no live edge: no-op.
	 */
	topUpTail(): void {
		if (this.tEndMs !== null || this.coarse.length === 0 || this.tailLoading) return;
		const nowMs = Date.now();
		const from = Math.max(this.tStartMs, Math.min(nowMs - TAIL_SYNC_MAX_AGE_MS, this.lastServerTs));
		this.tailCtl?.abort();
		const ctl = new AbortController();
		this.tailCtl = ctl;
		this.tailLoading = true;
		const gen = this.generation;
		this.opts
			.fetchWindow(new Date(from), new Date(nowMs), COARSE_ZOOM, ctl.signal)
			.then((res) => {
				// A loadOverview since this fetch started: splicing the old window's
				// tail into the new skeleton would corrupt it — drop the response.
				if (gen !== this.generation) return;
				const fresh = res.positions.filter((p) => p.ts > from);
				const respEnd = fresh.length ? fresh[fresh.length - 1].ts : from;
				this.coarse = [
					...this.coarse.filter((p) => p.ts <= from),
					...fresh,
					...this.coarse.filter((p) => p.ts > respEnd)
				];
				this.remerge();
				if (respEnd > this.lastServerTs) this.lastServerTs = respEnd;
				this.emit();
			})
			.catch(() => {
				/* aborted or transient failure — the next poll tick retries */
			})
			.finally(() => {
				if (this.tailCtl === ctl) this.tailLoading = false;
			});
	}

	destroy(): void {
		this.overviewCtl?.abort();
		this.innerCtl?.abort();
		this.viewportCtl?.abort();
		this.tailCtl?.abort();
	}
}
