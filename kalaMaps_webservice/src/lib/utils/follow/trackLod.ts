// LOD track loading: coarse overview + fine inner windows, extracted from
// /trip-replay so /tripshare shares the same scalable path (an arbitrary
// window — 2 years+ — loads as a bounded, progressively-refined track, never a
// flat dump). Server-side thinning does the real work (km_pruned LOD query);
// this module owns the client half: fetch orchestration, abort/debounce,
// window bookkeeping, coarse+fine merging, and live tail appends.
//
// No map, no stores: consumers hand in a `fetchWindow` (their endpoint) and an
// `onData` sink; every emission is a fresh array (safe for Svelte reactivity).

export interface TrackPoint {
	ts: number; // epoch ms
	lat: number;
	lng: number;
	speed: number; // km/h
	course: number; // degrees, 0 when unknown
	alt: number; // metres
}

export interface ZoomBracketRange {
	minZoom: number;
	maxZoom: number;
}

export interface LodResult {
	positions: TrackPoint[];
	detail: string;
}

/** The zoom the coarse overview is fetched at (level-0 LOD). */
export const COARSE_ZOOM = 4;

const INNER_WINDOW_MS = 24 * 60 * 60 * 1000;
const INNER_ADVANCE_MS = 6 * 60 * 60 * 1000;
const ZOOM_DEBOUNCE_MS = 400;
// Live appends grow the track unboundedly on a long-running share; cap and drop
// the oldest (the LOD skeleton is re-fetched on the next window load anyway).
const MAX_LIVE_POINTS = 5000;

/** Index of the zoom bracket `zoom` falls into (bracket change → refetch). */
export function zoomBracket(layerConfig: ZoomBracketRange[], zoom: number): number {
	const idx = layerConfig.findIndex((l) => zoom < l.maxZoom);
	return idx === -1 ? layerConfig.length : idx;
}

/** Coarse skeleton outside [fromTs, toTs] + fine detail inside, time-ordered. */
export function mergePositions(
	coarse: TrackPoint[],
	fine: TrackPoint[],
	fromTs: number,
	toTs: number
): TrackPoint[] {
	const outside = coarse.filter((p) => p.ts < fromTs || p.ts > toTs);
	return [...outside, ...fine].sort((a, b) => a.ts - b.ts);
}

export class LodTrackLoader {
	private coarse: TrackPoint[] = [];
	private current: TrackPoint[] = [];
	private detail = '';
	private innerFromTs = 0;
	private innerToTs = 0;
	private innerLoading = false;
	private loadedBracket = -1;
	private overviewCtl: AbortController | null = null;
	private innerCtl: AbortController | null = null;
	private zoomDebounce: ReturnType<typeof setTimeout> | null = null;
	private tStartMs = 0;
	private tEndMs: number | null = null; // null = open-ended (live) → "now"

	constructor(
		private readonly opts: {
			layerConfig: ZoomBracketRange[];
			fetchWindow: (from: Date, to: Date, zoom: number, signal: AbortSignal) => Promise<LodResult>;
			onData: (positions: TrackPoint[], detail: string) => void;
		}
	) {}

	get positions(): TrackPoint[] {
		return this.current;
	}
	get isInnerLoading(): boolean {
		return this.innerLoading;
	}
	get hasOverview(): boolean {
		return this.coarse.length > 0;
	}

	private windowEndMs(): number {
		return this.tEndMs ?? Date.now();
	}

	private emit(): void {
		this.opts.onData(this.current, this.detail);
	}

	/**
	 * Load the coarse overview for [tStart, tEnd] (tEnd null = live, open-ended).
	 * Resolves with the positions (also emitted via onData); null when aborted by
	 * a newer call. Fetch errors propagate — the caller owns retry/error UI, and
	 * any previously loaded track is kept.
	 */
	async loadOverview(tStart: Date, tEnd: Date | null): Promise<TrackPoint[] | null> {
		this.tStartMs = tStart.getTime();
		this.tEndMs = tEnd ? tEnd.getTime() : null;
		this.overviewCtl?.abort();
		const ctl = new AbortController();
		this.overviewCtl = ctl;
		try {
			const res = await this.opts.fetchWindow(
				tStart,
				new Date(this.windowEndMs()),
				COARSE_ZOOM,
				ctl.signal
			);
			this.coarse = res.positions;
			this.current = res.positions;
			this.detail = res.detail;
			this.loadedBracket = zoomBracket(this.opts.layerConfig, COARSE_ZOOM);
			this.innerFromTs = 0;
			this.innerToTs = 0;
			this.emit();
			return this.current;
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') return null;
			throw e;
		}
	}

	/**
	 * Fetch the fine window around `cursorTs` at `zoom` and merge it over the
	 * coarse skeleton. Fire-and-forget; failures keep the current track (a
	 * transient blip must never drop what is already rendered).
	 */
	requestInner(cursorTs: number, zoom: number): void {
		if (this.coarse.length === 0) return;
		this.innerCtl?.abort();
		const ctl = new AbortController();
		this.innerCtl = ctl;
		this.innerLoading = true;

		const z = Math.round(zoom);
		this.loadedBracket = zoomBracket(this.opts.layerConfig, z);
		const from = Math.max(this.tStartMs, cursorTs - INNER_WINDOW_MS);
		const to = Math.min(this.windowEndMs(), cursorTs + INNER_WINDOW_MS);
		this.innerFromTs = from;
		this.innerToTs = to;

		this.opts
			.fetchWindow(new Date(from), new Date(to), z, ctl.signal)
			.then((res) => {
				this.current = mergePositions(this.coarse, res.positions, from, to);
				this.detail = res.detail;
				this.emit();
			})
			.catch(() => {
				/* aborted or transient failure — keep the current track */
			})
			.finally(() => {
				if (this.innerCtl === ctl) this.innerLoading = false;
			});
	}

	/** Map-zoom change: refetch the inner window when the zoom bracket changed
	 *  (debounced, like the map's own LOD tiles). */
	zoomChanged(zoom: number, cursorTs: number): void {
		if (this.coarse.length === 0) return;
		if (zoomBracket(this.opts.layerConfig, Math.round(zoom)) === this.loadedBracket) {
			if (this.zoomDebounce) {
				clearTimeout(this.zoomDebounce);
				this.zoomDebounce = null;
			}
			return;
		}
		if (this.zoomDebounce) return;
		this.zoomDebounce = setTimeout(() => {
			this.zoomDebounce = null;
			this.requestInner(cursorTs, zoom);
		}, ZOOM_DEBOUNCE_MS);
	}

	/** During playback: pull the next inner window before the playhead leaves the
	 *  loaded one. */
	maybeAdvance(playheadTs: number, zoom: number): void {
		if (
			!this.innerLoading &&
			this.innerToTs < this.windowEndMs() &&
			playheadTs > this.innerToTs - INNER_ADVANCE_MS
		) {
			this.requestInner(playheadTs, zoom);
		}
	}

	isOutsideInner(ts: number): boolean {
		return ts < this.innerFromTs || ts > this.innerToTs;
	}

	/** Append a live fix (newest-only; out-of-order rejected). Emits onData. */
	appendLive(p: TrackPoint): boolean {
		const last = this.current[this.current.length - 1];
		if (last && p.ts <= last.ts) return false;
		const next = [...this.current, p];
		this.current = next.length > MAX_LIVE_POINTS ? next.slice(next.length - MAX_LIVE_POINTS) : next;
		this.emit();
		return true;
	}

	destroy(): void {
		this.overviewCtl?.abort();
		this.innerCtl?.abort();
		if (this.zoomDebounce) {
			clearTimeout(this.zoomDebounce);
			this.zoomDebounce = null;
		}
	}
}
